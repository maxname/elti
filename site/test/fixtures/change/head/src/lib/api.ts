import { invoke } from "@tauri-apps/api/core";

export const DEFAULT_SETTINGS: Settings = {
  general: { language: "system" },
  terminal: { fontSize: 14, scrollback: 10_000, ligatures: false },
  connections: { keepAlive: true },
};
