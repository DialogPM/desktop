// Small building blocks of the assistant screens (design "ChatApp Asistent AI").

import type { CSSProperties, ReactNode } from "react";
import { Icon, type IconName } from "../../components/Icon";
import "./assistant.css";

/** Monogram tile coloured by hue (provider, connector, assistant). */
export function Tile({ hue, size = 40, radius = 12, font = 12, children }: { hue: number; size?: number; radius?: number; font?: number; children: ReactNode }) {
  return (
    <span className="asst-tile" style={{ ["--h" as string]: hue, width: size, height: size, borderRadius: radius, fontSize: font } as CSSProperties}>
      {children}
    </span>
  );
}

/** Segmented control (tabs, tone, style, scope). */
export function Seg<T extends string>({
  value,
  options,
  onChange,
  small,
  label,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  small?: boolean;
  label?: string;
}) {
  return (
    <div className="asst-seg" data-small={!!small} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} data-on={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Info line under a header or at the end of a page (muted, or purple for the assistant). */
export function Note({ icon = "info", tone, children }: { icon?: IconName; tone?: "ai"; children: ReactNode }) {
  return (
    <div className="asst-note" data-tone={tone}>
      <span>
        <Icon name={icon} size={15} />
      </span>
      <span>{children}</span>
    </div>
  );
}

/** A warning or success line under a field. */
export function FieldMsg({ tone, children }: { tone: "warn" | "ok"; children: ReactNode }) {
  return (
    <div className="asst-msg" data-tone={tone} role={tone === "warn" ? "alert" : "status"}>
      <Icon name={tone === "warn" ? "alert" : "okcircle"} size={14} />
      <span>{children}</span>
    </div>
  );
}

/** The "+ New ..." dashed row at the end of a list. */
export function NewRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="asst-new" onClick={onClick}>
      <span>
        <Icon name="plus" size={19} />
      </span>
      {label}
    </button>
  );
}

/** Centered empty state of a tab (no providers, no connectors). */
export function Empty({ icon, title, body, action, onAction }: { icon: IconName; title: string; body: string; action: string; onAction: () => void }) {
  return (
    <div className="asst-empty">
      <div className="asst-empty-icon">
        <Icon name={icon} size={26} />
      </div>
      <div className="asst-empty-title">{title}</div>
      <div className="asst-empty-body">{body}</div>
      <button type="button" className="asst-btn" data-tone="primary" data-size="lg" onClick={onAction}>
        <Icon name="plus" size={16} />
        {action}
      </button>
    </div>
  );
}
