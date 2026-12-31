import { Center, Loader } from "@mantine/core";
import { modals } from "@mantine/modals";
import { useEffect } from "react";
import { startAppLockWatcher, useAppLock } from "./lib/appLock";
import { startBackground } from "./lib/background";
import { startChatLockWatcher } from "./lib/chatLock";
import { startHiddenCloseWatcher } from "./lib/hiddenClose";
import { MainLayout } from "./features/layout/MainLayout";
import { DataLockScreen } from "./features/lock/DataLockScreen";
import { LockScreen } from "./features/lock/LockScreen";
import { lockAppNow } from "./features/lock/lockNow";
import { Onboarding } from "./features/onboarding/Onboarding";
import { SetupScreen } from "./features/onboarding/SetupScreen";
import { useSetup } from "./lib/setup";
import { bootstrap } from "./store/actions";
import { useApp } from "./store/app";
import { useCall } from "./store/calls";
import { startEventBridge } from "./store/events";
import { inGroupCall } from "./store/groupCalls";
import { startNotificationClicks } from "./store/notificationClicks";
import { startRemoteWipeWatcher } from "./lib/remoteWipe";
import { startUserLinks } from "./lib/userLinks";

export function App() {
  const appState = useApp((s) => s.appState);
  const locked = useAppLock((s) => s.locked);
  const setupPending = useSetup((s) => s.pending);

  useEffect(() => {
    const stop = startEventBridge();
    const stopLock = startAppLockWatcher(() => useCall.getState().call !== null || inGroupCall());
    const stopChatLock = startChatLockWatcher(() => modals.closeAll());
    const stopBackground = startBackground(lockAppNow);
    const stopHidden = startHiddenCloseWatcher();
    const stopWipe = startRemoteWipeWatcher();
    const stopLinks = startUserLinks();
    const stopClicks = startNotificationClicks();
    void bootstrap();
    return () => {
      stop();
      stopLock();
      stopChatLock();
      stopBackground();
      stopHidden();
      stopWipe();
      stopLinks();
      stopClicks();
    };
  }, []);

  if (!appState) {
    return (
      <Center h="100dvh" style={{ background: "var(--canvas)" }}>
        <Loader />
      </Center>
    );
  }
  if (appState.status === "locked") return <DataLockScreen mode="unlock" />;
  if (appState.status !== "ready") return <Onboarding defaultServer={appState.default_server_url} />;
  if (appState.account && appState.pending_mnemonic?.length) {
    // Account created (or just recovered, with new words) but the recovery phrase was never
    // confirmed: show it again.
    return (
      <Onboarding
        defaultServer={appState.default_server_url}
        resume={{
          account: appState.account,
          mnemonic: appState.pending_mnemonic,
          seed_passphrase: appState.seed_passphrase,
          replaced: appState.mnemonic_replaced,
        }}
      />
    );
  }
  // Linked device or data from an older version: lock it with the password first.
  if (!appState.local_protected) return <DataLockScreen mode="protect" />;
  // A new account: name, username and appearance first.
  if (appState.account && setupPending.includes(appState.account.account_id)) return <SetupScreen accountId={appState.account.account_id} />;
  // While locked nothing of the session is rendered underneath.
  return locked ? <LockScreen /> : <MainLayout />;
}
