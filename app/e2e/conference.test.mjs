// End-to-end test of scheduled conferences: A creates one in the UI and gets a link; B and C
// join with the link (nobody is picked in advance, they are not A's contacts); the creator opens
// the room, the others enter the call; A records (the recording rule: only the creator) and
// everyone, also C who enters later, sees that A records for as long as A does; the recording
// is stored by the core, listed, and sent to the conference's chat. Three real accounts (web
// bridges), the real server, the real UI in Chromium with fake microphones.
// See app/e2e/README.md.
//
//   node conference.test.mjs <ui url> <bridge A> <bridge B> <bridge C>
//   (UNLOCK_PASSWORD=<password> when the accounts' local data is locked, as demo_peer's is)
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";

const [uiUrl, bridgeA, bridgeB, bridgeC] = process.argv.slice(2);
const shim = readFileSync(new URL("./tauri-shim.js", import.meta.url), "utf8");
const shots = process.env.SHOTS_DIR;

const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? "/opt/pw-browsers/chromium-1194/chrome-linux/chrome",
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});

async function open(bridge, name) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 780 }, permissions: ["microphone", "camera"], locale: "en-US" });
  await ctx.addInitScript(`window.__BRIDGE_URL__ = ${JSON.stringify(bridge)};`);
  await ctx.addInitScript(shim);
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

/** A command of the page's own core (through the bridge), as the UI calls it. */
const invoke = (page, cmd, req) => page.evaluate(([c, r]) => window.__TAURI_INTERNALS__.invoke(c, r === undefined ? undefined : { req: r }), [cmd, req]);

/** Connections that are up and the voice bytes received on them. */
async function stats(page) {
  return page.evaluate(async () => {
    const out = [];
    for (const pc of window.__pcs) {
      if (pc.connectionState !== "connected") continue;
      const all = [...(await pc.getStats()).values()];
      out.push(all.find((s) => s.type === "inbound-rtp" && s.kind === "audio")?.bytesReceived ?? 0);
    }
    return out;
  });
}

const step = (msg) => console.log(`- ${msg}`);
const fail = (msg) => {
  console.error(`FAIL: ${msg}`);
  process.exitCode = 1;
};
const more = /^(More options|Mai multe opțiuni)$/;

const a = await open(bridgeA, "A");
const b = await open(bridgeB, "B");
const c = await open(bridgeC, "C");

// --- A creates the conference ------------------------------------------------------------------
await a.locator(".list-head-actions").getByRole("button", { name: more }).click();
await a.getByText(/^(New conference|Conferință nouă)$/).first().click();
const title = `Planning ${Date.now() % 100000}`;
await a.getByTestId("conference-title").fill(title);
// Tomorrow: it has not opened yet, so only its creator can start the call.
const tomorrow = new Date(Date.now() + 86_400_000);
const pad = (n) => String(n).padStart(2, "0");
await a.getByTestId("conference-date").fill(`${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`);
await a.getByTestId("conference-time").fill("10:30");
await a.getByTestId("conference-rec-creator").click();
if (shots) await a.screenshot({ path: `${shots}/conference-new.png` });
await a.getByTestId("conference-create").click();
const link = (await a.getByTestId("conference-link").innerText({ timeout: 30_000 })).trim();
if (!/^chatapp:\/\/join\/[A-Za-z0-9_-]{22}$/.test(link)) fail(`not a join link: ${link}`);
step(`A created "${title}" and got its link`);
if (shots) await a.screenshot({ path: `${shots}/conference-link.png` });
await a.getByRole("button", { name: /^(Open|Deschide)$/ }).click();
await a.getByTestId("conference-banner").waitFor({ timeout: 15_000 });
// It is listed.
const mine = async (page) => (await invoke(page, "list_conferences")).find((x) => x.title === title);
const aConf = await mine(a);
if (!aConf || aConf.recording !== "creator" || !aConf.mine) fail("the conference is not listed as created");

// --- B and C join with the link --------------------------------------------------------------
async function joinByLink(page, name) {
  await page.locator(".list-head-actions").getByRole("button", { name: more }).click();
  await page.getByText(/^(Join group via link|Intră într-un grup cu un link)$/).first().click();
  await page.getByPlaceholder("chatapp://join/…").fill(link);
  await page.getByTestId("invite-conference").waitFor({ timeout: 20_000 });
  if ((await page.getByTestId("invite-conference-blocked").count()) !== 0) fail(`${name} is told it cannot join`);
  if (shots && name === "B") await page.screenshot({ path: `${shots}/conference-preview.png` });
  await page.locator(".dialog-actions .btn-primary").click();
  await page.getByTestId("conference-banner").waitFor({ timeout: 30_000 });
}
await joinByLink(b, "B");
step("B previewed the link (time, recording rule) and joined");
// Not open yet: B cannot start the call, and the core refuses too.
if (!(await b.getByTestId("conference-start-audio").isDisabled())) fail("B can start a conference that has not opened");
const bConf = await mine(b);
const refused = await invoke(b, "group_call_start", { conversation_id: bConf.conversation_id, video: false }).then(() => "", (e) => String(e));
if (!refused.includes("conference_not_open")) fail(`B's core let it start the call: "${refused}"`);
if (bConf.can_record) fail("B is told it may record");

