// The window as a whole on a stand-in core: a vault that will not open, a
// start that fails on the way, and every section of an empty vault.

import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { App } from "./App";
import { type AppInfo, type CoreError, DEFAULT_SETTINGS, type Host, type Vault, type VaultLock } from "./lib/api";
import { applyLanguageSetting } from "./lib/i18n";
import { useLock } from "./lib/lock";
import { HOME, useStore } from "./lib/store";

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/test",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

const UNLOCKED: VaultLock = { locked: false, since: 0, how: "manual", unlockWith: "system", touchId: false } as VaultLock;

const EMPTY: Vault = { groups: [], hosts: [], keys: [], snippets: [], forwards: [], knownHosts: [] };

const WEB: Host = {
  id: "h-web",
  label: "web-01",
  address: "10.0.4.21",
  port: 22,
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
};

/** What the stand-in core answers, by command; a function is called with the arguments. */
let answers: Record<string, unknown>;
/** The commands the window sent, in order. */
let sent: string[];

function serve() {
  sent = [];
  mockWindows("main");
  mockIPC(
    (cmd, args) => {
      sent.push(cmd);
      const answer = answers[cmd];
      if (typeof answer === "function") return (answer as (a: unknown) => unknown)(args);
      return answer ?? null;
    },
    { shouldMockEvents: true },
  );
}

const initial = useStore.getState();

beforeEach(() => {
  applyLanguageSetting("en");
  // jsdom lays nothing out, so it has no scrolling.
  Element.prototype.scrollIntoView ??= () => {};
  window.matchMedia ??= ((query: string) =>
    ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList) as typeof window.matchMedia;
  answers = {
    app_info: INFO,
    settings_get: DEFAULT_SETTINGS,
    vault_lock_status: UNLOCKED,
    vault_snapshot: EMPTY,
    forward_statuses: {},
    ssh_config_preview: () => {
      throw { code: "sshConfigMissing", args: {}, message: "missing" };
    },
  };
  serve();
  useStore.setState({ ...initial, info: null, vault: EMPTY, tabs: [], activeTab: HOME, section: "hosts", notice: null });
});

afterEach(() => {
  // Unmounting stops listening for the core's events: the mock has to be there for it.
  cleanup();
  clearMocks();
  useLock.setState({ lock: null });
  applyLanguageSetting("system");
});

/** The vault's own failure, as the core reports it in `app_info`. */
const UNREADABLE: CoreError = {
  code: "vaultUnreadable",
  args: { path: "/Users/test/Library/Application Support/Elti/vault.elti", reason: "Permission denied (os error 13)" },
  message: "the vault cannot be read",
};

describe("a vault that would not open", () => {
  it("says why in the core's words, offers only Quit, and goes no further", async () => {
    answers.app_info = { ...INFO, vaultError: UNREADABLE };
    render(<App />);
    expect(await screen.findByRole("heading", { name: "The vault could not be opened" })).toBeInTheDocument();
    // The core's words, where they can be selected and copied.
    expect(screen.getByText(/cannot be decrypted/i)).toHaveClass("selectable");
    expect(screen.getByText(/Nothing was changed\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try Again" })).toBeNull();
    // Nothing is read from a vault that is not open.
    expect(sent).not.toContain("settings_get");
    expect(sent).not.toContain("vault_snapshot");
    expect(screen.queryByRole("tablist")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Quit Elti" }));
    await waitFor(() => expect(sent).toContain("app_quit"));
  });

  it("says it in Russian", async () => {
    applyLanguageSetting("ru");
    answers.app_info = { ...INFO, vaultError: UNREADABLE };
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Не удалось открыть хранилище" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Завершить Elti" })).toBeInTheDocument();
  });
});

