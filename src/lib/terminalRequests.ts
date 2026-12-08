// Things asked of a terminal tab from outside its view, such as the command
// palette running a snippet in the session in front.

export type TerminalRequest =
  | { tabId: string; kind: "type"; script: string; run: boolean }
  | { tabId: string; kind: "clear" }
  /** Split beside the pane with the keyboard, on the same host: what the split keys do. */
  | { tabId: string; kind: "split"; direction: "right" | "down" };

const EVENT = "elti:terminal";

export function askTerminal(request: TerminalRequest) {
  window.dispatchEvent(new CustomEvent<TerminalRequest>(EVENT, { detail: request }));
}

/** Calls `listener` for every request; returns the way to stop. */
export function onTerminalRequest(listener: (request: TerminalRequest) => void): () => void {
  const handle = (event: Event) => listener((event as CustomEvent<TerminalRequest>).detail);
  window.addEventListener(EVENT, handle);
  return () => window.removeEventListener(EVENT, handle);
}
