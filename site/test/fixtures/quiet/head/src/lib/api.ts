// A comment that changes nothing a user sees.
import { invoke } from "@tauri-apps/api/core";

export const DEFAULT_SETTINGS: Settings = {
  general: { language: "system" },
  terminal: { fontSize: 13, scrollback: 10_000 },
  connections: { keepAlive: true },
};
