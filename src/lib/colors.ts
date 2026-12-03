// Host colours. A host's colour is a small label on its row and its tabs; it
// never paints a whole row, tab or terminal. Orange is left out: it belongs
// to the app.

import type { Host } from "./api";

export const HOST_COLORS = [
  { key: "red", label: "Red", value: "#F0607A" },
  { key: "yellow", label: "Yellow", value: "#E6B93F" },
  { key: "green", label: "Green", value: "#5CC17E" },
  { key: "teal", label: "Teal", value: "#3EBDB4" },
  { key: "blue", label: "Blue", value: "#5B9DF5" },
  { key: "purple", label: "Purple", value: "#A383F2" },
  { key: "pink", label: "Pink", value: "#E87DB8" },
  { key: "grey", label: "Grey", value: "#A79CA8" },
] as const;

/** Names an earlier palette used, mapped to their nearest colour today. */
const RENAMED: Record<string, string> = { orange: "yellow", violet: "purple" };

/** The palette key a stored colour name stands for, or `null` when there is none. */
export function colorKey(name: string | null | undefined): string | null {
  if (!name) return null;
  const key = RENAMED[name] ?? name;
  return HOST_COLORS.some((c) => c.key === key) ? key : null;
}

/** The colour of a host: the chosen one, or a stable pick based on its id. */
export function hostColor(host: Pick<Host, "id" | "color">): string {
  const key = colorKey(host.color);
  if (key) return HOST_COLORS.find((c) => c.key === key)!.value;
  let sum = 0;
  for (const char of host.id) sum = (sum * 31 + char.charCodeAt(0)) >>> 0;
  return HOST_COLORS[sum % HOST_COLORS.length].value;
}
