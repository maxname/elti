import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Host, KnownHost, SshKey, Vault } from "./api";
import { loadTabs, plannedSteps, restoreTabs, saveTabs, snapshotTabs, wouldAsk } from "./lastTabs";
import { type FilesTab, HOME, type PaneLayout, type Tab, type TerminalTab, layoutOrder, newPane, sharesOf } from "./store";

function host(id: string, address: string, patch: Partial<Host> = {}): Host {
  return {
    id,
    label: id,
    address,
    port: 22,
    username: "deploy",
    hasPassword: false,
    keyId: "k-plain",
    groupId: null,
    jumpHostId: null,
    tags: [],
    color: "blue",
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
    ...patch,
  };
}

function known(address: string, port = 22): KnownHost {
  return { id: `kh-${address}`, host: address, port, algorithm: "ssh-ed25519", fingerprint: "SHA256:x", publicKey: "", addedAt: 0 };
}

function key(id: string, patch: Partial<SshKey> = {}): SshKey {
  return {
    id,
    name: id,
    publicKey: "",
    algorithm: "ssh-ed25519",
    fingerprint: "SHA256:k",
    hasPassphrase: false,
    updatedAt: 0,
    addedAt: null,
    encrypted: false,
    bits: null,
    file: null,
    ...patch,
  };
}

const web = host("web-01", "10.0.4.21");
const db = host("db-primary", "10.0.4.12", { port: 5022 });
const fresh = host("backup", "192.0.2.61"); // its key is not in Known Hosts
const VAULT: Vault = {
  groups: [],
  hosts: [web, db, fresh],
  keys: [key("k-plain")],
  snippets: [],
  forwards: [],
  knownHosts: [known("10.0.4.21"), known("10.0.4.12", 5022)],
};

/** A tab split as in the mockup: web-01 on the left, db-primary over a local shell on the right, with shares moved. */
function splitTab(): TerminalTab {
  const a = { ...newPane("pa", web, "uptime"), status: "open" as const, opened: true };
  const b = newPane("pb", db, null);
  const c = newPane("pc", null, null);
  const layout: PaneLayout = { split: "right", parts: [{ pane: "pa" }, { split: "down", parts: [{ pane: "pb" }, { pane: "pc" }], sizes: [0.7, 0.3] }], sizes: [0.4, 0.6] };
  return { id: "pa", kind: "terminal", panes: [a, b, c], layout, focus: "pb", broadcast: ["pa", "pb"] };
}

function filesTab(of: Host): FilesTab {
  return { id: `f-${of.id}`, kind: "files", hostId: of.id, title: of.label, target: "", color: null };
}

function terminal(tabs: Tab[], index: number): TerminalTab {
  const tab = tabs[index];
  if (tab.kind !== "terminal") throw new Error("not a terminal tab");
  return tab;
}

beforeEach(() => localStorage.clear());

