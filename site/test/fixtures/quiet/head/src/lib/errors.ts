// A comment that changes nothing a user sees.
export const REMEDIES: Readonly<Record<string, readonly ErrorAction[]>> = {
  timeout: ["tryAgain"],
  "ssh.*": ["tryAgain"],
};
