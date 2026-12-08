// A small Chrome DevTools Protocol client over Node's built-in WebSocket:
// open a page at an exact viewport, wait, screenshot. No dependencies.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function launch(chrome = process.env.CHROME) {
  if (!chrome) throw new Error("Set CHROME to a Chromium binary");
  const profile = mkdtempSync(join(tmpdir(), "elti-cdp-"));
  const proc = spawn(chrome, [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--force-color-profile=srgb",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "about:blank",
  ]);
  const endpoint = await new Promise((resolve, reject) => {
    let text = "";
    proc.stderr.on("data", (chunk) => {
      text += chunk;
      const match = text.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) resolve(match[1]);
    });
    proc.on("exit", () => reject(new Error(`chrome exited: ${text}`)));
  });
  const ws = new WebSocket(endpoint);
  await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
  let next = 0;
  const waiting = new Map();
  const listeners = new Set();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && waiting.has(message.id)) {
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    } else {
      for (const listener of listeners) listener(message);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });

  return {
    async page({ width, height, scale = 2, mobile = false, reducedMotion = true }) {
      const { targetId } = await send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      const call = (method, params) => send(method, params, sessionId);
      await call("Page.enable");
      await call("Runtime.enable");
      await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile });
      if (mobile) await call("Emulation.setTouchEmulationEnabled", { enabled: true });
      const features = [{ name: "prefers-color-scheme", value: "dark" }];
      if (reducedMotion) features.push({ name: "prefers-reduced-motion", value: "reduce" });
      await call("Emulation.setEmulatedMedia", { features });
      const errors = [];
      listeners.add((m) => {
        if (m.sessionId !== sessionId) return;
        if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      });
      return {
        errors,
        /** Any other command of the protocol, for this page (touches: Input.dispatchTouchEvent). */
        call,
        async goto(url, settle = 1500) {
          const loaded = new Promise((resolve) => {
            const listener = (m) => {
              if (m.sessionId === sessionId && m.method === "Page.loadEventFired") {
                listeners.delete(listener);
                resolve();
              }
            };
            listeners.add(listener);
          });
          await call("Page.navigate", { url });
          await loaded;
          await new Promise((resolve) => setTimeout(resolve, settle));
        },
        async eval(expression) {
          const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
          if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
          return result.value;
        },
        async shot(path, { fullPage = false, format = "png" } = {}) {
          let clip;
          if (fullPage) {
            const { cssContentSize } = await call("Page.getLayoutMetrics");
            clip = { x: 0, y: 0, width, height: Math.ceil(cssContentSize.height), scale: 1 };
          }
          const { data } = await call("Page.captureScreenshot", { format, clip, captureBeyondViewport: fullPage });
          writeFileSync(path, Buffer.from(data, "base64"));
        },
        close: () => send("Target.closeTarget", { targetId }),
      };
    },
    async close() {
      ws.close();
      proc.kill();
      await new Promise((resolve) => setTimeout(resolve, 300));
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
