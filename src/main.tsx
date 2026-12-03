import { createRoot } from "react-dom/client";

import "./styles.css";
import { App } from "./App";

// xterm.js measures its font once, when a terminal opens. Wait for the
// terminal face (briefly) so the first terminal is not laid out with a fallback.
const fonts = Promise.all([
  document.fonts.load('13px "JetBrains Mono Variable"'),
  document.fonts.load('bold 13px "JetBrains Mono Variable"'),
]);
const patience = new Promise((resolve) => setTimeout(resolve, 1500));

void Promise.race([fonts, patience])
  .catch(() => undefined)
  .then(() => {
    // No StrictMode: its double-mounted effects would open every connection twice.
    createRoot(document.getElementById("root") as HTMLElement).render(<App />);
  });
