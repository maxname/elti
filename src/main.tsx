import { createRoot } from "react-dom/client";

import { getCurrentWindow } from "@tauri-apps/api/window";

import "./styles.css";
import { App } from "./App";
import { osFromAgent, showOs } from "./lib/platform";
import { startTheme } from "./lib/theme";
import { SettingsWindow } from "./views/SettingsWindow";

// Dark or light from the first frame: the one last shown, until the settings are read.
startTheme();
// The system's font from the first frame too; the main window confirms it with the core's word.
showOs(osFromAgent(navigator.userAgent));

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
    // The Settings window loads the same page; its label tells them apart.
    const settings = getCurrentWindow().label === "settings";
    createRoot(document.getElementById("root") as HTMLElement).render(settings ? <SettingsWindow /> : <App />);
  });
