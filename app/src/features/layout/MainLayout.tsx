import { useChatHidden } from "../../lib/chatLock";
import { ChatLockView } from "../lock/ChatLockView";
import { BRAND_NAME } from "../../brand";
import { CallBar } from "../calls/CallBar";
import { CallFeedbackPrompt } from "../calls/CallFeedbackPrompt";
import { CallScreen } from "../calls/CallScreen";
import { GroupCallScreen } from "../calls/GroupCallScreen";
import { StaleDeviceNudge } from "../settings/StaleDeviceNudge";
import { UpdatePrompt } from "./UpdatePrompt";
import { TwoStepNudge } from "../settings/TwoStepNudge";
import { LocalPasswordNudge } from "../lock/LocalPasswordNudge";
import { WeakPasswordNudge } from "../settings/WeakPasswordNudge";
import { LoginRequestPrompt, NewDeviceBanner, PhoneMovedBanner, UpdateBanner } from "../settings/AccountSecurity";
import { KtAlertBanner } from "../settings/KeyTransparency";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ConnectionBanner } from "../../components/ConnectionBanner";
import { LiveLocationBanner } from "../conversation/LiveLocation";
import { Icon } from "../../components/Icon";
import { useAppearance } from "../../lib/appearance";
import { useIsMobile } from "../../lib/hooks";
import { goBack, navDepth } from "../../store/actions";
import { useApp } from "../../store/app";
import { useChatSearch } from "../conversation/uiStore";
import { Lightbox } from "../conversation/Lightbox";
import { ViewOnceViewer } from "../conversation/ViewOnceViewer";
import { MessageDialogs } from "../conversation/MessageDialogs";
import { SendMediaModal } from "../conversation/SendMediaModal";
import { Sidebar } from "../chats/Sidebar";
import { ConversationView } from "../conversation/ConversationView";
import { InfoPanel } from "../info/InfoPanel";
import { SettingsMenu } from "../settings/SettingsMenu";
import { SettingsPage } from "../settings/SettingsPage";
import { StoriesEmpty, StoriesMain } from "../stories/StoriesMain";
import { useStories } from "../../store/stories";
import { overlayOpen } from "./overlay";
import { PaneResizer } from "./PaneResizer";
import { Rail, TabBar } from "./Rail";
import { useShortcuts } from "./useShortcuts";

function EmptyMain() {
  const { t } = useTranslation();
  return (
    <div className="empty-main">
      <div className="logo-tile">
        <Icon name="chat" size={34} />
      </div>
      <div className="empty-title">{BRAND_NAME}</div>
      <div className="empty-sub">{t("empty.subtitle")}</div>
      <div className="lock-note" style={{ marginTop: 18 }}>
        <Icon name="lock" size={13} />
        {t("empty.e2e")}
      </div>
    </div>
  );
}

/**
 * Back navigation: Escape on desktop, and the browser/Android back button on phones
 * (a sentinel history entry is kept while there is somewhere to go back to).
 */
function useBackNavigation(mobile: boolean) {
  const depth = useApp(() => navDepth());
  // What is open in the Stories tab counts too (navDepth reads it).
  const inStory = useStories((s) => !!s.open || s.composing);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || overlayOpen()) return;
      // A field that handles Escape itself (cancel a rename, clear a search) keeps it.
      if (e.target instanceof Element && e.target.closest("[data-own-escape]")) return;
      // The search inside the chat closes before the chat does.
      const search = useChatSearch.getState();
      if (search.conversationId && search.conversationId === useApp.getState().activeId) search.setSearch(null);
      else goBack();
    };
    // Capture phase: runs before Mantine closes (and unmounts) the overlay for this same key press.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (!mobile) return;
    const onPop = () => {
      if (goBack() && navDepth() > 0) history.pushState({ chatapp: true }, "");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [mobile]);

  useEffect(() => {
    if (mobile && depth > 0 && !(history.state as { chatapp?: boolean } | null)?.chatapp) {
      history.pushState({ chatapp: true }, "");
    }
  }, [mobile, depth, inStory]);
}

