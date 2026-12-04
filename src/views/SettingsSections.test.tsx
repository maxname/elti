// The rows of Settings › General, Terminal and Connections added after the
// first version (R3-5): each is there as in the mockups, and each change is
// kept at once.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AppInfo, DEFAULT_SETTINGS, type Settings, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { ConnectionsPane, GeneralPane, TerminalPane } from "./SettingsWindow";

function infoFor(os: AppInfo["capabilities"]["os"], localTerminal = true): AppInfo {
  return {
    version: "0.0.0",
    capabilities: { os, localTerminal, sshAgent: true, sshConfigImport: true },
    home: "/Users/test",
    vaultError: null,
    systemLanguages: ["en-GB"],
  };
}

const settle = () => act(async () => {});
const saved = () => vi.mocked(api.settingsSave).mock.calls.at(-1)?.[0] as Settings;
/** The labels down the left of the form, in order. */
const labels = (container: HTMLElement) =>
  [...container.querySelectorAll("span.text-right, label.text-right")].map((node) => node.textContent).filter(Boolean);

beforeEach(() => {
  useStore.setState({ info: infoFor("macos"), settings: DEFAULT_SETTINGS });
  vi.spyOn(api, "settingsSave").mockImplementation(async (settings) => settings);
  vi.spyOn(api, "settings").mockImplementation(async () => useStore.getState().settings);
  vi.spyOn(api, "localShells").mockResolvedValue({ login: "/bin/zsh", others: ["/bin/bash", "/opt/homebrew/bin/fish"] });
});

afterEach(() => applyLanguageSetting("system"));

describe("Settings › General", () => {
  it("has the rows of the mockup, in its order", async () => {
    const { container } = render(<GeneralPane />);
    await settle();
    expect(labels(container)).toEqual(["Appearance", "Language", "When Elti starts", "New local terminal", "Menu bar", "Closing"]);
    expect(screen.getByRole("combobox", { name: "When Elti starts" })).toHaveValue("tabs");
    expect(screen.getByRole("checkbox", { name: "Open Elti when I log in" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Ask before closing a tab with a running session" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Ask before quitting while sessions are open" })).toBeChecked();
  });

  it("keeps each change at once", async () => {
    render(<GeneralPane />);
    await settle();
    fireEvent.change(screen.getByRole("combobox", { name: "When Elti starts" }), { target: { value: "hosts" } });
    await settle();
    expect(saved().general.reopenTabs).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: "Open Elti when I log in" }));
    await settle();
    expect(saved().general.openAtLogin).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Ask before closing a tab with a running session" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Ask before quitting while sessions are open" }));
    await settle();
    expect(saved().general).toMatchObject({ askBeforeClosingTab: false, askBeforeQuitting: false, reopenTabs: false, openAtLogin: true });
  });

  it("offers the login shell first, then the others, and keeps a path", async () => {
    render(<GeneralPane />);
    await settle();
    const shell = screen.getByRole("combobox", { name: "New local terminal" });
    expect([...shell.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "Login shell, /bin/zsh",
      "/bin/bash",
      "/opt/homebrew/bin/fish",
    ]);
    expect(shell).toHaveValue("");
    fireEvent.change(shell, { target: { value: "/bin/bash" } });
    await settle();
    expect(saved().general.localShell).toBe("/bin/bash");
    fireEvent.change(shell, { target: { value: "" } });
    await settle();
    expect(saved().general.localShell).toBe("");
  });

  it("keeps a shell that is gone in the list, marked, until another is chosen", async () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, localShell: "/usr/local/bin/nu" } } });
    render(<GeneralPane />);
    await settle();
    const shell = screen.getByRole("combobox", { name: "New local terminal" });
    expect(shell).toHaveValue("/usr/local/bin/nu");
    expect(screen.getByRole("option", { name: "/usr/local/bin/nu — not found" })).toBeInTheDocument();
  });

  it("chooses the login shell when it is the one named in the settings, and still works when the shells cannot be listed", async () => {
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, localShell: "/bin/zsh" } } });
    vi.mocked(api.localShells).mockRejectedValue(new Error("no"));
    render(<GeneralPane />);
    await settle();
    const shell = screen.getByRole("combobox", { name: "New local terminal" });
    expect([...shell.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["Login shell", "/bin/zsh — not found"]);
  });

  it("leaves out what the platform has not got", async () => {
    useStore.setState({ info: infoFor("ios", false) });
    const { container } = render(<GeneralPane />);
    await settle();
    expect(labels(container)).toEqual(["Appearance", "Language", "When Elti starts", "Closing"]);
    expect(screen.queryByRole("checkbox", { name: "Open Elti when I log in" })).toBeNull();
  });

  it("speaks Russian", async () => {
    applyLanguageSetting("ru");
    useStore.setState({ info: infoFor("windows") });
    render(<GeneralPane />);
    await settle();
    expect(screen.getByRole("checkbox", { name: "Открывать Elti при входе в систему" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "По умолчанию, /bin/zsh" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Открыть вкладки прошлого раза" })).toBeInTheDocument();
  });
});

describe("Settings › Terminal", () => {
  it("has Ligatures beside the size, and the Bell last", async () => {
    const { container } = render(<TerminalPane />);
    expect(labels(container).at(-1)).toBe("Bell");
    const bell = screen.getByRole("combobox", { name: "Bell" });
    expect(bell).toHaveValue("flash");
    expect([...bell.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["Flash the tab", "Do nothing"]);
    fireEvent.change(bell, { target: { value: "off" } });
    await settle();
    expect(saved().terminal.bell).toBe("off");

    const ligatures = screen.getByRole("checkbox", { name: "Ligatures" });
    expect(ligatures).not.toBeChecked();
    fireEvent.click(ligatures);
    await settle();
    expect(saved().terminal.ligatures).toBe(true);
    // The sample joins them too.
    expect(screen.getByRole("img", { name: /sample of terminal text/ }).style.fontVariantLigatures).toBe("normal");
  });
});

describe("Settings › Connections", () => {
  it("has agent forwarding, the new host key and the changed one, as in the mockup", async () => {
    const { container } = render(<ConnectionsPane />);
    expect(labels(container).slice(-4)).toEqual(["SSH agent", "Agent forwarding", "A host seen for the first time", "A host whose key changed"]);
    expect(screen.getByRole("combobox", { name: "Agent forwarding" })).toHaveValue("perHost");
    expect(screen.getByRole("combobox", { name: "A host seen for the first time" })).toHaveValue("ask");
    expect(screen.getByText("Always stops the connection. This cannot be turned off.")).toBeInTheDocument();
  });

  it("keeps each change, and says what trusting or refusing new keys means", async () => {
    render(<ConnectionsPane />);
    fireEvent.change(screen.getByRole("combobox", { name: "Agent forwarding" }), { target: { value: "never" } });
    await settle();
    expect(saved().connections.agentForwarding).toBe("never");

    const newKey = screen.getByRole("combobox", { name: "A host seen for the first time" });
    fireEvent.change(newKey, { target: { value: "trust" } });
    await settle();
    expect(saved().connections.newHostKey).toBe("trust");
    expect(screen.getByText(/Nobody checks the key then/)).toBeInTheDocument();
    fireEvent.change(newKey, { target: { value: "refuse" } });
    await settle();
    expect(saved().connections.newHostKey).toBe("refuse");
    expect(screen.getByText(/Only hosts whose key is in Known Hosts connect/)).toBeInTheDocument();
  });
});
