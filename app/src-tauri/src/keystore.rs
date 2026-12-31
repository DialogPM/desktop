//! The operating system's keyring as the core's secret store (`chat_core::secrets`).
//!
//! Used for one thing only: the database key of an account whose "remember the password on
//! this computer" is on (chat-core engine/local_lock.rs). Nothing is written here for an
//! account that asks for its password at startup, which is the default.
//!
//! - macOS: the login Keychain (a generic password of this app).
//! - Windows: the Credential Manager (a generic credential of the user, protected by DPAPI).
//! - Linux: the Secret Service (GNOME Keyring, KWallet, KeePassXC...), over D-Bus. A session
//!   without one makes every call fail: the core then refuses to turn the option on
//!   ("keystore_unavailable") instead of writing the key to a file. The snap needs its
//!   `password-manager-service` interface connected.
//!
//! The keyring calls block (the system may ask the user to unlock the keyring), so each runs
//! on a thread of its own.
//!
//! An entry is found by the names below, so they must not change: an entry saved by an earlier
//! version would no longer be found, and its account would ask for the password again.
//!
//! - macOS: the service and the account of a generic password in the user's default keychain.
//! - Windows: the target name "{name}.{service}" of a generic credential.
//! - Linux: the attributes service, username and target ("default") of an item.

use std::collections::HashMap;
use std::sync::Arc;

use chat_core::secrets::SecretStore;
use keyring_core::api::CredentialStoreApi;
use keyring_core::{Entry, Error};

/// The store of this system. Opened for every call: on Linux it holds a D-Bus session, which
/// ends when the keyring service restarts.
#[cfg(target_os = "macos")]
fn open_store() -> Result<Arc<impl CredentialStoreApi>, Error> {
    apple_native_keyring_store::keychain::Store::new()
}

#[cfg(target_os = "windows")]
fn open_store() -> Result<Arc<impl CredentialStoreApi>, Error> {
    windows_native_keyring_store::Store::new()
}

#[cfg(target_os = "linux")]
fn open_store() -> Result<Arc<impl CredentialStoreApi>, Error> {
    zbus_secret_service_keyring_store::Store::new()
}

/// What the store is told about an entry besides its two names. On Linux, the "target"
/// attribute: the value "default" also puts new items in the default collection.
fn modifiers() -> HashMap<&'static str, &'static str> {
    if cfg!(target_os = "linux") {
        HashMap::from([("target", "default")])
    } else {
        HashMap::new()
    }
}

pub struct SystemKeyring {
    /// The app identifier (tauri.conf.json): the "service" the entries are filed under.
    service: String,
}

impl SystemKeyring {
    pub fn new(service: impl Into<String>) -> Self {
        Self { service: service.into() }
    }

    fn entry(service: &str, name: &str) -> Result<Entry, String> {
        open_store().and_then(|store| store.build(service, name, Some(&modifiers()))).map_err(|e| e.to_string())
    }

    async fn call<T: Send + 'static>(&self, name: &str, f: impl FnOnce(Entry) -> Result<T, Error> + Send + 'static) -> Result<T, String> {
        let (service, name) = (self.service.clone(), name.to_string());
        let (tx, rx) = tokio::sync::oneshot::channel();
        std::thread::Builder::new()
            .name("keyring".into())
            .spawn(move || {
                let _ = tx.send(Self::entry(&service, &name).and_then(|e| f(e).map_err(|e| e.to_string())));
            })
            .map_err(|e| e.to_string())?;
        rx.await.map_err(|_| "the keyring call did not finish".to_string())?
    }
}

#[async_trait::async_trait]
impl SecretStore for SystemKeyring {
    async fn set(&self, name: &str, secret: &str) -> Result<(), String> {
        let secret = secret.to_string();
        self.call(name, move |e| e.set_password(&secret)).await
    }

    async fn get(&self, name: &str) -> Result<Option<String>, String> {
        self.call(name, |e| match e.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(Error::NoEntry) => Ok(None),
            Err(e) => Err(e),
        })
        .await
    }

    async fn delete(&self, name: &str) -> Result<(), String> {
        self.call(name, |e| match e.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(e) => Err(e),
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The names an entry is found by: the ones of the entries already saved on users' computers.
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn entry_names_stay_the_same() {
        let entry = format!("{:?}", SystemKeyring::entry("pm.dialog.chat", "auto-unlock.ab12").unwrap());
        #[cfg(target_os = "macos")]
        let expected = r#"domain: User, service: "pm.dialog.chat", account: "auto-unlock.ab12""#;
        #[cfg(target_os = "windows")]
        let expected = r#"target_name: "auto-unlock.ab12.pm.dialog.chat""#;
        assert!(entry.contains(expected), "{entry}");
    }

    /// Building an entry on Linux needs a running Secret Service, so only the part written here
    /// is checked: the "target" attribute of the saved items.
    #[cfg(target_os = "linux")]
    #[test]
    fn entry_names_stay_the_same() {
        assert_eq!(modifiers(), HashMap::from([("target", "default")]));
    }

    /// Round trip through the real keyring of this machine (it writes and deletes one entry of
    /// a test service, and may make the system ask to unlock the keyring): run on purpose,
    /// with `cargo test -- --ignored keyring_round_trip`.
    #[test]
    #[ignore]
    fn keyring_round_trip() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let store = SystemKeyring::new("pm.dialog.chat.test");
            let name = format!("auto-unlock.test{}", std::process::id());
            assert_eq!(store.get(&name).await.unwrap(), None);
            store.set(&name, "c2VjcmV0").await.unwrap();
            assert_eq!(store.get(&name).await.unwrap().as_deref(), Some("c2VjcmV0"));
            store.set(&name, "b3RoZXI=").await.unwrap();
            assert_eq!(store.get(&name).await.unwrap().as_deref(), Some("b3RoZXI="));
            store.delete(&name).await.unwrap();
            assert_eq!(store.get(&name).await.unwrap(), None);
            store.delete(&name).await.unwrap();
        });
    }
}