export function MainLayout() {
  const mobile = useIsMobile();
  useBackNavigation(mobile);
  useShortcuts();
  const activeId = useApp((s) => s.activeId);
  const infoOpen = useApp((s) => s.infoOpen);
  const sidebar = useApp((s) => s.sidebar);
  const settingsSection = useApp((s) => s.settingsSection);
  const storyOpen = useStories((s) => !!s.open || s.composing);
  const listWidth = useAppearance((s) => s.listWidth);
  const conversationExists = useApp((s) => (activeId ? !!s.conversations[activeId] : false));
  const active = conversationExists ? activeId : null;
  // A locked chat: the password in its place, and nothing of it over the window either.
  const hidden = useChatHidden(active);

  let content;
  let tabbar = false;
  if (mobile) {
    let pane;
    if (sidebar === "settings" && settingsSection) pane = <SettingsPage section={settingsSection} />;
    else if (sidebar === "settings") {
      pane = <SettingsMenu />;
      tabbar = true;
    } else if (sidebar === "stories" && storyOpen) pane = <StoriesMain />;
    else if (sidebar !== "chats") {
      pane = <Sidebar />;
      // Notices, calls and stories are tabs.
      tabbar = sidebar === "notices" || sidebar === "calls" || sidebar === "stories";
    }
    else if (active && hidden) pane = <ChatLockView key={active} conversationId={active} />;
    else if (active && infoOpen) pane = <InfoPanel conversationId={active} />;
    else if (active) pane = <ConversationView key={active} conversationId={active} />;
    else {
      pane = <Sidebar />;
      tabbar = true;
    }
    content = <div className={`pane pane-full${active && sidebar === "chats" && !infoOpen ? " pane-chat" : ""}`}>{pane}</div>;
  } else if (sidebar === "settings") {
    content = (
      <>
        <Rail />
        <aside className="pane pane-list">
          <SettingsMenu />
        </aside>
        <PaneResizer />
        <main className="pane pane-main">
          <SettingsPage section={settingsSection ?? "account"} />
        </main>
      </>
    );
  } else if (sidebar === "stories") {
    content = (
      <>
        <Rail />
        <aside className="pane pane-list">
          <Sidebar />
        </aside>
        <PaneResizer />
        <main className="pane pane-main">{storyOpen ? <StoriesMain /> : <StoriesEmpty />}</main>
      </>
    );
  } else {
    content = (
      <>
        <Rail />
        <aside className="pane pane-list">
          <Sidebar />
        </aside>
        <PaneResizer />
        <main className="pane pane-main pane-chat">
          {!active ? <EmptyMain /> : hidden ? <ChatLockView key={active} conversationId={active} /> : <ConversationView key={active} conversationId={active} />}
        </main>
        {active && infoOpen && !hidden && (
          <aside className="pane pane-info">
            <InfoPanel conversationId={active} />
          </aside>
        )}
      </>
    );
  }

  return (
    <div className="app-root">
      <ConnectionBanner />
      <KtAlertBanner />
      <NewDeviceBanner />
      <PhoneMovedBanner />
      <UpdateBanner />
      <LiveLocationBanner />
      <CallBar />
      <div className="shell" style={mobile ? undefined : { ["--list-w" as string]: `${listWidth}px` }}>
        {content}
      </div>
      {tabbar && <TabBar />}
      {!hidden && <Lightbox />}
      {!hidden && <ViewOnceViewer />}
      <CallScreen />
      <GroupCallScreen />
      <CallFeedbackPrompt />
      <TwoStepNudge />
      <StaleDeviceNudge />
      <UpdatePrompt />
      <LocalPasswordNudge />
      <WeakPasswordNudge />
      <LoginRequestPrompt />
      {!hidden && <SendMediaModal />}
      {!hidden && <MessageDialogs />}
    </div>
  );
}
