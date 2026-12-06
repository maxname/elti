// Elti on the emulator, opening a host (CI: the "Android (emulator)" job,
// after scripts/android-smoke.sh). The debug APK's web view can be debugged
// (wry turns it on in debug builds), so this drives the real interface over
// the DevTools protocol, as a finger would through the same buttons:
//
//   1. a host is saved for the test sshd on the runner (10.0.2.2 is the
//      runner from inside the emulator), and the Hosts page comes up;
//   2. a tap on its row connects, Trust and Connect takes its host key, and
//      the session's bar says Connected;
//   3. `touch /tmp/elti-e2e` is typed and run, and the file shows up on the
//      server (checked by the job, docker exec);
//   4. the glyphs: the emulator's WebGL is SwiftShader, a software renderer
//      that draws xterm's glyph atlas garbled, so the screen must be drawn
//      with the browser's text (`data-renderer="dom"`, src/lib/renderer.ts),
//      and the command just typed must be on it as text;
//   5. `sleep 60` is run and stopped with ctrl from the key row and c from
//      the keyboard (Ctrl+C), which the next command proves by running;
//   6. Files in the session's strip lists the home folder over SFTP, a file
//      is downloaded to the phone, and Back returns to the same session;
//   7. Journal in the strip opens the session's command journal (the test
//      user's shell is bash, so the shell integration records commands):
//      a command run just before is listed and found by a search, and Run
//      again in its sheet, once the question is answered, runs it once
//      more (its file, deleted on the server meanwhile, comes back), and
//      the journal then holds it twice.
//   8. the system's Back (KEYCODE_BACK, as the button or the gesture sends
//      it): from the journal and from the host's files to the session, from
//      the session to Hosts, closing the host's settings (asking first,
//      Discard changes?, when something was typed in them), and from Hosts
//      Elti goes to the background, still running; brought back, its
//      session is still connected and runs a command.
//
// What ran is checked on the server (`docker exec sshd`); what is drawn, in
// the page, where the browser's text can be read (on a real GPU, drawn with
// WebGL, it cannot, and only the server is asked).
//
// Pictures of the screens go to $OUT (android-hosts.png, android-terminal.png,
// android-files.png, android-journal.png, android-discard.png,
// android-back.png).
//
//   node scripts/android-e2e.mjs <pid of sh.elti.app>
// Env: SSHD_PORT (2222), SSHD_USER, SSHD_PASSWORD, OUT (android-e2e).

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const pid = process.argv[2];
if (!pid) throw new Error("usage: android-e2e.mjs <pid>");
const port = Number(process.env.SSHD_PORT ?? 2222);
const user = process.env.SSHD_USER ?? "elti";
const password = process.env.SSHD_PASSWORD ?? "";
const out = process.env.OUT ?? "android-e2e";
mkdirSync(out, { recursive: true });

const adb = (...args) => execFileSync("adb", args, { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shot = (name) => writeFileSync(join(out, name), adb("exec-out", "screencap", "-p"));
/** Whether `path` is on the test server. */
const onServer = (path) => {
  try {
    execFileSync("docker", ["exec", "sshd", "test", "-e", path]);
    return true;
  } catch {
    return false;
  }
};
/** Waits until `path` is on the server. */
async function untilOnServer(what, path, seconds) {
  const end = Date.now() + seconds * 1000;
  while (!onServer(path)) {
    if (Date.now() > end) {
      shot("android-failed.png");
      throw new Error(`${what}: no ${path} on the server in ${seconds} s`);
    }
    await sleep(500);
  }
}

// ---- the web view's DevTools ----------------------------------------------

adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid}`);
let target;
for (let i = 0; i < 30 && !target; i++) {
  try {
    const pages = await (await fetch("http://127.0.0.1:9222/json")).json();
    target = pages.find((p) => p.type === "page" && p.webSocketDebuggerUrl);
  } catch {
    // Not listening yet.
  }
  if (!target) await sleep(1000);
}
if (!target) throw new Error("the web view has no DevTools page: is this a debug build?");

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = () => reject(new Error("could not reach the web view's DevTools"));
});
let next = 0;
const waiting = new Map();
socket.onmessage = (event) => {
  const message = JSON.parse(event.data);
  const reply = waiting.get(message.id);
  if (!reply) return;
  waiting.delete(message.id);
  if (message.error) reply.reject(new Error(message.error.message));
  else reply.resolve(message.result);
};
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });

/** Runs `source` in the page and gives back what it returns (awaited). */
async function page(source) {
  const result = await call("Runtime.evaluate", { expression: `(async () => { ${source} })()`, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(`in the page: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
  return result.result.value;
}

