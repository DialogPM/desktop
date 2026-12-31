// Speed tests only count while the window is on screen: behind others the system may slow the app
// down.

const onScreen = () => typeof document === "undefined" || !document.hidden;

/** One run with the window on screen from its start to its end; any other is thrown away, also if
 *  it failed, and made again once the window is back. */
export async function wholeOnScreen<T>(run: () => Promise<T>): Promise<T> {
  for (;;) {
    if (!onScreen()) {
      await new Promise<void>((back) => {
        const look = () => {
          if (!onScreen()) return;
          document.removeEventListener("visibilitychange", look);
          back();
        };
        document.addEventListener("visibilitychange", look);
      });
    }
    let left = false;
    const leave = () => {
      left ||= !onScreen();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", leave);
    try {
      const r = await run();
      if (!left) return r;
    } catch (e) {
      if (!left) throw e;
    } finally {
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", leave);
    }
  }
}
