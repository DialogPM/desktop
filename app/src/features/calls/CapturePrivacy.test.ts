// The "No captures" line of the call screen and its setting, drawn to HTML (there is no DOM here).

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CallPrivacy } from "../../lib/backend";
import type { CallPhase, CallState } from "../../store/calls";
import type { GroupCallUi } from "../../store/groupCalls";

vi.mock("../../lib/api", () => ({ IS_TAURI: true }));
vi.mock("../../lib/ipc", () => ({ IS_WEB: false }));
const rules = vi.hoisted(() => ({ no_capture: true }));
vi.mock("../../lib/callSettings", () => ({ callRules: () => rules, callRulesOf: () => rules, useCallSettings: (pick: (s: object) => unknown) => pick({}) }));
vi.mock("../../store/calls", () => ({ protectCall: vi.fn() }));
vi.mock("../../store/groupCalls", () => ({ protectGroupCall: vi.fn(), agreeToRecording: vi.fn(), answerCaptureRequest: vi.fn(), leaveGroupCall: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string, o?: { name?: string; n?: number }) => (o ? `${k} ${o.name ?? o.n}` : k) }) }));

import { captureBlockable, mergePrivacy, NO_GROUP_PRIVACY, NO_PRIVACY, privacyLine, type GroupPrivacy } from "../../lib/callPrivacy";
import { CapturePrivacy, GroupCapturePrivacy } from "./CapturePrivacy";
import { CaptureRequest, RecordingConsent } from "./ConferenceConsent";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64)";
const p = (asked_by_me: boolean, asked_by_peer: boolean, peer_can: boolean | null): CallPrivacy => ({ asked_by_me, asked_by_peer, peer_can });

function draw(privacy: CallPrivacy, phase: CallPhase = "active", ua = MAC) {
  vi.stubGlobal("navigator", { userAgent: ua });
  const html = renderToStaticMarkup(createElement(CapturePrivacy, { call: { privacy, phase, peerName: "Ana" } as CallState }));
  vi.unstubAllGlobals();
  return { button: html.startsWith("<button"), text: html.replace(/<[^>]+>/g, "") };
}

function drawGroup(privacy: Partial<GroupPrivacy>, ua = MAC) {
  vi.stubGlobal("navigator", { userAgent: ua });
  const html = renderToStaticMarkup(createElement(GroupCapturePrivacy, { call: { privacy: { ...NO_GROUP_PRIVACY, ...privacy } } as GroupCallUi }));
  vi.unstubAllGlobals();
  return { button: html.startsWith("<button"), text: html.replace(/<[^>]+>/g, "") };
}

describe("a group call without captures", () => {
  const asked = { protected: true, askedByMe: true };
  it("says blocked only while everyone can", () => {
    expect(drawGroup({})).toEqual({ button: true, text: "call.noCapture.button" });
    expect(drawGroup(asked)).toEqual({ button: false, text: "call.noCapture.blocked" });
    expect(drawGroup({ protected: true }).text).toBe("call.noCapture.blocked");
    expect(drawGroup({ ...asked, allCan: false }).text).toBe("call.noCapture.button");
    expect(drawGroup(asked, LINUX).text).toBe("call.noCapture.button");
  });

  it("names who cannot, or counts them, only for those who asked", () => {
    expect(drawGroup({ ...asked, allCan: false, cannot: ["Ana"] }).text).toBe("call.noCapture.peerCannot Ana");
    expect(drawGroup({ ...asked, allCan: false, cannot: [""] }).text).toBe("call.noCapture.peerCannot common.someone");
    expect(drawGroup({ ...asked, allCan: false, cannot: ["Ana", "Bob"] }).text).toBe("call.noCapture.devicesCannot 2");
    expect(drawGroup({ protected: true, allCan: false, cannot: ["Ana"] })).toEqual({ button: false, text: "call.noCapture.button" });
  });
});