/** Waits until `check` (page source returning a value) is truthy. */
async function until(what, check, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const value = await page(check).catch(() => null);
    if (value) return value;
    if (Date.now() > end) {
      shot("android-failed.png");
      const text = await page("return document.body.innerText.slice(0, 2000)").catch(() => "");
      throw new Error(`${what}: not in ${seconds} s. On the screen:\n${text}`);
    }
    await sleep(500);
  }
}

const tap = (selector) => page(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error("no ${selector.replace(/"/g, "'")}"); el.click(); return true;`);
// A button's words, before the key it may show (Trust and Connect ↵; hidden on a phone, still in its text).
const buttonWith = (text) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(text)}))`;

/** Types into the session as the keyboard would: the text, then Return. */
async function typeLine(text) {
  await page(`document.querySelector("[data-session] .xterm-helper-textarea").focus(); return true;`);
  if (text) await call("Input.insertText", { text });
  await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await call("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
}

// ---- the test --------------------------------------------------------------

const label = "e2e-sshd";
await until("the phone shell", `return !!document.querySelector('[data-shell="phone"] [role="tablist"]')`, 90);

// A container left from an earlier run would already have the files: start without them.
execFileSync("docker", ["exec", "sshd", "rm", "-f", "/tmp/elti-e2e", "/tmp/elti-after-ctrl-c", "/tmp/elti-e2e-sftp-ready", "/tmp/elti-after-back"]);

console.log("saving the host");
await page(`
  await window.__TAURI_INTERNALS__.invoke("host_save", { input: {
    label: ${JSON.stringify(label)}, address: "10.0.2.2", port: ${port}, username: ${JSON.stringify(user)},
    password: { action: "set", value: ${JSON.stringify(password)} },
    keyId: null, groupId: null, jumpHostId: null, tags: [], color: "teal", agentAccess: false, journal: true,
  } });
  location.reload();
  return true;
