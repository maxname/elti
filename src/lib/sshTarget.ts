import type { QuickSshTarget } from "./api";

type ErrorReason = "address" | "port" | "user";

export type SshAddress =
  | { address: string; username?: string; port?: number }
  | { error: ErrorReason };

const NAME = /^[\p{L}\p{N}_.-]+$/u;
const USER = /^[\p{L}\p{N}_.+$\\-]+$/u;
const bytes = (value: string) => new TextEncoder().encode(value).length;

export function sshPort(value: string): number | undefined {
  if (value.length > 1024 || !/^\d+$/.test(value)) return;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : undefined;
}

function isIpv6(address: string): boolean {
  const [ip, scope, extra] = address.split("%");
  if (extra !== undefined || (scope !== undefined && !NAME.test(scope))) return false;
  try {
    return ip.includes(":") && Boolean(new URL(`http://[${ip}]/`).hostname);
  } catch {
    return false;
  }
}

/** Parses an SSH destination or the two supported spellings of ssh with -p.
 * Omitted user and port stay omitted so the caller can keep its own defaults. */
export function parseSshAddress(input: string): SshAddress {
  // Bound work before tokenizing an address pasted from a terminal or clipboard.
  if (input.length > 1024) return { error: "address" };
  const value = input.trim();
  if (!value || /[\r\n]/.test(value)) return { error: "address" };

  let endpoint = value;
  let optionPort: string | undefined;
  if (/^ssh[ \t]/.test(value)) {
    const words = value.split(/[ \t]+/);
    if (words.length === 2) {
      [, endpoint] = words;
    } else if (words.length === 4 && words[1] === "-p") {
      [, , optionPort, endpoint] = words;
    } else if (words.length === 4 && words[2] === "-p") {
      [, endpoint, , optionPort] = words;
    } else {
      return { error: "address" };
    }
  }

  const at = endpoint.indexOf("@");
  const username = at < 0 ? undefined : endpoint.slice(0, at);
  if (username !== undefined && (!USER.test(username) || username.startsWith("-") || bytes(username) > 255)) {
    return { error: "user" };
  }

  const destination = endpoint.slice(at + 1);
  let address = destination;
  let suffixPort: string | undefined;
  if (destination.startsWith("[")) {
    const bracketed = /^\[([^\]]+)\](?::(.*))?$/.exec(destination);
    if (!bracketed || !isIpv6(bracketed[1])) return { error: "address" };
    [, address, suffixPort] = bracketed;
  } else {
    const colon = destination.indexOf(":");
    // Bare IPv6 is an address. A port after IPv6 requires brackets.
    if (colon >= 0 && colon === destination.lastIndexOf(":")) {
      address = destination.slice(0, colon);
      suffixPort = destination.slice(colon + 1);
    }
  }

  if (bytes(address) > 253 || (address.includes(":")
    ? !isIpv6(address)
    : !NAME.test(address) || !/[\p{L}\p{N}]/u.test(address) || /^[.-]/.test(address))) {
    return { error: "address" };
  }

  if (optionPort !== undefined && suffixPort !== undefined) return { error: "port" };
  const portText = optionPort ?? suffixPort;
  const port = portText === undefined ? undefined : sshPort(portText);
  if (portText !== undefined && port === undefined) return { error: "port" };
  return { address, username, port };
}

export function quickSshTarget(query: string): QuickSshTarget | undefined {
  const parsed = parseSshAddress(query);
  if ("error" in parsed || !parsed.username) return;
  return { address: parsed.address, username: parsed.username, port: parsed.port ?? 22 };
}
