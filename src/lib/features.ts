// What this build has. Elti's account and paid service (Settings › Account,
// its sign-in, the customer portal and Team) are built only with
// ELTI_ACCOUNT=1, until the service is live; release builds leave it unset.
// Vite puts the value in at build time (vite.config.ts), and
// src-tauri/build.rs reads the same variable, so the commands behind the
// panes refuse, or are not registered, in a build without it.

declare const __ELTI_ACCOUNT__: boolean;

// Unbundled consumers, where nothing defines it, get the public build.
export const ACCOUNT: boolean = typeof __ELTI_ACCOUNT__ !== "undefined" && __ELTI_ACCOUNT__;