describe("the tabs of last time", () => {
  it("come back split as they were, with their shares, the pane with the keyboard and the tab in front", () => {
    const saved = snapshotTabs([splitTab(), filesTab(web)], "f-web-01");
    expect(saved.active).toBe(1);
    // What was in them is not kept: no output, no snippet, no typing to several panes.
    expect(JSON.stringify(saved)).not.toContain("uptime");
    expect(JSON.stringify(saved)).not.toContain("broadcast");

    const { tabs, activeTab } = restoreTabs(saved, VAULT, { localTerminal: true });
    expect(tabs.map((tab) => tab.kind)).toEqual(["terminal", "files"]);
    expect(activeTab).toBe(tabs[1].id);

    const tab = terminal(tabs, 0);
    const byId = new Map(tab.panes.map((pane) => [pane.id, pane]));
    const order = layoutOrder(tab.layout).map((id) => byId.get(id)!.hostId);
    expect(order).toEqual(["web-01", "db-primary", null]);
    expect(tab.layout).toMatchObject({ split: "right", sizes: [0.4, 0.6], parts: [{}, { split: "down", sizes: [0.7, 0.3] }] });
    // New ids throughout; the tab is named after its first pane, as a new one is.
    expect(tab.id).toBe(layoutOrder(tab.layout)[0]);
    expect(tab.panes.map((pane) => pane.id)).not.toContain("pa");
    expect(byId.get(tab.focus)!.hostId).toBe("db-primary");
    expect(tab.broadcast).toBeNull();
    // Every session starts again: none is taken for open, none runs a snippet again.
    for (const pane of tab.panes) {
      expect(pane).toMatchObject({ status: "connecting", opened: false, initialInput: null });
      expect(pane.held).toBeFalsy();
    }
  });

  it("bring a local tab back with the profile it ran, named as it was before the profiles are listed", () => {
    const local = newPane("pl", null, null, { id: "p-fish", name: "fish" });
    const plain = newPane("pp", null, null);
    const tabs: TerminalTab[] = [local, plain].map((pane) => ({
      id: pane.id,
      kind: "terminal",
      panes: [pane],
      layout: { pane: pane.id },
      focus: pane.id,
      broadcast: null,
    }));
    const saved = snapshotTabs(tabs, "pl");
    // One opened with the default keeps nothing more than before.
    expect(saved.tabs[1]).toMatchObject({ panes: [{ id: "pp", hostId: null }] });
    expect(JSON.stringify(saved.tabs[1])).not.toContain("profileId");
    const back = restoreTabs(JSON.parse(JSON.stringify(saved)), VAULT, { localTerminal: true }).tabs;
    expect(terminal(back, 0).panes[0]).toMatchObject({ hostId: null, profileId: "p-fish", title: "fish" });
    expect(terminal(back, 1).panes[0]).toMatchObject({ hostId: null, profileId: null });
  });

  it("bring a pane back to the tmux or screen session it was attached to", () => {
    const attached = { ...newPane("pt", web, null), session: "elti-2" };
    const plain = newPane("pn", db, null);
    const tab: TerminalTab = {
      id: "pt",
      kind: "terminal",
      panes: [attached, plain],
      layout: { split: "right", parts: [{ pane: "pt" }, { pane: "pn" }] },
      focus: "pt",
      broadcast: null,
    };
    const saved = snapshotTabs([tab], "pt");
    expect(saved.tabs[0]).toMatchObject({ panes: [{ id: "pt", session: "elti-2" }, { id: "pn" }] });
    expect(JSON.stringify(saved.tabs[0])).not.toContain('"session":null');
    const back = terminal(restoreTabs(JSON.parse(JSON.stringify(saved)), VAULT, { localTerminal: true }).tabs, 0);
    expect(back.panes.map((pane) => pane.session ?? null)).toEqual(["elti-2", null]);
    // What is not a name is not taken for one.
    const odd = JSON.parse(JSON.stringify(saved));
    odd.tabs[0].panes[0].session = 42;
    expect(terminal(restoreTabs(odd, VAULT, { localTerminal: true }).tabs, 0).panes[0].session).toBeUndefined();
  });

  it("leave out hosts deleted since, and a local shell where there is none; the rest take the room", () => {
    const saved = snapshotTabs([splitTab(), filesTab(db)], "pa");
    const without: Vault = { ...VAULT, hosts: [web, fresh] };
    const { tabs, activeTab } = restoreTabs(saved, without, { localTerminal: false });
    expect(tabs).toHaveLength(1);
    const tab = terminal(tabs, 0);
    expect(tab.panes.map((pane) => pane.hostId)).toEqual(["web-01"]);
    expect(tab.layout).toEqual({ pane: tab.panes[0].id });
    // The pane with the keyboard went: the first left takes it.
    expect(tab.focus).toBe(tab.panes[0].id);
    expect(activeTab).toBe(tab.id);

    // Nothing left of a tab: it does not come back, and the hosts are in front.
    const gone = restoreTabs(snapshotTabs([splitTab()], "pa"), { ...VAULT, hosts: [] }, { localTerminal: false });
    expect(gone).toEqual({ tabs: [], activeTab: HOME });
  });

  it("hold a pane on a host that would ask something, and leave its files closed", () => {
    const single = { id: "x", kind: "terminal" as const, panes: [newPane("x", fresh, null)], layout: { pane: "x" }, focus: "x", broadcast: null };
    const { tabs } = restoreTabs(snapshotTabs([single, filesTab(fresh), filesTab(web)], HOME), VAULT, { localTerminal: true });
    expect(tabs.map((tab) => tab.kind)).toEqual(["terminal", "files"]);
    expect(terminal(tabs, 0).panes[0].held).toBe(true);
    expect((tabs[1] as FilesTab).hostId).toBe("web-01");
  });

  it("put a layout that does not hold together any more side by side, and shares that do not add up right", () => {
    const tab = splitTab();
    const saved = snapshotTabs([tab], "pa");
    // A layout naming a pane that is not there, and one without a part.
    (saved.tabs[0] as { layout: unknown }).layout = { split: "right", parts: [{ pane: "pa" }, { pane: "zz" }] };
    let restored = terminal(restoreTabs(saved, VAULT, { localTerminal: true }).tabs, 0);
    expect(restored.layout).toMatchObject({ split: "right" });
    expect(layoutOrder(restored.layout)).toHaveLength(3);

    (saved.tabs[0] as { layout: unknown }).layout = { split: "sideways", parts: [] };
    restored = terminal(restoreTabs(saved, VAULT, { localTerminal: true }).tabs, 0);
    expect(layoutOrder(restored.layout)).toHaveLength(3);

    (saved.tabs[0] as { layout: unknown }).layout = { split: "down", parts: [{ pane: "pa" }, { pane: "pb" }, { pane: "pc" }], sizes: [2, 2, 4] };
    restored = terminal(restoreTabs(saved, VAULT, { localTerminal: true }).tabs, 0);
    const layout = restored.layout as Extract<PaneLayout, { split: string }>;
    expect(sharesOf(layout)).toEqual([0.25, 0.25, 0.5]);
    expect(layout.sizes).toEqual([0.25, 0.25, 0.5]);
  });

  it("are kept between launches, written only when they change, and read as none when what is kept is not theirs", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const saved = snapshotTabs([splitTab()], "pa");
    const last = saveTabs(saved);
    saveTabs(saved, last);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(loadTabs()).toEqual(saved);

    for (const odd of ["not json", "{}", '{"version":99,"tabs":[]}', '{"version":1,"tabs":"x"}', "null"]) {
      localStorage.setItem("elti.lastTabs", odd);
      expect(loadTabs()).toBeNull();
    }
    // Saved tabs with odd entries in them: those are passed over.
    localStorage.setItem("elti.lastTabs", JSON.stringify({ version: 1, active: 5, tabs: [null, { kind: "chart" }, { kind: "terminal", panes: "x" }, { kind: "files", hostId: "web-01" }] }));
    const { tabs, activeTab } = restoreTabs(loadTabs()!, VAULT, { localTerminal: true });
    expect(tabs.map((tab) => tab.kind)).toEqual(["files"]);
    expect(activeTab).toBe(HOME);
  });

  it("are not a reason to fail where storage is shut", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(() => saveTabs(snapshotTabs([splitTab()], "pa"))).not.toThrow();
    expect(loadTabs()).toBeNull();
  });
});

