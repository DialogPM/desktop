// Web client: starts the core (Web Worker, encrypted store on OPFS) before the interface, and
// says plainly when this tab cannot have it: Dialog open in another tab (the store is opened
// exclusively), or a browser without what the core needs.

import { useEffect, useState, type ReactNode } from "react";
import { useSendMedia } from "../../features/conversation/uiStore";
import { useAppLock } from "../appLock";
import { forgetPicked, startProblem, startWebCore, type StartProblem } from "./client";

const TEXT: Record<"en" | "ro", Record<StartProblem | "loading", string>> = {
  en: {
    loading: "Opening Dialog…",
    other_tab: "Dialog is already open in another tab or window of this browser. Close it, then reload this page.",
    storage: "This browser could not open Dialog's encrypted storage. Private windows and some browsers do not allow it.",
    unsupported: "This browser cannot run Dialog. Use a current version of Chrome, Edge, Firefox or Safari.",
  },
  ro: {
    loading: "Se deschide Dialog…",
    other_tab: "Dialog este deja deschis în altă filă sau fereastră a acestui browser. Închide-o, apoi reîncarcă pagina.",
    storage: "Browserul nu a putut deschide spațiul de stocare criptat al Dialog. Ferestrele private și unele browsere nu îl permit.",
    unsupported: "Acest browser nu poate rula Dialog. Folosește o versiune actuală de Chrome, Edge, Firefox sau Safari.",
  },
};

function text(key: StartProblem | "loading"): string {
  const lang = navigator.language?.toLowerCase().startsWith("ro") ? "ro" : "en";
  return TEXT[lang][key];
}

/** Files picked but not used yet go when the app locks and when this document goes away (the tab
 *  closed, or the interface reloaded for another profile). */
function watchPickedFiles(): () => void {
  window.addEventListener("pagehide", forgetPicked);
  const stop = useAppLock.subscribe((s, prev) => {
    if (!s.locked || prev.locked) return;
    // The dialog that was about to send them would offer them again after unlocking.
    useSendMedia.getState().close();
    forgetPicked();
  });
  return () => {
    window.removeEventListener("pagehide", forgetPicked);
    stop();
  };
}

export function WebGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<"loading" | "ready" | StartProblem>("loading");
  useEffect(() => {
    startWebCore().then(
      () => setState("ready"),
      () => setState(startProblem()?.kind ?? "storage"),
    );
  }, []);
  useEffect(() => (state === "ready" ? watchPickedFiles() : undefined), [state]);
  if (state === "ready") return <>{children}</>;
  const detail = state === "loading" ? null : startProblem()?.detail;
  return (
    <div style={{ display: "flex", minHeight: "100vh", alignItems: "center", justifyContent: "center", padding: 24, font: "15px system-ui, sans-serif", textAlign: "center" }}>
      <div style={{ maxWidth: 440 }}>
        <p>{text(state)}</p>
        {detail && <p style={{ opacity: 0.6, fontSize: 12 }}>{detail}</p>}
      </div>
    </div>
  );
}
