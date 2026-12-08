// A phone has no status bar: how the last action went is said in a strip
// over the bar of sections, with the same action and the same rules as the
// desktop's line (an error stays, anything else goes by itself), and on the
// page in front when one covers the sections.

import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../../App";
import { type AppInfo, DEFAULT_SETTINGS, type Vault, type VaultLock } from "../../lib/api";
import { goBack } from "../../lib/back";
import { applyLanguageSetting } from "../../lib/i18n";
import { useLock } from "../../lib/lock";
import { HOME, NOTICE_STAYS_MS, mutate, newPane, notifyError, singlePaneTab, useStore } from "../../lib/store";
import { PHONE, resetWindowWidth, setWindowWidth } from "../../test/viewport";

vi.mock("@tauri-apps/api/app", () => ({ onBackButtonPress: () => Promise.resolve({ unregister: () => undefined }) }));
vi.mock("../FilesView", () => ({ FilesView: ({ tab }: { tab: { id: string } }) => <p>files {tab.id}</p> }));
vi.mock("./PhoneHosts", () => ({ PhoneHosts: () => <p>the hosts</p> }));
vi.mock("./PhoneEnvironments", () => ({ PhoneEnvironments: () => <p>the environments</p> }));
vi.mock("./PhoneSnippets", () => ({ PhoneSnippets: () => <p>the snippets</p> }));
vi.mock("../../components/terminal/SessionPane", () => ({ SessionPane: () => <p>the screen</p> }));
vi.mock("../SettingsWindow", () => ({
  GeneralPane: () => <p>general settings</p>,
  TerminalPane: () => <p>terminal settings</p>,
  ConnectionsPane: () => <p>connection settings</p>,
  VaultPane: () => <p>vault settings</p>,
}));

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "ios", mobile: true, localTerminal: false, environments: true, sshAgent: false, sshConfigImport: false, cli: false, backgroundSessions: false },
  home: "/",
  vaultError: null,
  systemLanguages: ["en-GB"],
};
const UNLOCKED = { locked: false, since: 0, how: "opened", unlockWith: "system", touchId: true } as VaultLock;
const EMPTY: Vault = { groups: [], hosts: [], keys: [], snippets: [], forwards: [], knownHosts: [] };
const refused = { code: "io.connectionRefused", args: { detail: "Connection refused (os error 111)" }, message: "Connection refused (os error 111)" };
const LONG = `The export could not be saved: ${"the folder /storage/emulated/0/Download/Elti is not writable; ".repeat(5)}`.trim();

const initial = useStore.getState();

beforeEach(() => {
  setWindowWidth(PHONE);
  applyLanguageSetting("en");
  const answers: Record<string, unknown> = {
    app_info: INFO,
    settings_get: DEFAULT_SETTINGS,
    vault_lock_status: UNLOCKED,
    vault_snapshot: EMPTY,
    forward_statuses: {},
    environments_list: { profiles: [], defaultProfile: null, checkedAt: 0, loginMissing: null },
  };
  mockWindows("main");
  mockIPC((cmd) => answers[cmd] ?? null, { shouldMockEvents: true });
  useStore.setState({ ...initial, info: null, vault: EMPTY, tabs: [], activeTab: HOME, section: "hosts", notice: null, noticesWaiting: [] });
});

afterEach(() => {
  resetWindowWidth();
  cleanup();
  vi.useRealTimers();
  clearMocks();
  useLock.setState({ lock: null });
  applyLanguageSetting("system");
  Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
});

async function phone() {
  const view = render(<App />);
  await screen.findByText("the hosts");
  return view;
}

