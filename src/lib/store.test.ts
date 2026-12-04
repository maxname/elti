import { beforeEach, describe, expect, it, vi } from "vitest";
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

describe("transfer speed in the store", () => {
  beforeEach(() => useStore.setState({ transfers: [] }));

  const report = (transferred: number, patch: Partial<TransferProgress> = {}): TransferProgress => ({
    id: "t",
    state: "running",
    transferred,
    total: 10_000_000,
    current: "t.bin",
    error: null,
    partial: null,
    ...patch,
  });

  it("works out bytes per second from the reports, leaving out what an earlier attempt copied", () => {
    const now = vi.spyOn(Date, "now");
    const { addTransfer, updateTransfer } = useStore.getState();
    addTransfer(row("t", "t1", null));
    // Carrying on from 4 MB: those were not moved now.
    now.mockReturnValue(1000);
    updateTransfer(report(4_000_000, { resumed: 4_000_000 }));
    expect(useStore.getState().transfers[0].rate).toBeNull();
    now.mockReturnValue(2000);
    updateTransfer(report(6_400_000, { resumed: 4_000_000 }));
    expect(useStore.getState().transfers[0].rate).toBeCloseTo(2_400_000);

    now.mockReturnValue(2100);
    updateTransfer(report(10_000_000, { state: "done", resumed: 4_000_000 }));
    expect(useStore.getState().transfers[0].rate).toBeNull();
  });

  it("starts a row that waited, keeping how it treats a taken name", () => {
    const { addTransfer, patchTransfer } = useStore.getState();
    addTransfer({ ...row("q", "t1", null), wait: "waiting", size: 2100 });
    patchTransfer("q", { wait: "asking" });
    expect(useStore.getState().transfers[0].wait).toBe("asking");
    patchTransfer("q", { wait: undefined, onExisting: "keepBoth" });
    const started = useStore.getState().transfers[0];
    expect(started.wait).toBeUndefined();
    expect(started.onExisting).toBe("keepBoth");
    expect(started.size).toBe(2100);
  });

  it("keeps waiting rows when finished ones are cleared", () => {
    const { addTransfer, clearTransfers } = useStore.getState();
    addTransfer({ ...row("q", "t1", null), wait: "waiting" });
    addTransfer(row("done", "t1", "done"));
    clearTransfers("t1");
    expect(useStore.getState().transfers.map((t) => t.id)).toEqual(["q"]);
  });
});