describe("a start that fails on the way", () => {
  it("offers Try Again first when the core cannot be asked at all", async () => {
    answers.app_info = () => {
      throw { code: "io", args: { reason: "broken pipe" }, message: "broken pipe" };
    };
    render(<App />);
    await screen.findByRole("heading", { name: "The vault could not be opened" });
    const [again, quit] = screen.getAllByRole("button").filter((b) => /Try Again|Quit Elti/.test(b.textContent ?? ""));
    expect(again).toHaveTextContent("Try Again");
    expect(quit).toHaveTextContent("Quit Elti");
  });

  it("stops where it failed, without the tabs, when a later step is refused", async () => {
    answers.vault_lock_status = () => {
      throw { code: "keyStoreFailed", args: { reason: "the keychain is locked" }, message: "keychain" };
    };
    render(<App />);
    await screen.findByRole("heading", { name: "The vault could not be opened" });
    expect(screen.getByRole("button", { name: "Try Again" })).toBeInTheDocument();
    expect(sent).not.toContain("vault_snapshot");
  });
});

describe("an empty vault", () => {
  async function start() {
    render(<App />);
    await screen.findByRole("heading", { name: "No hosts yet" });
    await waitFor(() => expect(sent).toContain("forward_statuses"));
  }

  const go = (section: "hosts" | "forwards" | "snippets" | "keys" | "knownHosts") => act(() => useStore.getState().setSection(section));

  it("invites a first host, with the way to bring hosts over", async () => {
    await start();
    const state = screen.getByRole("heading", { name: "No hosts yet" }).parentElement!;
    expect(within(state).getByRole("button", { name: "New Host" })).toBeInTheDocument();
    expect(within(state).getByRole("button", { name: "Import ~/.ssh/config" })).toBeInTheDocument();
    expect(screen.getByText("Hosts, keys and passwords are kept in an encrypted vault on this Mac.")).toBeInTheDocument();
  });

  it("sends a first tunnel rule to Hosts, since a rule needs a host", async () => {
    await start();
    go("forwards");
    expect(screen.getByRole("heading", { name: "No forwarding rules yet" })).toBeInTheDocument();
    expect(screen.getByText("A rule tunnels a port through one of your hosts, so add a host first.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show Hosts" }));
    expect(useStore.getState().section).toBe("hosts");
  });

  it("offers a new rule once there is a host", async () => {
    answers.vault_snapshot = { ...EMPTY, hosts: [WEB] };
    render(<App />);
    await waitFor(() => expect(useStore.getState().vault.hosts).toHaveLength(1));
    go("forwards");
    const heading = await screen.findByRole("heading", { name: "No forwarding rules yet" });
    const state = heading.parentElement!;
    expect(within(state).queryByRole("button", { name: "Show Hosts" })).toBeNull();
    expect(state).toHaveTextContent(/A rule tunnels a port through one of your hosts: reach a database/);
  });

  it("offers to make or import a key", async () => {
    await start();
    go("keys");
    expect(screen.getByRole("heading", { name: "No keys yet" })).toBeInTheDocument();
    const state = screen.getByRole("heading", { name: "No keys yet" }).parentElement!;
    expect(within(state).getAllByRole("button").map((b) => b.textContent)).toEqual(
      expect.arrayContaining([expect.stringMatching(/New Key/), expect.stringMatching(/Import/)]),
    );
  });

  it("offers a first snippet", async () => {
    await start();
    go("snippets");
    expect(screen.getByRole("heading", { name: "No snippets yet" })).toBeInTheDocument();
    expect(screen.getByText(/Save the commands you keep retyping/)).toBeInTheDocument();
  });

  it("explains known hosts before there are any", async () => {
    await start();
    go("knownHosts");
    expect(screen.getByRole("heading", { name: "No known hosts yet" })).toBeInTheDocument();
    expect(screen.getByText(/The first time you connect to a server/)).toBeInTheDocument();
  });

  it("says it all in Russian", async () => {
    applyLanguageSetting("ru");
    answers.settings_get = { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, language: "ru" } };
    render(<App />);
    await screen.findByRole("heading", { name: "Хостов пока нет" });
    for (const [section, title] of [
      ["forwards", /правил/i],
      ["keys", /ключ/i],
      ["snippets", /сниппет/i],
      ["knownHosts", /известных хостов/i],
    ] as const) {
      go(section);
      expect(screen.getAllByRole("heading").some((h) => title.test(h.textContent ?? ""))).toBe(true);
    }
  });
});
