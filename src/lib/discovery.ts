export const providers = ["aws", "hetzner", "digitalOcean", "proxmox", "ansible", "tailscale"] as const;
export type Provider = (typeof providers)[number];
export interface Source {
  id: string;
  name: string;
  provider: Provider;
  location: string;
  username: string;
  profile: string;
  privateIp: boolean;
  periodic: boolean;
  /** Whether a token is saved in the vault. The token itself is never sent here. */
  hasToken?: boolean;
  /** Which Proxmox VE token is saved (`user@realm!name`), without its secret. */
  tokenId?: string;
  /** The saved hosts that came from this source. */
  hosts?: number;
  lastCheck?: LastCheck | null;
}
/** How the last look at a source ended: the hosts it showed, or the code of why it showed none. */
export interface LastCheck {
  at: number;
  hosts: number | null;
  error: string | null;
  args?: Record<string, string>;
  /** The guests the source has but could not show, by why. */
  skipped?: SkippedGroup[];
}
/** Why a guest the source has is not among its hosts (`sshterm_core::discovery::SkipReason`). */
export const skipReasons = ["agent", "denied", "timeout", "unavailable", "noAddress"] as const;
export type SkipReason = (typeof skipReasons)[number];
/** The guests left out for one reason: how many, and the first few by name. */
export interface SkippedGroup {
  reason: SkipReason;
  count: number;
  names: string[];
}
/** What a check answers: the hosts the source shows, and the guests it could not. */
export interface Checked {
  hosts: number;
  skipped?: SkippedGroup[];
}
/** A form's source as it is sent to be saved, checked or previewed: with the token typed, empty for "the saved one". */
export interface SourceDraft {
  id: string;
  name: string;
  provider: Provider;
  location: string;
  username: string;
  profile: string;
  privateIp: boolean;
  periodic: boolean;
  token: string;
}
/** What is changed in a saved source. Without `token`, the saved one stays. */
export interface SourceEdit {
  name: string;
  location: string;
  username: string;
  profile: string;
  privateIp: boolean;
  periodic: boolean;
  token?: string;
  /** The person confirmed that the saved token may go to the new address; the core refuses without it. */
  sendSavedToken?: boolean;
}
/**
 * Where a source's token is sent, as the core tells places apart
 * (`sshterm_core::discovery::destination`): an address by its scheme, host
 * and port, anything else by its text.
 */
export function destination(location: string): string {
  const text = location.trim();
  const at = text.indexOf("://");
  if (at < 0) return text;
  const scheme = text.slice(0, at).toLowerCase();
  let authority = text.slice(at + 3).split(/[/?#]/)[0].toLowerCase();
  if (scheme === "https" && authority.endsWith(":443")) authority = authority.slice(0, -4);
  return `${scheme}://${authority}`;
}
/** Which fields a provider's form has. */
export const providerFields: Record<Provider, { token: boolean; location: "none" | "file" | "regions" | "endpoint"; profile: boolean; privateIp: boolean }> = {
  aws: { token: false, location: "regions", profile: true, privateIp: true },
  hetzner: { token: true, location: "none", profile: false, privateIp: true },
  digitalOcean: { token: true, location: "none", profile: false, privateIp: true },
  proxmox: { token: true, location: "endpoint", profile: false, privateIp: false },
  ansible: { token: false, location: "file", profile: false, privateIp: false },
  tailscale: { token: false, location: "none", profile: false, privateIp: false },
};
/** The providers a phone can ask: those read over HTTPS, not with a command-line tool or a local file. */
export const phoneProviders: readonly Provider[] = ["hetzner", "digitalOcean", "proxmox"];
export interface Candidate {
  key: string;
  name: string;
  address: string;
  port: number;
  username: string;
  group: string;
  tags: string[];
}
export interface Batch {
  nonce: string;
  preview: { rows: { host: Candidate; status: "new" | "tracked" | "duplicate" | "changed" }[]; vanished: [string, string][] };
  /** The guests the source could not show. Their saved hosts are not among `vanished`. */
  skipped?: SkippedGroup[];
}

/** What a Proxmox VE token lacks, as the code of the error the core gives for it. */
export type TokenFault = "discoveryTokenSecretOnly" | "discoveryTokenNoName" | "discoveryTokenNoUser" | "discoveryTokenNoSecret" | "discoveryTokenFormat";

/** What was typed or pasted for a token, without the spaces around it and the header's own words before it. */
export function bareToken(raw: string): string {
  let token = raw.trim();
  for (const prefix of ["authorization:", "pveapitoken="]) {
    if (token.toLowerCase().startsWith(prefix)) token = token.slice(prefix.length).trim();
  }
  return token;
}

/**
 * A Proxmox VE API token as it is sent, `user@realm!name=secret`, or what it
 * lacks. The same check as the core's (`sshterm_core::discovery::proxmox_token`),
 * made here so that the form says it before anything is asked.
 */
export function proxmoxToken(raw: string): { token: string; id: string; secret: string } | { fault: TokenFault } {
  const token = bareToken(raw);
  // eslint-disable-next-line no-control-regex
  if (!token || /[\s\u0000-\u001f\u007f-\u009f]/.test(token)) return { fault: "discoveryTokenFormat" };
  const eq = token.indexOf("=");
  const id = eq < 0 ? token : token.slice(0, eq);
  const secret = eq < 0 ? null : token.slice(eq + 1);
  const bang = id.indexOf("!");
  if (bang < 0) return { fault: secret === null && !id.includes("@") ? "discoveryTokenSecretOnly" : "discoveryTokenNoName" };
  const user = id.slice(0, bang);
  const at = user.indexOf("@");
  if (at <= 0 || at === user.length - 1) return { fault: "discoveryTokenNoUser" };
  if (bang === id.length - 1) return { fault: "discoveryTokenNoName" };
  if (!secret) return { fault: "discoveryTokenNoSecret" };
  return { token: `${id}=${secret}`, id, secret };
}

/**
 * A whole Proxmox VE token pasted into one of the form's two fields, as its
 * two parts; null when the text is not a whole token.
 */
export function splitProxmoxToken(raw: string): { id: string; secret: string } | null {
  const token = bareToken(raw);
  const bang = token.indexOf("!");
  const eq = token.indexOf("=", bang + 1);
  if (bang < 0 || eq < 0) return null;
  return { id: token.slice(0, eq), secret: token.slice(eq + 1).trim() };
}

/** Whether a name looks like a Proxmox VE user (`root@pam`) rather than one to sign in over SSH with. */
export function looksLikeProxmoxUser(name: string): boolean {
  return /^[^@\s!=]+@[^@\s!=]+$/.test(name.trim());
}
