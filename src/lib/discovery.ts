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
}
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
