export const REMEDIES: Readonly<Record<string, readonly ErrorAction[]>> = {
  timeout: ["tryAgain", "editHost"],
  "ssh.*": ["tryAgain"],
};
