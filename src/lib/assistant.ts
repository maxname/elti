import { Channel, invoke } from "@tauri-apps/api/core";

export type Provider = "anthropic" | "openai" | "local" | "hosted";
export type AssistantAction = "explain" | "command";
export type AssistantConfig = { provider: Provider; model: string; endpoint: string; hasKey: boolean };
export type AssistantStatus = { config: AssistantConfig; allowed: boolean; hostedAvailable: boolean };
export type Preview = { id: string; text: string; destination: string; model: string };

export const assistant = {
  status: (host: string | null) => invoke<AssistantStatus>("ai_status", { host }),
  settings: (input: Omit<AssistantConfig, "hasKey"> & { key: string | null; clearKey: boolean }) =>
    invoke<AssistantConfig>("ai_settings", { input }),
  host: (host: string, allowed: boolean) => invoke<void>("ai_host", { host, allowed }),
  prepare: (host: string | null, action: AssistantAction, input: string) => invoke<Preview>("ai_prepare", { host, action, input }),
  send: (id: string, onText: (chunk: string) => void) => {
    const output = new Channel<string>(onText);
    return invoke<void>("ai_send", { id, output });
  },
  cancel: (id: string) => invoke<void>("ai_cancel", { id }),
};

/** Never put paragraph text, control codes, Markdown, or multiple lines in a terminal. */
export function commandFromResponse(text: string): string | null {
  const match = /^COMMAND: ([^\r\n\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+)$/.exec(text.trim());
  const command = match?.[1].trim();
  return command && command.length <= 2048 && !command.startsWith("`") ? command : null;
}

export function dangerousCommand(command: string): boolean {
  const segments = command.split(/[;&|]/);
  return segments.some((segment) => {
    const rm = /(?:^|[\s/])rm\s+(.+)/.exec(segment)?.[1];
    if (rm) {
      const flags = rm.split(/\s+/).filter((word) => /^-(?!-)[a-z]+$/i.test(word)).join("");
      if ((/[rR]/.test(flags) || /\s?--recursive\b/.test(rm)) && (/f/.test(flags) || /\s?--force\b/.test(rm))) return true;
    }
    if (/(?:^|[\s/])(?:dd|mkfs(?:\.[\w-]+)?)(?:\s|$)/.test(segment)) return true;
    const chmod = /(?:^|[\s/])chmod\s+(.+)/.exec(segment)?.[1];
    return Boolean(chmod && /(?:^|\s)(?:-[a-zA-Z]*R[a-zA-Z]*|--recursive)(?:\s|$)/.test(chmod) && /(?:^|\s)["']?\/(?:\*|\.)?["']?(?:\s|$)/.test(chmod));
  }) || /(?:^|[\s/])curl\b[^|]*\|\s*(?:sudo\s+)?(?:\/[^\s]+\/)?(?:sh|bash|dash|zsh|fish)(?:\s|$)/.test(command);
}