describe("whether connecting would ask something", () => {
  it("asks about a host key not in Known Hosts, here or on a jump host", () => {
    expect(wouldAsk(web, VAULT)).toBe(false);
    expect(wouldAsk(fresh, VAULT)).toBe(true);
    const behind = host("inner", "10.0.4.30", { jumpHostId: "backup" });
    const vault = { ...VAULT, hosts: [...VAULT.hosts, behind], knownHosts: [...VAULT.knownHosts, known("10.0.4.30")] };
    expect(wouldAsk(behind, vault)).toBe(true);
    expect(wouldAsk({ ...behind, jumpHostId: "web-01" }, vault)).toBe(false);
    // On another port it is another host.
    expect(wouldAsk({ ...web, port: 2222 }, VAULT)).toBe(true);
  });

  it("asks for a sign-in without a saved password or a key that opens by itself", () => {
    expect(wouldAsk({ ...web, keyId: null }, VAULT)).toBe(true);
    expect(wouldAsk({ ...web, keyId: null, hasPassword: true }, VAULT)).toBe(false);
    const locked = { ...VAULT, keys: [key("k-plain", { encrypted: true })] };
    expect(wouldAsk(web, locked)).toBe(true);
    const saved = { ...VAULT, keys: [key("k-plain", { encrypted: true, hasPassphrase: true })] };
    expect(wouldAsk(web, saved)).toBe(false);
    expect(wouldAsk({ ...web, keyId: "deleted" }, VAULT)).toBe(true);
  });

  it("does not go round a loop of jump hosts for ever", () => {
    const a = host("a", "10.0.0.1", { jumpHostId: "b" });
    const b = host("b", "10.0.0.2", { jumpHostId: "a" });
    const vault = { ...VAULT, hosts: [a, b], knownHosts: [known("10.0.0.1"), known("10.0.0.2")] };
    expect(wouldAsk(a, vault)).toBe(false);
  });

  it("shows the steps it will take, outermost jump host first, none of them started", () => {
    const behind = host("inner", "10.0.4.30", { jumpHostId: "web-01" });
    const steps = plannedSteps(behind, { ...VAULT, hosts: [...VAULT.hosts, behind] });
    expect(steps.map((step) => `${step.kind}:${step.host}`)).toEqual([
      "reach:web-01",
      "hostKey:web-01",
      "signIn:web-01",
      "reach:inner",
      "hostKey:inner",
      "signIn:inner",
      "shell:inner",
    ]);
    expect(steps.every((step) => step.state === "pending")).toBe(true);
    expect(steps[3]).toMatchObject({ via: "web-01", target: true });
    expect(steps[0]).toMatchObject({ via: null, target: false });
  });
});