describe("a conference", () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
  it("says that the organiser was asked", () => {
    expect(drawGroup({ asking: true, decides: false })).toEqual({ button: false, text: "call.noCapture.asked" });
  });
  it("asks for our agreement, and the organiser one request at a time", () => {
    const consent = (consentTo: string[]) => renderToStaticMarkup(createElement(RecordingConsent, { call: { consentTo } as unknown as GroupCallUi }));
    expect(consent([])).toBe("");
    expect(text(consent(["Ana"]))).toBe("|recording.wants Ana|groupCall.leave|recording.agree|");
    const request = (names: string[]) => renderToStaticMarkup(createElement(CaptureRequest, { call: { captureRequests: names.map((name) => ({ accountId: name, name })) } as unknown as GroupCallUi }));
    expect(request([])).toBe("");
    expect(text(request(["Bob", "Ana"]))).toBe("|call.noCapture.wants Bob|call.decline|call.noCapture.allow|");
  });
});

it("no button while the server has these calls turned off; what was asked still shows", () => {
  rules.no_capture = false;
  expect([draw(NO_PRIVACY).text, drawGroup({}).text]).toEqual(["", ""]);
  expect(draw(p(false, true, true)).text).toBe("call.noCapture.blocked");
  expect(drawGroup({ protected: true }).text).toBe("call.noCapture.blocked");
  rules.no_capture = true;
  expect(draw(NO_PRIVACY).button).toBe(true);
});

describe("a call without captures", () => {
  it("only the macOS and Windows apps can keep it", () => {
    expect(captureBlockable(true, MAC)).toBe(true);
    expect(captureBlockable(true, "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(true);
    expect(captureBlockable(true, LINUX)).toBe(false);
    expect(captureBlockable(false, MAC)).toBe(false);
  });

  it("has a button until someone asks, except while a call comes in", () => {
    expect(draw(NO_PRIVACY)).toEqual({ button: true, text: "call.noCapture.button" });
    expect(draw(NO_PRIVACY, "incoming").text).toBe("");
  });

  it("says so on both sides when both can", () => {
    for (const asked of [p(true, false, true), p(false, true, true), p(true, true, true)]) {
      expect(draw(asked)).toEqual({ button: false, text: "call.noCapture.blocked" });
    }
  });

  it("notes a peer that cannot, only for the one who asked", () => {
    expect(draw(p(true, false, false)).text).toBe("call.noCapture.peerCannot Ana");
    expect(draw(p(false, true, false)).text).toBe("call.noCapture.button");
  });

  it("does not say blocked before the answer, or on a computer that cannot", () => {
    expect(draw(p(true, false, null)).text).toBe("call.noCapture.button");
    expect(draw(p(false, true, true), "active", LINUX).text).toBe("call.noCapture.button");
    expect(privacyLine(p(true, false, true), false)).toBe("on");
  });

  it("is never taken back", () => {
    expect(mergePrivacy(p(true, false, null), p(false, true, true))).toEqual(p(true, true, true));
    expect(mergePrivacy(p(true, true, true), p(false, false, null))).toEqual(p(true, true, true));
    expect(mergePrivacy(p(true, false, true), undefined)).toEqual(p(true, false, true));
  });
});

const locales = import.meta.glob<{ call: { noCapture: Record<string, string> }; settings: { calls: Record<string, string> } }>("../../locales/*.json", { eager: true, import: "default" });

it("is worded in every language", () => {
  expect(Object.keys(locales)).toHaveLength(46);
  for (const [file, { call, settings }] of Object.entries(locales)) {
    for (const k of ["button", "blocked", "peerCannot"]) expect(call.noCapture[k], file).toBeTruthy();
    expect(call.noCapture.peerCannot, file).toContain("{{name}}");
    expect(call.noCapture.devicesCannot, file).toContain("{{n}}");
    expect(settings.calls.noCapture && settings.calls.noCaptureHint, file).toBeTruthy();
  }
});
