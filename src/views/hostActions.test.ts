import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Host, type HostInput, api } from "../lib/api";
import { i18n } from "../lib/i18n";
import { useStore } from "../lib/store";
import { CONNECT_ALL_LIMIT, changedTags, copyLabel, deleteHosts, duplicateHost, duplicateInput, hostsActions, hostsMenu, moveHosts, parseTags, tagHosts } from "./hostActions";

function host(label: string, more: Partial<Host> = {}): Host {
  return {
    id: `h-${label}`,
    label,
    address: `${label}.example.net`,
    port: 2222,
    username: "deploy",
    hasPassword: false,
    keyId: null,
    groupId: null,
    jumpHostId: null,
    tags: [],
    color: null,
    agentAccess: false,
    lastConnectedAt: null,
    updatedAt: 0,
    ...more,
  };
}

let saved: HostInput[];
beforeEach(async () => {
  await i18n.changeLanguage("en");
  saved = [];
  useStore.setState({ notice: null });
  vi.spyOn(api, "hostSave").mockImplementation(async (input) => {
    saved.push(input);
    return host(input.label, { id: input.id ?? "h-new" });
  });
  vi.spyOn(useStore.getState(), "refreshVault").mockResolvedValue();
});
afterEach(() => vi.restoreAllMocks());

describe("a copy of a host", () => {
  it("is named after the host, with a number when that name is taken too", async () => {
    expect(copyLabel("web-01", ["web-01"])).toBe("web-01 copy");
    expect(copyLabel("web-01", ["web-01", "web-01 copy"])).toBe("web-01 copy 2");
    expect(copyLabel("web-01", ["web-01 copy", "web-01 copy 2"])).toBe("web-01 copy 3");
    await i18n.changeLanguage("ru");
    expect(copyLabel("web-01", [])).toBe("web-01 копия");
    await i18n.changeLanguage("zh-Hans");
    expect(copyLabel("web-01", [])).toBe("web-01 副本");
  });

  it("carries the settings and what the host points at, and none of the record's own secrets", () => {
    const original = host("db", {
      hasPassword: true,
      keyId: "k-1",
      groupId: "g-1",
      jumpHostId: "h-bastion",
      tags: ["prod", "eu"],
      color: "blue",
      agentAccess: true,
      agentGrant: { id: "grant", issuedAt: 1, expiresAt: 2, recordingFolder: null },
      forwardAgent: true,
      agentSocket: "/run/agent.sock",
      containersSudo: true,
      shellIntegration: false,
      journal: true,
      monitorOff: true,
      persistentSession: "tmux",
    });
    const input = duplicateInput(original, ["db"]);
    expect(input).toEqual({
      label: "db copy",
      address: "db.example.net",
      port: 2222,
      username: "deploy",
      password: { action: "clear" },
      keyId: "k-1",
      groupId: "g-1",
      jumpHostId: "h-bastion",
      tags: ["prod", "eu"],
      color: "blue",
      agentAccess: false,
      forwardAgent: true,
      agentSocket: "/run/agent.sock",
      containersSudo: true,
      shellIntegration: false,
      journal: true,
      monitorOff: true,
      persistentSession: "tmux",
    });
    expect("id" in input).toBe(false);
  });

  it("keeps the line of a Telnet or serial host", () => {
    expect(duplicateInput(host("switch", { transport: { kind: "telnet" } }), []).transport).toEqual({ kind: "telnet" });
    expect("transport" in duplicateInput(host("web"), [])).toBe(false);
  });

  it("is saved as a new host, and the notice says when the password stayed behind", async () => {
    useStore.setState({ vault: { ...useStore.getState().vault, hosts: [host("db", { hasPassword: true }), host("db copy")] } });
    const copy = await duplicateHost(useStore.getState().vault.hosts[0]);
    expect(saved).toHaveLength(1);
    expect(saved[0].id).toBeUndefined();
    expect(saved[0].label).toBe("db copy 2");
    expect(copy?.label).toBe("db copy 2");
    expect(useStore.getState().notice?.text).toBe("“db copy 2” added. The password was not copied.");

    await duplicateHost(host("web"));
    expect(useStore.getState().notice?.text).toBe("“web copy” added.");
  });

  it("says why when the vault refuses, and resolves to nothing", async () => {
    vi.mocked(api.hostSave).mockRejectedValueOnce({ code: "vaultLocked", message: "the vault is locked", params: {} });
    expect(await duplicateHost(host("web"))).toBeUndefined();
    expect(useStore.getState().notice?.tone).toBe("error");
  });
});

