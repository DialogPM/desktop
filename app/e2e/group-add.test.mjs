// End-to-end test of "Add a person": a one-to-one voice call between A and B continues as a
// group call when A adds C, without a new server (full mesh). Three real accounts (web
// bridges), the real server, the real UI in Chromium with fake microphones and cameras.
// See app/e2e/README.md.
//
//   node group-add.test.mjs <ui url> <bridge A> <bridge B> <bridge C> <B's name for A> <C's name for A>
//   (UNLOCK_PASSWORD=<password> when the accounts' local data is locked, as demo_peer's is)
//
// A must have B and C in its contacts, and B and C must have A in theirs (a group call from a
// stranger does not ring).
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";

const [uiUrl, bridgeA, bridgeB, bridgeC, nameB, nameC] = process.argv.slice(2);
const shim = readFileSync(new URL("./tauri-shim.js", import.meta.url), "utf8");
const shots = process.env.SHOTS_DIR;

const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? "/opt/pw-browsers/chromium-1194/chrome-linux/chrome",
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});

// Remembers the hidden <audio> elements the calls play voices through.
const audioHook = `(() => {
  const Native = window.Audio;
  window.__audios = [];
  window.Audio = function (...args) {
    const el = new Native(...args);
    window.__audios.push(el);
    return el;
  };
  window.Audio.prototype = Native.prototype;
})();`;

async function open(bridge, name) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 780 }, permissions: ["microphone", "camera"] });
  await ctx.addInitScript(`window.__BRIDGE_URL__ = ${JSON.stringify(bridge)};`);
  await ctx.addInitScript(shim);
  await ctx.addInitScript(audioHook);
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (process.env.VERBOSE && (m.type() === "error" || m.type() === "warning")) console.log(`[${name} ${m.type()}] ${m.text()}`);
  });
  await page.goto(uiUrl);
  const password = process.env.UNLOCK_PASSWORD;
  const field = page.locator("input[type='password']");
  const visible = (loc, timeout) => loc.waitFor({ timeout }).then(() => true, () => false);
  if (password && (await visible(field.first(), 10_000))) {
    await field.first().fill(password);
    await page.keyboard.press("Enter");
  }
  const later = page.getByRole("button", { name: /^(Later|Mai târziu|Più tardi)$/ });
  if (await visible(later.first(), 4000)) await later.first().click();
  return page;
}

/** The page's peer connections that are up: audio and video received and sent on each, and
 *  whether every voice that is played has an audio track. */
async function stats(page) {
  return page.evaluate(async () => {
    const out = [];
    for (const pc of window.__pcs) {
      if (pc.connectionState !== "connected") continue;
      const all = [...(await pc.getStats()).values()];
      const find = (type, kind) => all.find((s) => s.type === type && s.kind === kind);
      out.push({
        audioIn: find("inbound-rtp", "audio")?.bytesReceived ?? 0,
        videoIn: find("inbound-rtp", "video")?.bytesReceived ?? 0,
        videoOut: find("outbound-rtp", "video")?.bytesSent ?? 0,
      });
    }
    const playing = window.__audios.filter((a) => a.srcObject);
    return {
      connected: out,
      made: window.__pcs.length,
      voices: playing.length,
      silent: playing.filter((a) => a.srcObject.getAudioTracks().length === 0).length,
    };
  });
}

const step = (msg) => console.log(`- ${msg}`);
const fail = (msg) => {
  console.error(`FAIL: ${msg}`);
  process.exitCode = 1;
};
const sum = (list, key) => list.reduce((n, x) => n + x[key], 0);

const a = await open(bridgeA, "A");
const b = await open(bridgeB, "B");
const c = await open(bridgeC, "C");

// --- a one-to-one voice call between A and B -------------------------------------------------
await a.getByText(nameB, { exact: true }).first().click();
await a.getByRole("button", { name: /^(Voice call|Apel vocal|Chiamata vocale)$/ }).first().click();
await b.locator(".call-btn[data-tone='accept']").click({ timeout: 20_000 });
await a.locator(".call-status[data-active='true']").waitFor({ timeout: 30_000 });
await b.locator(".call-status[data-active='true']").waitFor({ timeout: 30_000 });
await a.waitForTimeout(2500);
step("A and B are in a one-to-one voice call");