// --- the creator opens the room; B enters ------------------------------------------------------
await a.getByTestId("conference-start-audio").click();
// The pre-join screen (features/calls/PreJoin.tsx) first.
await a.getByTestId("prejoin-join").click({ timeout: 15_000 });
await a.locator(".call-screen.gcall").waitFor({ timeout: 30_000 });
await b.locator(".call-btn[data-tone='accept']").click({ timeout: 30_000 });
await b.locator(".call-screen.gcall .call-status[data-active='true']").waitFor({ timeout: 30_000 });
await a.waitForTimeout(6000);
const [a1, b1] = [await stats(a), await stats(b)];
if (a1.length !== 1 || b1.length !== 1) fail(`A and B are not connected (${a1.length} / ${b1.length})`);
else if (!(a1[0] > 3000 && b1[0] > 3000)) fail("no voice between A and B");
step(`A and B are in the conference's call (voice A<-B ${a1[0] ?? 0} bytes, B<-A ${b1[0] ?? 0} bytes)`);

// --- recording ---------------------------------------------------------------------------------
if ((await b.getByTestId("record-btn").count()) !== 0) fail("B has a record button although only the creator may record");
if ((await a.getByTestId("recording-bar").count()) !== 0) fail("a recording is shown before anyone records");
await a.getByTestId("record-btn").click();
await a.getByTestId("record-audio").click();
await a.getByTestId("recording-bar").waitFor({ timeout: 15_000 });
await b.getByTestId("recording-bar").waitFor({ timeout: 15_000 });
step(`B sees it: "${(await b.getByTestId("recording-bar").innerText()).replace(/\s+/g, " ")}"`);
if (shots) await b.screenshot({ path: `${shots}/conference-recording-seen.png` });
if (shots) await a.screenshot({ path: `${shots}/conference-recording.png` });

// C joins the conference and the call while it is being recorded.
await joinByLink(c, "C");
// The call in progress is announced to who just joined; C enters from the banner.
await c.locator("button.join-banner").click({ timeout: 30_000 });
await c.getByTestId("prejoin-join").click({ timeout: 15_000 });
await c.locator(".call-screen.gcall .call-status[data-active='true']").waitFor({ timeout: 30_000 });
await c.getByTestId("recording-bar").waitFor({ timeout: 15_000 });
step("C, who entered later, sees that the call is being recorded");
await a.waitForTimeout(7000);
const [a2, b2, c2] = [await stats(a), await stats(b), await stats(c)];
for (const [name, s] of [["A", a2], ["B", b2], ["C", c2]]) {
  if (s.length !== 2 || !s.every((n) => n > 3000)) fail(`${name} is not connected to both others (${JSON.stringify(s)})`);
}
// The recording is still on for B after C came in.
if ((await b.getByTestId("recording-bar").count()) !== 1) fail("B lost the recording mark when C joined");

// A stops: the mark goes away everywhere, the recording is kept on A's side.
await a.getByTestId("recording-stop").click();
await a.getByTestId("recordings-list").waitFor({ timeout: 30_000 });
await b.getByTestId("recording-bar").waitFor({ state: "detached", timeout: 15_000 });
await c.getByTestId("recording-bar").waitFor({ state: "detached", timeout: 15_000 });
step("A stopped; nobody shows a recording any more");
const recs = await invoke(a, "recordings_list", { conversation_id: aConf.conversation_id });
const rec = recs[0];
if (recs.length !== 1 || rec.state !== "ready") fail(`expected one finished recording, got ${JSON.stringify(recs)}`);
else {
  // Some eight seconds of Opus at 48 kbit/s are about 50 kB; an empty or header-only file is not.
  if (!(rec.size > 20_000)) fail(`the recording is only ${rec.size} bytes`);
  if (!rec.mime.startsWith("audio/")) fail(`unexpected recording type ${rec.mime}`);
  step(`recording stored: ${rec.size} bytes, ${rec.mime}, ${Math.round(rec.duration_ms / 1000)} s`);
  // What the core stored is a playable file: the browser decodes it and finds sound in it.
  const decoded = await a.evaluate(async (path) => {
    const bytes = await window.__TAURI_INTERNALS__.invoke("read_media", { path });
    const ctx = new AudioContext();
    const audio = await ctx.decodeAudioData(bytes);
    const data = audio.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < data.length; i += 16) peak = Math.max(peak, Math.abs(data[i]));
    return { seconds: audio.duration, peak };
  }, rec.path).catch((e) => ({ error: String(e) }));
  if (decoded.error) fail(`the recording does not decode: ${decoded.error}`);
  else if (!(decoded.seconds > 5)) fail(`the recording is ${decoded.seconds} s long`);
  else if (!(decoded.peak > 0.001)) fail("the recording is silent");
  else step(`the recording decodes: ${decoded.seconds.toFixed(1)} s of sound (peak ${decoded.peak.toFixed(3)})`);
}
if (shots) await a.screenshot({ path: `${shots}/conference-recordings.png` });

