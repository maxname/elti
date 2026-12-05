// What shells tell the terminal beside their output, in the escape sequences
// a tab's name is made of: the folder (OSC 7, OSC 9;9, iTerm2's CurrentDir),
// prompts and commands (OSC 133) and user variables such as the Git branch
// (OSC 1337 SetUserVar, base64 as iTerm2 and WezTerm have it).

/**
 * The folder in an OSC 7 report (`file://host/Users/dev/x%20y`), decoded;
 * `null` for what is not one. On Windows a path comes as `/C:/Users/dev`.
 */
export function cwdOfOsc7(data: string): string | null {
  const match = /^file:\/\/[^/]*(\/.*)$/.exec(data.trim());
  if (!match) return null;
  let path: string;
  try {
    path = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return /^\/[A-Za-z]:[\\/]/.test(path) ? path.slice(1).replace(/\//g, "\\") : path;
}

/**
 * The folder in ConEmu's OSC 9;9 (`9;"C:\Users\dev"`), which Windows
 * Terminal's documentation gives PowerShell and cmd prompts; `null` for any
 * other OSC 9 (a notification).
 */
export function cwdOfOsc9(data: string): string | null {
  const match = /^9;(.+)$/s.exec(data);
  if (!match) return null;
  const path = match[1].trim().replace(/^"(.*)"$/, "$1");
  return path || null;
}

/** A mark of OSC 133: where a prompt starts (A), a command starts (C) and ends (D, with its code). */
export type ShellMark = { mark: "A" | "B" } | { mark: "C"; commandLine: string | null } | { mark: "D"; exitCode: number | null };

/**
 * An OSC 133 mark. The command line comes with C as kitty's and Ghostty's
 * hooks send it (`cmdline_url=` percent-encoded, or `cmdline=`).
 */
export function shellMark(data: string): ShellMark | null {
  const [mark, ...fields] = data.split(";");
  switch (mark) {
    case "A":
    case "B":
      return { mark };
    case "C": {
      let commandLine: string | null = null;
      // A command line may hold ";" where it was not escaped: what follows the key is all of it.
      const at = fields.findIndex((field) => field.startsWith("cmdline_url=") || field.startsWith("cmdline="));
      if (at >= 0) {
        const field = fields.slice(at).join(";");
        if (field.startsWith("cmdline_url=")) {
          const text = field.slice("cmdline_url=".length);
          try {
            commandLine = decodeURIComponent(text);
          } catch {
            commandLine = text;
          }
        } else {
          commandLine = field.slice("cmdline=".length);
        }
      }
      return { mark, commandLine };
    }
    case "D": {
      const code = fields[0] !== undefined && /^-?\d+$/.test(fields[0]) ? Number(fields[0]) : null;
      return { mark, exitCode: code };
    }
    default:
      return null;
  }
}

/** What an OSC 1337 says that a tab has a use for: a user variable, or the folder. */
export type ItermReport = { kind: "userVar"; name: string; value: string } | { kind: "currentDir"; path: string };

export function itermReport(data: string): ItermReport | null {
  if (data.startsWith("SetUserVar=")) {
    const rest = data.slice("SetUserVar=".length);
    const equals = rest.indexOf("=");
    if (equals <= 0) return null;
    const value = fromBase64(rest.slice(equals + 1));
    return value === null ? null : { kind: "userVar", name: rest.slice(0, equals), value };
  }
  if (data.startsWith("CurrentDir=")) {
    const path = data.slice("CurrentDir=".length);
    return path ? { kind: "currentDir", path } : null;
  }
  return null;
}

/** UTF-8 text in base64; `null` for what is not base64. */
export function fromBase64(text: string): string | null {
  const clean = text.replace(/\s/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return null;
  try {
    const bytes = Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
