import { createRoot } from "react-dom/client";

import { getCurrentWindow } from "@tauri-apps/api/window";

import "./styles.css";
import { App } from "./App";
import { osFromAgent, showOs } from "./lib/platform";
import { startTheme } from "./lib/theme";
import { startUiScale } from "./lib/uiScale";
import { MenuBarPanel } from "./views/MenuBarPanel";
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
    // The Settings window and the menu bar item's panel load the same page; the label tells them apart.
    const label = getCurrentWindow().label;
    document.documentElement.dataset.window = label;
    // The size of the interface from the first frame: the one last shown, until the settings are read.
    startUiScale(label);
    const page = label === "settings" ? <SettingsWindow /> : label === "tray" ? <MenuBarPanel /> : <App />;
    createRoot(document.getElementById("root") as HTMLElement).render(page);
  });
