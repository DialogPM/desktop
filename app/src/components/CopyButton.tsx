// "Copy" with a moment of "Copied", like Mantine's CopyButton (same render-prop API), but the
// text goes through the app's clipboard write (lib/clipboard.ts: marked as private on desktop).

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { copyText } from "../lib/platform";

export function CopyButton({
  value,
  timeout = 1000,
  children,
}: {
  value: string;
  timeout?: number;
  children: (p: { copied: boolean; copy: () => void }) => ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback(() => {
    void copyText(value).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), timeout);
    });
  }, [value, timeout]);
  return <>{children({ copied, copy })}</>;
}