// Sent to the conference's chat: the others get the file.
await a.getByTestId("recording-send").click();
const got = async (page) => {
  for (let i = 0; i < 60; i++) {
    const conf = await mine(page);
    const msgs = await invoke(page, "get_messages", { conversation_id: conf.conversation_id, limit: 30 });
    const m = msgs.find((x) => x.attachments?.some((f) => f.file_name.startsWith("conference-")));
    if (m) return m.attachments[0];
    await page.waitForTimeout(500);
  }
  return null;
};
const atB = await got(b);
if (!atB) fail("B did not get the recording in the chat");
else if (rec && atB.size !== rec.size) fail(`B got ${atB.size} bytes, the recording has ${rec.size}`);
else step("the recording arrived in the conference's chat at B");
// The notice in the chat (what a client from before recording would see).
const bMsgs = await invoke(b, "get_messages", { conversation_id: bConf.conversation_id, limit: 30 });
if (!bMsgs.some((m) => (m.text ?? "").startsWith("⏺"))) fail("no recording notice in the chat");

// --- a video recording (the picture is the call's grid, drawn by the recorder) -----------------
await a.keyboard.press("Escape");
await a.getByTestId("recordings-list").waitFor({ state: "detached", timeout: 10_000 });
await a.getByTestId("record-btn").click();
await a.getByTestId("record-video").click();
await b.getByTestId("recording-bar").waitFor({ timeout: 15_000 });
await a.waitForTimeout(6000);
await a.getByTestId("recording-stop").click();
await a.getByTestId("recordings-list").waitFor({ timeout: 30_000 });
const video = (await invoke(a, "recordings_list", { conversation_id: aConf.conversation_id })).find((r) => r.video);
if (!video || video.state !== "ready") fail("no finished video recording");
else {
  if (!video.mime.startsWith("video/")) fail(`unexpected video recording type ${video.mime}`);
  // The browser plays it: it has a picture of the canvas size and lasts a few seconds.
  const played = await a.evaluate(async ({ path, mime }) => {
    const bytes = await window.__TAURI_INTERNALS__.invoke("read_media", { path });
    const el = document.createElement("video");
    el.muted = true;
    el.src = URL.createObjectURL(new Blob([bytes], { type: mime }));
    await new Promise((ok, no) => {
      el.onloadeddata = ok;
      el.onerror = () => no(new Error("cannot play"));
    });
    return { w: el.videoWidth, h: el.videoHeight };
  }, { path: video.path, mime: video.mime }).catch((e) => ({ error: String(e) }));
  if (played.error) fail(`the video recording does not play: ${played.error}`);
  else if (played.w !== 1280 || played.h !== 720) fail(`the video recording is ${played.w}x${played.h}`);
  else step(`video recording stored and playable: ${video.size} bytes, ${video.mime}, ${played.w}x${played.h}`);
}
if (shots) await a.screenshot({ path: `${shots}/conference-recordings-2.png` });

// --- leaving -------------------------------------------------------------------------------------
await a.keyboard.press("Escape");
for (const p of [a, b, c]) {
  await p.locator(".call-screen.gcall .call-btn[data-tone='danger']").click();
  await p.locator(".call-screen").waitFor({ state: "detached", timeout: 15_000 });
}

// --- cancelling ------------------------------------------------------------------------------
await a.getByTestId("conference-menu").click();
await a.getByText(/^(Cancel conference|Anulează conferința)$/).first().click();
await a.locator(".mantine-Modal-content").getByRole("button", { name: /^(Cancel conference|Anulează conferința)$/ }).click();
await a.locator("[data-testid='conference-banner'][data-state='cancelled']").waitFor({ timeout: 20_000 });
await b.locator("[data-testid='conference-banner'][data-state='cancelled']").waitFor({ timeout: 20_000 });
step("A cancelled the conference; B sees it cancelled");
const dead = await invoke(c, "preview_group_invite", { link }).then(() => "", (e) => String(e));
if (!dead) fail("the link of a cancelled conference still works");
if (shots) await b.screenshot({ path: `${shots}/conference-cancelled.png` });

await browser.close();
console.log(process.exitCode ? "CONFERENCE TEST FAILED" : "CONFERENCE TEST PASSED");