`).catch(() => undefined); // the reload drops the answer
const row = `button[aria-label="Connect to ${label}"]`;
await until("the host on the Hosts page", `return !!document.querySelector(${JSON.stringify(row)})`);
shot("android-hosts.png");

console.log("connecting");
await tap(row);
await until("the host key question", `return !!${buttonWith("Trust and Connect")}`);
await page(`${buttonWith("Trust and Connect")}.click(); return true;`);
await until("Connected in the session's bar", `return document.querySelector("[data-session] [role=status]")?.textContent.startsWith("Connected")`, 60);
// Connected is the channel's; the shell prints its prompt a little later.
// What is typed meanwhile waits in the pty, and every check below waits for
// its file on the server, so a slow shell only takes longer.
await sleep(2000);

console.log("running a command");
await typeLine("touch /tmp/elti-e2e");
await untilOnServer("the command typed in Elti", "/tmp/elti-e2e", 20);

console.log("the glyphs");
const drawn = await page(`
  const gl = document.createElement("canvas").getContext("webgl2");
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  const gpu = gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : null;
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return { gpu, renderer: document.querySelector("[data-session] [data-renderer]")?.dataset.renderer ?? null, kept: localStorage.getItem("elti.renderer") };
`);
console.log(`WebGL renderer: ${drawn.gpu ?? "none"}; the screen is drawn with ${drawn.renderer}; kept for the device: ${drawn.kept}`);
if (!drawn.renderer) throw new Error("the screen does not say how it is drawn (data-renderer)");
// The same names as src/lib/renderer.ts.
const software = /swiftshader|llvmpipe|softpipe|lavapipe|swrast|software|basic render driver|offscreen/i.test(drawn.gpu ?? "");
if (drawn.renderer === "webgl" && software) {
  shot("android-failed.png");
  throw new Error(`the screen is drawn with WebGL on ${drawn.gpu}, which draws the glyphs wrong`);
}
if (drawn.renderer === "dom") {
  await until("the command on the screen, as text", `return document.querySelector("[data-session] .xterm-rows")?.textContent.includes("touch /tmp/elti-e2e")`, 15);
}

console.log("Ctrl+C from the key row");
await typeLine("sleep 60");
await sleep(800);
await tap('[role="toolbar"] button[aria-label="ctrl"]');
await page(`document.querySelector("[data-session] .xterm-helper-textarea").focus(); return true;`);
await call("Input.insertText", { text: "c" });
await sleep(500);
// Runs only once sleep is gone: well before its 60 s if Ctrl+C stopped it.
await typeLine("touch /tmp/elti-after-ctrl-c");
await untilOnServer("a command after Ctrl+C", "/tmp/elti-after-ctrl-c", 15);
shot("android-terminal.png");

console.log("opening the host's SFTP files from the session");
const sample = `elti-e2e-sftp-${Date.now()}.txt`;
await typeLine(`printf 'Elti SFTP\\n' > "$HOME/${sample}" && touch /tmp/elti-e2e-sftp-ready`);
await untilOnServer("the SFTP test file was created", "/tmp/elti-e2e-sftp-ready", 20);
await page(`document.activeElement?.blur(); return true;`);
await tap('[data-session] button[aria-label="Files"]');
await until("the SFTP home listing", `return document.querySelector('[data-phone-files]')?.innerText.includes(${JSON.stringify(sample)})`);
shot("android-files.png");
await page(`${buttonWith(sample)}.click(); return true;`);
await page(`${buttonWith("Download")}.click(); return true;`);
await until("the file downloaded to the phone", `
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const path = await invoke("phone_files_root");
  const files = await invoke("local_list", { path });
  return files.some(file => file.name === ${JSON.stringify(sample)} && file.size === 10);`);
await tap('[data-phone-files] button[aria-label="Back to Session"]');
await until("back to the same connected terminal", `return document.querySelector('[data-session]')?.checkVisibility() && document.querySelector('[data-session] [role=status]')?.textContent.startsWith('Connected')`);

console.log("the session's command journal");
const mark = `/tmp/elti-journal-${Date.now()}`;
const command = `touch ${mark}`;
await typeLine(command);
await untilOnServer("the command for the journal", mark, 20);
// Gone again, so that only running it again brings it back.
execFileSync("docker", ["exec", "sshd", "rm", "-f", mark]);
await page(`document.activeElement?.blur(); return true;`);
await tap('[data-session] button[aria-label="Journal"]');
const journalRows = `[...document.querySelectorAll("[data-phone-journal] [role=listitem]")].filter((row) => row.textContent.includes(${JSON.stringify(command)}))`;
await until("the command in the journal", `return ${journalRows}.length === 1`, 30);
shot("android-journal.png");
await page(`document.querySelector('[data-phone-journal] input[type="search"]').focus(); return true;`);
await call("Input.insertText", { text: "elti-journal" });
await until("only the command found by the search", `
  const rows = document.querySelectorAll("[data-phone-journal] [role=listitem]");
  return rows.length === 1 && rows[0].textContent.includes(${JSON.stringify(command)});`, 10);
await page(`${journalRows}[0].querySelector("button").click(); return true;`);
await until("the command's sheet", `return !!document.querySelector('[role=dialog][aria-label="Command"]')`, 10);
await page(`${buttonWith("Run again")}.click(); return true;`);
const question = `document.querySelector('[role=dialog][aria-label^="Run this command again"]')`;
await until("the question before running it again", `return !!${question}`, 10);
// Nothing runs before the answer.
await sleep(1000);
if (onServer(mark)) throw new Error("the command ran again before the question was answered");
await page(`[...${question}.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("Run")).click(); return true;`);
await untilOnServer("the command run again from the journal", mark, 20);
await until("back to the session after running it", `return !document.querySelector("[data-phone-journal]") && document.querySelector("[data-session]")?.checkVisibility()`, 10);
await page(`document.activeElement?.blur(); return true;`);
await tap('[data-session] button[aria-label="Journal"]');
await until("the command twice in the journal", `return ${journalRows}.length === 2`, 20);
await tap('[data-phone-journal] button[aria-label="Back to Session"]');
await until("the journal closed over the connected session", `return !document.querySelector("[data-phone-journal]") && document.querySelector('[data-session] [role=status]')?.textContent.startsWith('Connected')`, 10);

console.log("the system's Back");
/** Android's Back, with the keyboard down first (with it up, Back only takes it down). */
async function pressBack() {
  await page(`document.activeElement?.blur(); return true;`);
  await sleep(500);
  adb("shell", "input", "keyevent", "KEYCODE_BACK");
}
/** Page source: whether one of `selector` is on the screen (another tab's stays mounted, out of sight). */
const shown = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.checkVisibility({ visibilityProperty: true }))`;
const connected = `[...document.querySelectorAll("[data-session]")].some((el) => el.checkVisibility({ visibilityProperty: true }) && el.querySelector("[role=status]")?.textContent.startsWith("Connected"))`;
// Leaving the screen would lock the vault where the phone can unlock it,
// and this test has no finger to put on the emulator.
await page(`
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const settings = await invoke("settings_get");
  await invoke("settings_set", { settings: { ...settings, vault: { ...settings.vault, lockOnSleep: false } } });
  return true;
`);
await tap('[data-session] button[aria-label="Journal"]');
await until("the journal again", `return ${shown("[data-phone-journal]")}`);
await pressBack();
await until("Back from the journal to the connected session", `return ${connected} && !document.querySelector("[data-phone-journal]")`, 15);
await tap('[data-session] button[aria-label="Files"]');
await until("the host's files again", `return ${shown("[data-phone-files]")}`);
await pressBack();
await until("Back from the files to the connected session", `return ${connected} && !${shown("[data-phone-files]")}`, 15);
await pressBack();
await until("Back from the session to Hosts", `return ${shown(row)}`, 15);
await tap(`button[aria-label="Settings of ${label}"]`);
await until("the host's settings", `return !!document.querySelector("[role=dialog]")`, 15);
await pressBack();
await until("Back closing the host's settings", `return !document.querySelector("[role=dialog]") && ${shown(row)}`, 15);
// With a change in them, Back asks first; Back again keeps editing, and
// only Discard closes them, saving nothing.
await tap(`button[aria-label="Settings of ${label}"]`);
await until("the host's settings again", `return !!document.querySelector("[role=dialog]")`, 15);
await page(`const field = document.querySelector('[role=dialog] input[type="text"], [role=dialog] input:not([type])'); field.focus(); field.select(); return true;`);
await call("Input.insertText", { text: "renamed-by-e2e" });
const discardQuestion = `document.querySelector('[role=dialog][aria-label="Discard changes?"]')`;
await pressBack();
await until("Discard changes? on Back", `return !!${discardQuestion}`, 10);
await pressBack();
await until("Keep editing on Back again", `return !${discardQuestion} && [...document.querySelectorAll("[role=dialog] input")].some((field) => field.value === "renamed-by-e2e")`, 10);
await pressBack();
await until("Discard changes? on Back once more", `return !!${discardQuestion}`, 10);
await page(`[...${discardQuestion}.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith("Discard")).click(); return true;`);
await until("the settings closed after Discard, nothing saved", `return !document.querySelector("[role=dialog]") && ${shown(row)}`, 10);
shot("android-discard.png");
const inFront = () => /mCurrentFocus=.*sh\.elti\.app/.test(adb("shell", "dumpsys", "window").toString());
await pressBack();
for (let i = 0; inFront(); i++) {
  if (i > 20) {
    shot("android-failed.png");
    throw new Error("Back from Hosts did not take Elti to the background");
  }
  await sleep(500);
}
const still = adb("shell", "pidof", "sh.elti.app").toString().trim();
if (still !== pid) throw new Error(`Back from Hosts closed Elti (was ${pid}, now ${still || "not running"})`);
adb("shell", "am", "start", "-n", "sh.elti.app/.MainActivity");
for (let i = 0; !inFront(); i++) {
  if (i > 20) throw new Error("Elti did not come back to the front");
  await sleep(500);
}
// A tap on the host goes back to its session, open all along.
await tap(row);
await until("the session still connected after the background", `return ${connected}`, 30);
await typeLine("touch /tmp/elti-after-back");
await untilOnServer("a command after coming back from the background", "/tmp/elti-after-back", 20);
shot("android-back.png");

socket.close();
console.log(`Elti ran commands with ${drawn.renderer === "dom" ? "the browser's text" : "WebGL"}, stopped one with Ctrl+C, downloaded a file over SFTP and ran a command again from the journal in the same session, and went back with the system's Back to the background and returned to it.`);
