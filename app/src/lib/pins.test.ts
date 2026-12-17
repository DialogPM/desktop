import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import { systemText } from "./messageText";
import type { SystemEvent } from "./types";

// Shared pins (crates/chat-core/src/engine/marks.rs): the notice a pin leaves in the chat, and
// the strings every language needs for it.

const t = ((key: string, args?: Record<string, unknown>) => (args?.actor ? `${key}(${args.actor})` : key)) as unknown as TFunction;
const ev = (actor_name: string): SystemEvent => ({ type: "message_pinned", actor_name, target_names: [], value: "m3" }) as SystemEvent;

describe("shared pins", () => {
  it("announces who pinned", () => {
    expect(systemText(ev("Ana"), t)).toBe("system.messagePinned(⁨Ana⁩)");
    expect(systemText(ev("You"), t)).toBe("system.messagePinnedYou(common.you)");
  });

  it("every language says it, and offers pinning until unpinned", () => {
    const dir = join(__dirname, "..", "locales");
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThanOrEqual(46);
    for (const f of files) {
      const l = JSON.parse(readFileSync(join(dir, f), "utf8"));
      expect(l.system.messagePinned, f).toContain("{{actor}}");
      expect(l.system.messagePinnedYou, f).toBeTruthy();
      expect(l.pin.forever, f).toBeTruthy();
      expect(l.pin.hint, f).toBeTruthy();
      expect(l.star.emptyHint, f).toBeTruthy();
    }
  });
});
