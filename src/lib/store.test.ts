import { beforeEach, describe, expect, it } from "vitest";
import type { TransferProgress } from "./api";
import { type Transfer, useStore } from "./store";

function row(id: string, tabId: string, state: TransferProgress["state"] | null, partial: string | null = null): Transfer {
  return {
    id,
    tabId,
    direction: "upload",
    name: `${id}.bin`,
    source: `/local/${id}.bin`,
    from: "/local",
    to: "/srv",
    progress:
      state === null
        ? null
        : { id, state, transferred: 10, total: 20, current: `${id}.bin`, error: state === "failed" ? { code: "invalid", args: {}, message: "lost" } : null, partial },
  };
}

describe("Clear Finished", () => {
  beforeEach(() => useStore.setState({ transfers: [] }));

  it("clears only the completed transfers of its tab", () => {
    const { addTransfer, clearTransfers } = useStore.getState();
    for (const transfer of [
      row("done", "t1", "done"),
      row("failed", "t1", "failed", "failed.bin.part"),
      row("cancelled", "t1", "cancelled", "cancelled.bin.part"),
      row("cancelledEarly", "t1", "cancelled"),
      row("running", "t1", "running"),
      row("starting", "t1", null),
      row("otherTab", "t2", "done"),
    ]) {
      addTransfer(transfer);
    }

    clearTransfers("t1");

    // Stopped rows stay: only they can carry on from their `.part` or remove it.
    expect(useStore.getState().transfers.map((t) => t.id)).toEqual([
      "failed",
      "cancelled",
      "cancelledEarly",
      "running",
      "starting",
      "otherTab",
    ]);
  });
});
