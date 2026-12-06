declare const __ELTI_ACCOUNT__: boolean;

// Vitest and other unbundled consumers default to the public build.
export const ACCOUNT = typeof __ELTI_ACCOUNT__ !== "undefined" && __ELTI_ACCOUNT__;