describe("several hosts at once", () => {
  const three = [host("a", { groupId: "g-1", tags: ["prod"] }), host("b", { tags: ["prod", "eu"] }), host("c", { groupId: "g-2" })];

  it("moves only the hosts that are not in the group already, keeping each one's password and settings", async () => {
    expect(await moveHosts(three, { id: "g-1", name: "Production" })).toBe(2);
    expect(saved.map((input) => [input.id, input.groupId, input.password])).toEqual([
      ["h-b", "g-1", { action: "keep" }],
      ["h-c", "g-1", { action: "keep" }],
    ]);
    // What the vault keeps when it is left out is left out.
    expect("forwardAgent" in saved[0]).toBe(false);
    expect(useStore.getState().notice?.text).toBe("2 hosts moved to “Production”.");
    expect(useStore.getState().refreshVault).toHaveBeenCalledTimes(1);
  });

  it("takes hosts out of their groups, and does nothing for hosts that are where they are asked to go", async () => {
    expect(await moveHosts(three, null)).toBe(2);
    expect(saved.map((input) => [input.id, input.groupId])).toEqual([["h-a", null], ["h-c", null]]);
    expect(useStore.getState().notice?.text).toBe("2 hosts taken out of their groups.");

    saved = [];
    useStore.setState({ notice: null });
    expect(await moveHosts([three[0]], { id: "g-1", name: "Production" })).toBe(0);
    expect(saved).toEqual([]);
    expect(useStore.getState().notice).toBeNull();
  });

  it("stops at the host the vault refuses, says how far it got, and reloads what did change", async () => {
    vi.mocked(api.hostSave)
      .mockImplementationOnce(async (input) => host(input.label))
      .mockRejectedValueOnce({ code: "vaultLocked", message: "the vault is locked", params: {} });
    expect(await moveHosts(three, { id: "g-9", name: "New" })).toBe(1);
    const notice = useStore.getState().notice;
    expect(notice?.tone).toBe("error");
    expect(notice?.text).toMatch(/^Changed 1 of 3 hosts\. /);
    expect(useStore.getState().refreshVault).toHaveBeenCalledTimes(1);
  });

  it("adds and removes tags, in the order they were, saving only the hosts that change", async () => {
    expect(changedTags(["prod", "eu"], ["web", "prod"], ["eu", "none"])).toEqual(["prod", "web"]);
    expect(await tagHosts(three, ["prod"], ["eu"])).toBe(2);
    expect(saved.map((input) => [input.id, input.tags])).toEqual([
      ["h-b", ["prod"]],
      ["h-c", ["prod"]],
    ]);
    expect(useStore.getState().notice?.text).toBe("Tags changed on 2 hosts.");
  });

  it("reads tags typed in one field: commas of any script, no empty ones, no repeats", () => {
    expect(parseTags(" prod, eu ,,prod，亚洲、web; db ")).toEqual(["prod", "eu", "亚洲", "web", "db"]);
    expect(parseTags("  ")).toEqual([]);
    expect(parseTags("two words")).toEqual(["two words"]);
  });

  it("deletes each, and says how many", async () => {
    const remove = vi.spyOn(api, "hostDelete").mockResolvedValue();
    expect(await deleteHosts(three)).toBe(3);
    expect(remove.mock.calls.map(([id]) => id)).toEqual(["h-a", "h-b", "h-c"]);
    expect(useStore.getState().notice?.text).toBe("3 hosts deleted.");
  });

  it("offers the same actions to the menu and the inspector, and no Connect to All past the limit", () => {
    const does = { connect: vi.fn(), move: vi.fn(), tags: vi.fn(), remove: vi.fn() };
    const actions = hostsActions(three, does);
    expect(hostsMenu(actions).map((entry) => (typeof entry === "object" && entry && "label" in entry ? entry.label : "—"))).toEqual([
      "Connect to All",
      "—",
      "Move to Group…",
      "Tags…",
      "—",
      "Delete…",
    ]);
    actions.move.run();
    expect(does.move).toHaveBeenCalledWith(three);

    const crowd = Array.from({ length: CONNECT_ALL_LIMIT + 1 }, (_, index) => host(`n${index}`));
    const tooMany = hostsActions(crowd, does).connect;
    expect(tooMany).toMatchObject({ disabled: true, label: `Connect to All (up to ${CONNECT_ALL_LIMIT})` });
    expect(hostsActions(crowd.slice(1), does).connect.disabled).toBeFalsy();
  });
});
