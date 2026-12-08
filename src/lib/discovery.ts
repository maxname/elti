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
}
