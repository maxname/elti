import { invoke } from "@tauri-apps/api/core";

export type Provider = "apple" | "google" | "github";
export type Capability = "sync" | "team" | "ai_proxy";
export type BillingStatus = "free" | "pending" | "active" | "suspended";
export type Connection = "online" | "offline" | "license_unavailable" | "clock";

export type AccountStatus = {
  profile: { id: string; email: string; billing_status: BillingStatus } | null;
  signed_in: boolean;
  connection: Connection;
  grants: Capability[];
  refresh_due: boolean;
};

export type Challenge = { challenge_id: string; expires_in: number; resend_after: number };

export const accountApi = {
  status: () => invoke<AccountStatus>("account_status"),
  email: (email: string, language: string, replaces: string | null) =>
    invoke<Challenge>("account_email", { email, language, replaces }),
  verify: (challenge: string, code: string) => invoke<AccountStatus>("account_verify", { challenge, code }),
  oauth: (provider: Provider, link: boolean) => invoke<void>("account_oauth", { provider, link }),
  exchange: () => invoke<AccountStatus | null>("account_exchange"),
  cancel: () => invoke<void>("account_cancel"),
  logout: () => invoke<void>("account_logout"),
  portal: () => invoke<void>("account_portal"),
};