// --- A adds C: the call continues as a group call ----------------------------------------------
const addPerson = /^(Add a person|Adaugă o persoană)$/;
await a.getByRole("button", { name: addPerson }).click();
const picker = a.locator(".call-add");
await picker.getByText(nameC, { exact: true }).first().click();
if (shots) await a.screenshot({ path: `${shots}/add-picker.png` });
await picker.getByRole("button", { name: /^(Add|Adaugă)$/ }).click();

// B is moved by itself; C gets an ordinary group call it can decline.
await b.locator(".call-screen.gcall").waitFor({ timeout: 30_000 });
step("B was moved into the group call");
await c.locator(".call-btn[data-tone='accept']").waitFor({ timeout: 30_000 });
if ((await c.locator(".call-btn[data-tone='danger']").count()) !== 1) fail("C cannot decline the call");
step("C rings with a group call (accept / decline)");
if (shots) await c.screenshot({ path: `${shots}/add-incoming.png` });

// The one-to-one call ends on both sides once they are connected in the group call.
await a.locator(".call-screen:not(.gcall)").waitFor({ state: "detached", timeout: 30_000 });
await b.locator(".call-screen:not(.gcall)").waitFor({ state: "detached", timeout: 30_000 });
await a.locator(".call-screen.gcall").waitFor({ timeout: 5000 });
const a1 = await stats(a);
const b1 = await stats(b);
step(`one-to-one call over; A and B connected in the group call (${a1.connected.length} / ${b1.connected.length} connections up)`);
if (a1.connected.length !== 1 || b1.connected.length !== 1) fail("A and B are not connected to each other in the group call");
await a.waitForTimeout(3000);
const a2 = await stats(a);
const b2 = await stats(b);
if (!(sum(a2.connected, "audioIn") > 3000 && sum(b2.connected, "audioIn") > 3000)) fail("no audio between A and B in the group call");
step(`voice A<-B ${sum(a2.connected, "audioIn")} bytes, B<-A ${sum(b2.connected, "audioIn")} bytes after the move`);

await c.locator(".call-btn[data-tone='accept']").click();
await c.locator(".call-screen.gcall").waitFor({ timeout: 30_000 });
await a.waitForTimeout(7000);
const [a3, b3, c3] = [await stats(a), await stats(b), await stats(c)];
step(`C joined: connections up A ${a3.connected.length}, B ${b3.connected.length}, C ${c3.connected.length}`);
for (const [name, s] of [["A", a3], ["B", b3], ["C", c3]]) {
  if (s.connected.length !== 2) fail(`${name} is connected to ${s.connected.length} of the 2 others`);
  if (!s.connected.every((p) => p.audioIn > 3000)) fail(`${name} does not hear everyone`);
  if (s.silent > 0 || s.voices < 2) fail(`${name} plays ${s.voices} voices, ${s.silent} of them without an audio track`);
  if (sum(s.connected, "videoOut") > 0) fail(`${name} sends video although nobody turned a camera on`);
}
if (shots) await a.screenshot({ path: `${shots}/add-group.png` });

// --- the camera turned on during the group voice call ------------------------------------------
const cameraOn = /^(Camera on|Pornește camera|Attiva fotocamera)$/;
await a.getByRole("button", { name: cameraOn }).click();
await b.locator("video.gcall-video").waitFor({ timeout: 15_000 });
await c.locator("video.gcall-video").waitFor({ timeout: 15_000 });
await a.waitForTimeout(4000);
const [a4, b4, c4] = [await stats(a), await stats(b), await stats(c)];
step(`camera on A: B received ${sum(b4.connected, "videoIn")} video bytes, C ${sum(c4.connected, "videoIn")}`);
if (!(sum(b4.connected, "videoIn") > 5000 && sum(c4.connected, "videoIn") > 5000)) fail("the others do not receive A's camera");
if (sum(b4.connected, "videoOut") > 0 || sum(c4.connected, "videoOut") > 0) fail("a camera sends although its owner did not turn it on");
if ((await b.locator("video.gcall-video").count()) !== 1) fail("B shows more than A's camera");
if (a4.made !== a3.made || b4.made !== b3.made) fail("the camera opened new peer connections");
for (const [name, s] of [["A", a4], ["B", b4], ["C", c4]]) {
  if (s.silent > 0) fail(`${name} lost a voice when the camera was turned on`);
}
if (shots) await b.screenshot({ path: `${shots}/add-group-camera.png` });

