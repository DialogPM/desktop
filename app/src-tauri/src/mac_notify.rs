//! macOS notifications through the UserNotifications framework. The notification plugin goes
//! through the old NSUserNotificationCenter, which current macOS no longer shows, and reports
//! permission as granted without asking: messages arrived with no banner, the app never
//! appeared in System Settings → Notifications, and the Dock badge (which needs the same
//! permission) stayed hidden. Only inside the app bundle: the framework throws outside one
//! (`tauri dev`), where the plugin stays in use.

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread};
use objc2_foundation::{NSBundle, NSError, NSString, NSUUID};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse, UNNotificationSettings, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};

use crate::attention::ChatTarget;

define_class!(
    // Shows banners while the app is in the front too (by default macOS hides them then); the
    // app itself decides when a notification is due (not for the chat being read).
    #[unsafe(super(NSObject))]
    #[name = "DialogNotificationDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            handler: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            handler.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,));
        }

        // A click on a notification: macOS brings the app forward, but not a window hidden by
        // closing it (tray.rs), and the chat it is about is opened by the UI.
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            handler: &block2::DynBlock<dyn Fn()>,
        ) {
            if let Some(app) = APP.get() {
                let id = response.notification().request().identifier().to_string();
                let target = CHATS.lock().unwrap_or_else(|e| e.into_inner()).take(&id);
                crate::attention::clicked(app, target);
            }
            handler.call(());
        }
    }
);

struct Shared(Retained<Delegate>);
// The delegate has no state and is only handed to the notification center.
unsafe impl Send for Shared {}
unsafe impl Sync for Shared {}
static DELEGATE: OnceLock<Shared> = OnceLock::new();
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

/// The chats of the notifications shown, by the random identifier of each. Kept here and not in
/// the notification's `userInfo`: macOS stores that on disk with its notification history, also
/// when "notification preview" is off. A notification clicked after the app was quit therefore
/// only opens the app.
static CHATS: Mutex<Chats> = Mutex::new(Chats(VecDeque::new()));
/// Notifications older than the last so many only bring the window forward.
const MAX_CHATS: usize = 500;

struct Chats(VecDeque<(String, ChatTarget)>);

impl Chats {
    fn remember(&mut self, id: String, target: ChatTarget) {
        if self.0.len() >= MAX_CHATS {
            self.0.pop_front();
        }
        self.0.push_back((id, target));
    }

    fn take(&mut self, id: &str) -> Option<ChatTarget> {
        let at = self.0.iter().position(|(known, _)| known == id)?;
        self.0.remove(at).map(|(_, target)| target)
    }
}

/// Running from an app bundle (the framework requires one).
pub fn available() -> bool {
    let bundle = NSBundle::mainBundle();
    bundle.bundleIdentifier().is_some() && bundle.bundlePath().to_string().ends_with(".app")
}

fn center() -> Option<Retained<UNUserNotificationCenter>> {
    available().then(UNUserNotificationCenter::currentNotificationCenter)
}

/// Installs the delegate; called once at startup.
pub fn init(app: tauri::AppHandle) {
    let _ = APP.set(app);
    log::info!("notifications: UserNotifications available={}", available());
    let Some(center) = center() else { return };
    let shared = DELEGATE.get_or_init(|| {
        let this = Delegate::alloc().set_ivars(());
        Shared(unsafe { msg_send![super(this), init] })
    });
    center.setDelegate(Some(ProtocolObject::from_ref(&*shared.0)));
}

/// Asks for permission (alerts and the Dock badge) the first time; later returns the answer
/// given. Resolves when the user has answered. (The Objective-C objects stay out of the
/// future, which must be Send.)
pub async fn request_permission() -> bool {
    log::info!("notifications: requesting authorization");
    let granted = match ask_permission() {
        Some(rx) => rx.await.unwrap_or(false),
        None => false,
    };
    log::info!("notifications: authorization granted={granted}");
    granted
}

fn ask_permission() -> Option<tokio::sync::oneshot::Receiver<bool>> {
    let center = center()?;
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    let tx = std::sync::Mutex::new(Some(tx));
    let block = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
        if let Some(tx) = tx.lock().unwrap().take() {
            let _ = tx.send(granted.as_bool());
        }
    });
    center.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Badge | UNAuthorizationOptions::Sound,
        &block,
    );
    Some(rx)
}

/// "granted", "denied" or "default" (not asked yet).
pub async fn permission_state() -> &'static str {
    let state = match query_permission() {
        Some(rx) => rx.await.unwrap_or("default"),
        None => "default",
    };
    log::info!("notifications: permission state {state}");
    state
}

fn query_permission() -> Option<tokio::sync::oneshot::Receiver<&'static str>> {
    let center = center()?;
    let (tx, rx) = tokio::sync::oneshot::channel::<&'static str>();
    let tx = std::sync::Mutex::new(Some(tx));
    let block = RcBlock::new(move |settings: std::ptr::NonNull<UNNotificationSettings>| {
        let status = unsafe { settings.as_ref() }.authorizationStatus();
        let state = if status == UNAuthorizationStatus::Denied {
            "denied"
        } else if status == UNAuthorizationStatus::NotDetermined {
            "default"
        } else {
            "granted"
        };
        if let Some(tx) = tx.lock().unwrap().take() {
            let _ = tx.send(state);
        }
    });
    center.getNotificationSettingsWithCompletionHandler(&block);
    Some(rx)
}

/// Shows a notification (silent: the app plays its own sounds). `target`: the chat a click opens.
pub fn show(title: &str, body: &str, target: Option<ChatTarget>) {
    log::info!("notifications: show ({} chars)", body.len());
    let Some(center) = center() else { return };
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    let id = NSUUID::new().UUIDString();
    if let Some(target) = target {
        CHATS.lock().unwrap_or_else(|e| e.into_inner()).remember(id.to_string(), target);
    }
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None);
    center.addNotificationRequest_withCompletionHandler(&request, None);
}

#[cfg(test)]
mod tests {
    use super::{ChatTarget, Chats, MAX_CHATS};

    fn chat(n: usize) -> ChatTarget {
        ChatTarget { account_id: "me".into(), conversation_id: format!("c{n}") }
    }

    #[test]
    fn a_click_finds_the_chat_of_its_notification_once() {
        let mut chats = Chats(Default::default());
        chats.remember("a".into(), chat(1));
        chats.remember("b".into(), chat(2));
        assert_eq!(chats.take("a").map(|t| t.conversation_id).as_deref(), Some("c1"));
        assert!(chats.take("a").is_none());
        assert!(chats.take("unknown").is_none());
        assert_eq!(chats.take("b").map(|t| t.conversation_id).as_deref(), Some("c2"));
    }

    #[test]
    fn only_the_latest_are_remembered() {
        let mut chats = Chats(Default::default());
        for n in 0..=MAX_CHATS {
            chats.remember(n.to_string(), chat(n));
        }
        assert_eq!(chats.0.len(), MAX_CHATS);
        assert!(chats.take("0").is_none());
        assert!(chats.take(&MAX_CHATS.to_string()).is_some());
    }
}
