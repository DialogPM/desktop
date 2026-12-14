// The direct file transfer protocol, held to the cases the phone answers too
// (mobile/test/fixtures/transfer_protocol_cases.json, mobile/test/transfer_protocol_test.dart).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isRelayCandidate, validDataSdp, validSdp } from "./callChecks";
import { effectiveRate, paceDelay, RATE_CHOICES, directIceServers, overallDone, parseEntry, parseFrame, plainLength, timeLeft, validGet, CHUNK, WINDOW, ACK_EVERY, BUFFER_HIGH, EMPTY_FINGERPRINT, RECORD_OVERHEAD } from "./transferProtocol";
import { createHash } from "node:crypto";

interface Cases {
  frames: { text: string; frame: unknown }[];
  entries: { value: string; entry: unknown }[];
  gets: { sizes: number[]; i: number; o: number; ok: boolean }[];
  done: { sizes: number[]; index: number; position: number; done: number }[];
  timeLeft: { remaining: number; rate: number; text: string }[];
  plain: { sealed: number; plain: number }[];
  rates: { mine: number; theirs: number; rate: number }[];
  pace: { bytes: number; rate: number; ms: number }[];
  ice: { servers: { urls: string | string[] }[]; urls: string[] }[];
  sdp: { name: string; sdp: string; data: boolean; call: boolean }[];
  relay: { candidate: string; relay: boolean }[];
}

const cases = JSON.parse(readFileSync(resolve(__dirname, "../../../mobile/test/fixtures/transfer_protocol_cases.json"), "utf8")) as Cases;
const files = (sizes: number[]) => sizes.map((size, k) => ({ name: `f${k}`, size }));

describe("direct file transfer protocol", () => {
  it("reads the frames of the channel and nothing else", () => {
    for (const c of cases.frames) expect(parseFrame(c.text), c.text.slice(0, 60)).toEqual(c.frame);
  });

  it("reads the transfer's entry in the conversation", () => {
    for (const c of cases.entries) expect(parseEntry(c.value), c.value.slice(0, 60)).toEqual(c.entry);
    expect(parseEntry(null)).toBeNull();
  });

  it("serves only bytes of the files that were offered", () => {
    for (const c of cases.gets) expect(validGet(files(c.sizes), { i: c.i, o: c.o }), JSON.stringify(c)).toBe(c.ok);
  });

  it("counts progress over all the files", () => {
    for (const c of cases.done) expect(overallDone(files(c.sizes), c.index, c.position)).toBe(c.done);
  });

  it("counts the file bytes inside sealed records", () => {
    for (const c of cases.plain) expect(plainLength(c.sealed), JSON.stringify(c)).toBe(c.plain);
    expect(EMPTY_FINGERPRINT).toBe(createHash("sha256").update("").digest("hex"));
    // The record format of the native side (crates/chat-core/src/transfer_crypto.rs).
    const rs = readFileSync(resolve(__dirname, "../../../crates/chat-core/src/transfer_crypto.rs"), "utf8");
    expect(rs).toContain(`pub const RECORD: usize = ${CHUNK.toLocaleString("en-US").replaceAll(",", "_")};`);
    expect(rs).toContain("const NONCE: usize = 12;");
    expect(rs).toContain("const TAG: usize = 16;");
    expect(RECORD_OVERHEAD).toBe(12 + 16);
  });

  it("holds a transfer to the lower of the two speed limits", () => {
    for (const c of cases.rates) expect(effectiveRate(c.mine, c.theirs), JSON.stringify(c)).toBe(c.rate);
    for (const c of cases.pace) expect(paceDelay(c.bytes, c.rate), JSON.stringify(c)).toBe(c.ms);
    expect(RATE_CHOICES[0]).toBe(0);
    expect([...RATE_CHOICES].sort((a, b) => a - b)).toEqual(RATE_CHOICES);
  });

  it("tells the time left", () => {
    for (const c of cases.timeLeft) expect(timeLeft(c.remaining, c.rate), JSON.stringify(c)).toBe(c.text);
  });

  it("keeps the address finders and drops the relays", () => {
    for (const c of cases.ice) {
      const out = directIceServers(c.servers);
      expect(out.flatMap((s) => s.urls)).toEqual(c.urls);
      expect(JSON.stringify(out)).not.toMatch(/credential|username|turn/);
    }
  });

  it("accepts only a lone data channel as a transfer's connection", () => {
    for (const c of cases.sdp) {
      expect(validDataSdp(c.sdp), c.name).toBe(c.data);
      expect(validSdp(c.sdp), `${c.name} (as a call)`).toBe(c.call);
    }
  });

  it("knows a relay candidate", () => {
    for (const c of cases.relay) expect(isRelayCandidate(c.candidate), c.candidate).toBe(c.relay);
  });

  it("keeps its numbers in a workable relation", () => {
    // A frame fits what every WebRTC stack takes; the window covers several acknowledgements
    // and more than the channel's own buffer.
    expect(CHUNK).toBeLessThanOrEqual(256 * 1024);
    expect(WINDOW).toBeGreaterThanOrEqual(2 * ACK_EVERY);
    expect(WINDOW).toBeGreaterThan(BUFFER_HIGH);
  });
});