// --- leaving -------------------------------------------------------------------------------------
await a.locator(".call-btn[data-tone='danger']").click();
await a.locator(".call-screen").waitFor({ state: "detached", timeout: 15_000 });
await b.waitForTimeout(3000);
const b5 = await stats(b);
if (b5.connected.length !== 1) fail("B and C did not stay in the call after A left");
step("A left; B and C are still in the call");
await b.locator(".call-btn[data-tone='danger']").click();
await c.locator(".call-btn[data-tone='danger']").click();
await b.locator(".call-screen").waitFor({ state: "detached", timeout: 15_000 });
await c.locator(".call-screen").waitFor({ state: "detached", timeout: 15_000 });
await a.waitForTimeout(3000);

// --- a move that does not happen: the one-to-one call goes on ---------------------------------
// B never gets the "move" (lost on the way), so it does not follow A into the group call. A
// gives up after a while, leaves the group call and stays in the call with B.
await b.evaluate(() => {
  window.__DROP_CALL_KINDS__ = ["move"];
});
await a.getByRole("button", { name: /^(Voice call|Apel vocal|Chiamata vocale)$/ }).first().click();
await b.locator(".call-btn[data-tone='accept']").click({ timeout: 20_000 });
await a.locator(".call-status[data-active='true']").waitFor({ timeout: 30_000 });
await b.locator(".call-status[data-active='true']").waitFor({ timeout: 30_000 });
await a.getByRole("button", { name: addPerson }).click();
await picker.getByText(nameC, { exact: true }).first().click();
await picker.getByRole("button", { name: /^(Add|Adaugă)$/ }).click();
await a.locator(".call-screen.gcall").waitFor({ timeout: 30_000 });
step("second call: A entered the group call (the same group again), B did not get the move");
const a6 = await stats(a);
// Longer than the 25 seconds A waits for B in the group call.
await a.locator(".call-screen.gcall").waitFor({ state: "detached", timeout: 45_000 });
if ((await a.locator(".call-screen:not(.gcall) .call-status[data-active='true']").count()) !== 1) fail("A is not back in the call with B");
if ((await b.locator(".call-screen:not(.gcall) .call-status[data-active='true']").count()) !== 1) fail("B's call with A did not survive");
if ((await b.locator(".call-screen.gcall").count()) !== 0) fail("B entered the group call without the move");
await a.waitForTimeout(3000);
const [a7, b7] = [await stats(a), await stats(b)];
step(`move given up: A and B still talk (A<-B ${sum(a7.connected, "audioIn") - sum(a6.connected, "audioIn")} more bytes)`);
if (a7.connected.length !== 1 || b7.connected.length !== 1) fail("the one-to-one call is not connected any more");
if (!(sum(a7.connected, "audioIn") - sum(a6.connected, "audioIn") > 20_000)) fail("the voice stopped while the move was tried");
await a.getByRole("button", { name: addPerson }).waitFor({ timeout: 5000 });
await c.locator(".call-screen").waitFor({ state: "detached", timeout: 60_000 });
step("C stopped ringing once A left the group call");
await a.locator(".call-btn[data-tone='danger']").click();
await b.locator(".call-screen").waitFor({ state: "detached", timeout: 15_000 });

await browser.close();
console.log(process.exitCode ? "ADD PERSON TEST FAILED" : "ADD PERSON TEST PASSED");