const bar = () => screen.getByRole("tablist", { name: "Sections" });
/** Whether `first` comes before `second` on the page. */
const before = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("the phone's strip", () => {
  it("says an error over the bar of sections, which stays whole under it", async () => {
    await phone();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    act(() => notifyError(refused));
    const strip = screen.getByRole("alert");
    expect(strip).toHaveTextContent("The connection was refused: nothing is listening on that port.");
    expect(strip).toHaveClass("phone-notice");
    // In the page's flow, between the section and its bar: it covers neither.
    expect(strip.closest("main")).toBeNull();
    expect(before(strip, bar())).toBe(true);
    expect(before(screen.getByText("the hosts"), strip)).toBe(true);
    expect(within(bar()).getAllByRole("tab")).toHaveLength(5);
  });

  it("offers to try again what a change of the vault failed at, and tries it", async () => {
    await phone();
    let refuse = true;
    const change = vi.fn(async () => {
      if (refuse) throw refused;
      return "done";
    });
    await act(async () => void (await mutate(change)));
    expect(screen.getByRole("alert")).toHaveTextContent("The connection was refused");
    refuse = false;
    await act(async () => fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try Again" })));
    expect(change).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps an error until it is closed, and lets anything else go by itself", async () => {
    await phone();
    vi.useFakeTimers();
    act(() => notifyError(refused));
    act(() => void vi.advanceTimersByTime(10 * 60_000));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    act(() => useStore.getState().notify("3 commands exported."));
    expect(screen.getByRole("status")).toHaveTextContent("3 commands exported.");
    act(() => void vi.advanceTimersByTime(NOTICE_STAYS_MS));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("opens long words in full, and copies them", async () => {
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 200 });
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await phone();
    act(() => useStore.getState().notify(LONG, "error"));
    expect(screen.getByText(LONG)).toHaveClass("line-clamp-2");
    fireEvent.click(screen.getByRole("button", { name: "Show the whole message" }));
    expect(screen.getByText(LONG)).not.toHaveClass("line-clamp-2");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
    expect(writeText).toHaveBeenCalledWith(LONG);
  });

  it("counts the errors not closed under the one on show", async () => {
    await phone();
    act(() => useStore.getState().notify("The host could not be deleted.", "error"));
    act(() => notifyError(refused));
    expect(screen.getByRole("alert")).toHaveTextContent("+1 more");
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Dismiss" }));
    expect(screen.getByRole("alert")).toHaveTextContent("The host could not be deleted.");
  });

  it("is over the row of keys in a session, once", async () => {
    await phone();
    const pane = newPane("t-zsh", null, null);
    act(() => useStore.setState({ tabs: [singlePaneTab(pane)], activeTab: pane.id }));
    act(() => notifyError(refused));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    const strip = screen.getByRole("alert");
    expect(before(screen.getByText("the screen"), strip)).toBe(true);
    expect(before(strip, screen.getByRole("toolbar", { name: /keys/i }))).toBe(true);
    // Back at the sections, it is over their bar again.
    act(() => useStore.getState().activate(HOME));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(before(screen.getByRole("alert"), bar())).toBe(true);
  });

  it("is on a sheet that covers the page, and back under it when the sheet closes", async () => {
    await phone();
    const first = newPane("t-zsh", null, null);
    const second = newPane("t-fish", null, null);
    act(() => useStore.setState({ tabs: [singlePaneTab(first), singlePaneTab(second)], activeTab: HOME }));
    // The list of open sessions is a sheet: on a phone, a page of its own over everything.
    fireEvent.click(screen.getByRole("button", { name: "2 sessions" }));
    const sheet = await screen.findByRole("dialog", { name: "Open Sessions" });
    act(() => notifyError(refused));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(within(sheet).getByRole("alert")).toHaveTextContent("The connection was refused");
    // Its buttons are plain buttons: none of them submits the sheet's form.
    for (const button of within(within(sheet).getByRole("alert")).getAllByRole("button")) expect(button).toHaveAttribute("type", "button");

    fireEvent.click(within(sheet).getByRole("button", { name: "All Messages" }));
    const history = screen.getByRole("dialog", { name: "Message History" });
    expect(within(history).getByRole("listitem")).toHaveTextContent("The connection was refused");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Message History" })).not.toBeInTheDocument();
    expect(sheet).toBeInTheDocument();
  });

  it("opens from Settings after the banner has been dismissed and returns there on Back", async () => {
    await phone();
    act(() => notifyError(refused));
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Dismiss" }));
    fireEvent.click(within(bar()).getByRole("tab", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Message History (1 unread error)" }));
    expect(screen.getByRole("dialog", { name: "Message History" })).toHaveTextContent("The connection was refused");
    act(() => { expect(goBack()).toBe(true); });
    expect(screen.queryByRole("dialog", { name: "Message History" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Settings" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Message History" })).toBeInTheDocument();
  });

  it("is not shown over the lock screen, and is still there after it", async () => {
    await phone();
    act(() => notifyError(refused));
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "All Messages" }));
    act(() => useLock.setState({ lock: { ...UNLOCKED, locked: true } }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Message History" })).not.toBeInTheDocument();
    act(() => useLock.setState({ lock: UNLOCKED }));
    expect(screen.getByRole("alert")).toHaveTextContent("The connection was refused");
  });
});
