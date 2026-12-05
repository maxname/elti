// The app's own Vite, serving site/screens/ for the screenshots and the
// fit check, on a free port. Ready when it answers: its banner is coloured
// where CI is set ("\x1b[1mLocal\x1b[22m:"), so it is not read.

import { spawn } from "node:child_process";
import { join } from "node:path";

export async function startVite(root, { from = 4700, timeout = 60_000 } = {}) {
  const port = from + Math.floor(Math.random() * 300);
  const vite = spawn(join(root, "node_modules", ".bin", "vite"), ["--port", String(port), "--strictPort", "--host", "127.0.0.1"], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
  process.on("exit", () => vite.kill());
  let exited = null;
  vite.on("exit", (code) => (exited = code ?? "a signal"));
  const end = Date.now() + timeout;
  for (;;) {
    if (exited !== null) throw new Error(`vite exited with ${exited}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/site/screens/index.html`);
      if (response.ok) return { port, stop: () => vite.kill() };
    } catch {
      // Not listening yet.
    }
    if (Date.now() > end) {
      vite.kill();
      throw new Error(`vite did not answer on port ${port} in ${timeout / 1000} s`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
