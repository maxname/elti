// Environments: the table of profiles by source, the inspector of the one
// selected, the sheet of a profile, and what each button asks of the core.

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { open as chooseFile } from "@tauri-apps/plugin-dialog";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Sidebar, WindowChrome } from "../components/chrome";
import { type AppInfo, type EnvironmentList, type ProfileInput, api } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { type TerminalTab, useStore } from "../lib/store";
import { macList, profile } from "../test/environments";
import { clickHeader, pressHeader, sortState } from "../test/sorting";
import { EnvironmentsView, checkedText } from "./EnvironmentsView";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

function infoFor(os: AppInfo["capabilities"]["os"]): AppInfo {
  return {
    version: "0.0.0",
    capabilities: { os, localTerminal: os !== "ios", sshAgent: true, sshConfigImport: true, environments: os !== "ios" },
    home: os === "windows" ? "C:\\Users\\dev" : "/Users/test",
    vaultError: null,
    systemLanguages: ["en-GB"],
  };
}

const initial = useStore.getState();
const settle = () => act(async () => {});
let list: EnvironmentList;

function show(os: AppInfo["capabilities"]["os"] = "macos") {
  return render(
    <WindowChrome mac={os === "macos"}>
      <EnvironmentsView />
    </WindowChrome>,
  );
}

/** The text of each row of the table under the header: group rows and profile rows. */
function rows(): string[] {
  const table = screen.getByRole("table", { name: "Environments" });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent ?? "");
}

const row = (name: string) => screen.getAllByRole("row").find((r) => r.textContent?.startsWith(name) && r.getAttribute("aria-selected") !== null)!;
const inspector = () => screen.getByRole("complementary");

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  useStore.setState(initial, true);
  useStore.setState({ info: infoFor("macos"), inspectorOpen: true, sidebarOpen: true });
  list = macList();
  vi.spyOn(api, "environments").mockImplementation(async () => list);
  vi.spyOn(api, "profileSave").mockResolvedValue("p-new");
  vi.spyOn(api, "profileHide").mockResolvedValue(undefined);
  vi.spyOn(api, "profileDelete").mockResolvedValue(undefined);
  vi.spyOn(api, "profileSetDefault").mockResolvedValue(undefined);
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  vi.restoreAllMocks();
  applyLanguageSetting("system");
});

describe("Environments", () => {
  it("lists the profiles by where they come from, the default marked with ⌘T and selected", async () => {
    show();
    await settle();
    expect(api.environments).toHaveBeenCalledWith(false);
    const text = rows();
    expect(text[0]).toMatch(/^This Mac3from \$SHELL and \/etc\/shells/);
    expect(text[1]).toMatch(/^zsh⌘T\/bin\/zsh -l~/);
    expect(text[2]).toMatch(/^bash\/opt\/homebrew\/bin\/bash -l~/);
    expect(text[4]).toMatch(/^Custom1/);
    // One's own shows its folder with the home folder as ~.
    expect(text[5]).toMatch(/^api dev\/bin\/zsh -l -c 'make dev'~\/code\/api/);
    expect(row("zsh")).toHaveAttribute("aria-selected", "true");
    expect(within(inspector()).getByText("Shell")).toBeInTheDocument();
    expect(within(inspector()).getByText("5.9")).toBeInTheDocument();
    expect(screen.getByText("Looked for shells 1 min ago")).toBeInTheDocument();
  });

  it("opens a profile in a tab with Return, and in a split from the inspector", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("fish"));
    fireEvent.keyDown(screen.getByRole("table", { name: "Environments" }), { key: "Enter" });
    const tab = useStore.getState().tabs.at(-1) as TerminalTab;
    expect(tab.panes[0]).toMatchObject({ hostId: null, profileId: "p-fish", title: "fish" });
    expect(useStore.getState().activeTab).toBe(tab.id);

    // From the vault's tab a split has no terminal beside it: a tab it is.
    useStore.setState({ activeTab: "home" });
    fireEvent.click(within(inspector()).getByRole("button", { name: "Open in a Split on the Right" }));
    expect(useStore.getState().tabs).toHaveLength(2);
  });

  it("counts the tabs open with each profile", async () => {
    useStore.getState().openEnvironment("p-bash");
    useStore.getState().openEnvironment(null);
    for (const tab of useStore.getState().tabs as TerminalTab[]) useStore.getState().updateTerminal(tab.panes[0].id, { status: "open" });
    useStore.setState({ activeTab: "home" });
    show();
    await settle();
    expect(row("bash")).toHaveTextContent("1 tab open");
    expect(row("zsh")).toHaveTextContent("1 tab open");
    expect(screen.getByText("2 local tabs open")).toBeInTheDocument();
  });

  it("hides a found one with −, and shows the hidden ones on asking", async () => {
    list.profiles.push(profile({ id: "p-nu", name: "nu", hidden: true }));
    show();
    await settle();
    expect(rows().some((r) => r.startsWith("nu"))).toBe(false);
    expect(screen.getByText("1 hidden")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show Hidden" }));
    expect(row("nu")).toHaveClass("opacity-55");

    fireEvent.mouseDown(row("bash"));
    fireEvent.click(screen.getByRole("button", { name: "Hide or Delete Profile" }));
    await settle();
    expect(api.profileHide).toHaveBeenCalledWith("p-bash", "shell:/opt/homebrew/bin/bash", true);
    // Listed again after the change.
    expect(api.environments).toHaveBeenCalledTimes(2);
  });

  it("deletes one's own after asking", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("api dev"));
    fireEvent.click(screen.getByRole("button", { name: "Hide or Delete Profile" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Delete api dev?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await settle();
    expect(api.profileDelete).toHaveBeenCalledWith("p-api");
  });

  it("makes another the one new tabs open", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("fish"));
    expect(within(inspector()).getByText("⌘T opens zsh.")).toBeInTheDocument();
    fireEvent.click(within(inspector()).getByRole("button", { name: "Use for ⌘T" }));
    await settle();
    expect(api.profileSetDefault).toHaveBeenCalledWith("p-fish");
  });

  it("looks again on Refresh", async () => {
    show();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Look for Shells Again" }));
    await settle();
    expect(api.environments).toHaveBeenLastCalledWith(true);
  });

  it("says when $SHELL names a shell that is not there", async () => {
    list.loginMissing = "/usr/local/bin/zsh";
    show();
    await settle();
    expect(screen.getByText("$SHELL names /usr/local/bin/zsh, which is not there")).toBeInTheDocument();
  });

  it("keeps a changed profile whose shell is gone, marked, with Forget", async () => {
    list.profiles.push(profile({ id: "p-elvish", name: "elvish", missing: true, foundName: "elvish 0.20" }));
    show();
    await settle();
    expect(row("elvish")).toHaveTextContent("not found");
    fireEvent.mouseDown(row("elvish"));
    expect(within(inspector()).getAllByRole("button", { name: /^Open/ })[0]).toBeDisabled();
    fireEvent.click(within(inspector()).getByRole("button", { name: "Forget" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Forget" }));
    await settle();
    expect(api.profileDelete).toHaveBeenCalledWith("p-elvish");
  });

  it("offers New Profile when there is nothing at all", async () => {
    list = { profiles: [], defaultProfile: null, checkedAt: Date.now(), loginMissing: null, engines: [], lookingForContainers: false, containersCheckedAt: null, hosts: [], sweep: null };
    show();
    await settle();
    expect(screen.getByText("No shells here")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "New Profile" }).length).toBeGreaterThan(0);
  });

  it("shows only the source chosen in the sidebar", async () => {
    render(
      <WindowChrome mac>
        <Sidebar />
        <EnvironmentsView />
      </WindowChrome>,
    );
    act(() => useStore.getState().setSection("environments"));
    await settle();
    const sidebar = screen.getByRole("navigation", { name: "Vault" });
    expect(within(sidebar).getByRole("button", { name: /Environments/ })).toHaveAttribute("aria-current", "page");
    expect(within(sidebar).getByText("Sources")).toBeInTheDocument();
    expect(within(sidebar).queryByText("Groups")).toBeNull();
    fireEvent.click(within(sidebar).getByRole("button", { name: /^Custom/ }));
    expect(rows().map((r) => r.split("/")[0])).toEqual(["Custom1", "api dev"]);
  });

  it("lists what Windows has, with its keys", async () => {
    useStore.setState({ info: infoFor("windows") });
    list = {
      profiles: [
        profile({ id: "w-pwsh", name: "PowerShell 7.4", program: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", args: "-NoLogo", firstChoice: true, foundBy: "registry", version: "7.4.6" }),
        profile({ id: "w-ubuntu", name: "Ubuntu-24.04", group: "wsl", program: "C:\\Windows\\System32\\wsl.exe", args: "-d Ubuntu-24.04 --cd ~", foundBy: "wsl.exe --list", wsl: { version: 2, default: true } }),
        profile({
          id: "w-docker",
          name: "docker-desktop",
          group: "wsl",
          program: "C:\\Windows\\System32\\wsl.exe",
          args: "-d docker-desktop --cd ~",
          foundBy: "wsl.exe --list",
          hidden: true,
          hiddenWhy: "dockerDesktop",
          wsl: { version: 2, default: false },
        }),
        profile({ id: "w-devps", name: "Developer PowerShell", group: "visualStudio", groupLabel: "Visual Studio 2022", foundBy: "vswhere" }),
      ],
      defaultProfile: "w-pwsh",
      checkedAt: Date.now(),
      loginMissing: null,
      engines: [],
      lookingForContainers: false,
      containersCheckedAt: null,
      hosts: [],
      sweep: null,
    };
    show("windows");
    await settle();
    const text = rows();
    expect(text[0]).toMatch(/^Windows1from registry/);
    expect(text[1]).toMatch(/^PowerShell 7\.4Ctrl\+Shift\+T/);
    expect(text[2]).toMatch(/^WSL1/);
    expect(text[3]).toMatch(/^Ubuntu-24\.04default/);
    expect(text[4]).toMatch(/^Visual Studio 20221/);
    fireEvent.click(screen.getByRole("button", { name: "Show Hidden" }));
    fireEvent.mouseDown(row("docker-desktop"));
    expect(within(inspector()).getByText(/docker-desktop is hidden: it belongs to Docker Desktop/)).toBeInTheDocument();
  });

  it("speaks Russian", async () => {
    applyLanguageSetting("ru");
    show();
    await settle();
    expect(screen.getByRole("table", { name: "Окружения" })).toBeInTheDocument();
    expect(screen.getAllByText("Этот Mac").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Новый профиль" })).toBeInTheDocument();
  });
});

describe("the sheet of a profile", () => {
  it("saves a new one with its command, arguments, folder and variables", async () => {
    vi.mocked(chooseFile).mockResolvedValueOnce("/Users/test/code/web");
    show();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "New Profile" }));
    const sheet = screen.getByRole("dialog", { name: "New Profile" });
    const save = within(sheet).getByRole("button", { name: /Save/ });
    expect(save).toBeDisabled();
    fireEvent.change(within(sheet).getByLabelText("Name"), { target: { value: "web" } });
    fireEvent.change(within(sheet).getByLabelText("Command"), { target: { value: "/bin/zsh" } });
    fireEvent.change(within(sheet).getByLabelText("Arguments"), { target: { value: "-l -c 'npm run dev'" } });
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Choose…" })[1]);
    await settle();
    expect(within(sheet).getByLabelText("Starts in")).toHaveValue("~/code/web");
    fireEvent.click(within(sheet).getByRole("button", { name: "Add Variable" }));
    fireEvent.change(within(sheet).getAllByLabelText("Name")[1], { target: { value: "GREETING" } });
    fireEvent.change(within(sheet).getByLabelText("Value"), { target: { value: "a=b, привет" } });
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Open with ⌘T and the + in the tab bar" }));
    fireEvent.click(save);
    await settle();
    expect(api.profileSave).toHaveBeenCalledWith({
      name: "web",
      source: { kind: "command", program: "/bin/zsh", args: "-l -c 'npm run dev'", cwd: "~/code/web", env: [{ name: "GREETING", value: "a=b, привет" }] },
      hidden: null,
      inMenu: true,
      makeDefault: true,
    } satisfies ProfileInput);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows what the core refuses, and stays open", async () => {
    vi.mocked(api.profileSave).mockRejectedValueOnce({ code: "argsUnclosedQuote", args: { quote: "'" }, message: "unclosed" });
    show();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "New Profile" }));
    const sheet = screen.getByRole("dialog", { name: "New Profile" });
    fireEvent.change(within(sheet).getByLabelText("Name"), { target: { value: "x" } });
    fireEvent.change(within(sheet).getByLabelText("Command"), { target: { value: "sh" } });
    fireEvent.change(within(sheet).getByLabelText("Arguments"), { target: { value: "-c 'echo" } });
    fireEvent.click(within(sheet).getByRole("button", { name: /Save/ }));
    await settle();
    expect(screen.getByRole("dialog", { name: "New Profile" })).toHaveTextContent("The arguments open a quote (') and do not close it.");
  });

  it("changes only the name and where a found one shows", async () => {
    show();
    await settle();
    fireEvent.mouseDown(row("bash"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Edit…" }));
    const sheet = screen.getByRole("dialog", { name: "Edit bash" });
    expect(within(sheet).queryByLabelText("Arguments")).toBeNull();
    expect(sheet).toHaveTextContent("/opt/homebrew/bin/bash -l");
    fireEvent.change(within(sheet).getByLabelText("Name"), { target: { value: "bash (Homebrew)" } });
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Show in the + menu and the palette" }));
    fireEvent.click(within(sheet).getByRole("button", { name: /Save/ }));
    await settle();
    expect(api.profileSave).toHaveBeenCalledWith({
      id: "p-bash",
      name: "bash (Homebrew)",
      source: { kind: "found", key: "shell:/opt/homebrew/bin/bash" },
      hidden: false,
      inMenu: false,
      makeDefault: false,
    });
  });
});

describe("checkedText", () => {
  it("says when the shells were looked for", () => {
    const now = new Date(2026, 11, 4, 12, 0).getTime();
    expect(checkedText(now - 10_000, now)).toBe("Looked for shells just now");
    expect(checkedText(now - 5 * 60_000, now)).toBe("Looked for shells 5 min ago");
    expect(checkedText(new Date(2026, 11, 4, 9, 12).getTime(), now)).toBe("Looked for shells today, 09:12");
  });
});

describe("the Environments table sorted by a header", () => {
  const table = () => screen.getByRole("table", { name: "Environments" });
  /** The rows by name: a profile by its name, a group as "[name]". */
  const listed = () =>
    within(table())
      .getAllByRole("row")
      .slice(1)
      .map((row) => (row.querySelector('[role="cell"]') ? row.querySelector('[role="cell"] .truncate')!.textContent : `[${row.querySelector("button .truncate")?.textContent}]`));

  it("sorts inside each group, the groups staying where they are, and goes back on the third click", async () => {
    show();
    await settle();
    expect(listed()).toEqual(["[This Mac]", "zsh", "bash", "fish", "[Custom]", "api dev"]);
    expect(sortState(table())).toEqual({});
    clickHeader("Name", table());
    expect(listed()).toEqual(["[This Mac]", "bash", "fish", "zsh", "[Custom]", "api dev"]);
    expect(sortState(table())).toEqual({ Name: "ascending" });
    pressHeader("Name", "Enter", table());
    expect(listed()).toEqual(["[This Mac]", "zsh", "fish", "bash", "[Custom]", "api dev"]);
    pressHeader("Name", " ", table());
    expect(listed()).toEqual(["[This Mac]", "zsh", "bash", "fish", "[Custom]", "api dev"]);
    expect(sortState(table())).toEqual({});
  });

  it("sorts Last opened by the time, those never opened last", async () => {
    list.profiles[1] = { ...list.profiles[1], lastOpenedAt: Date.now() - 86_400_000 };
    list.profiles[2] = { ...list.profiles[2], lastOpenedAt: Date.now() - 60_000 };
    show();
    await settle();
    clickHeader("Last opened", table());
    expect(listed()).toEqual(["[This Mac]", "bash", "fish", "zsh", "[Custom]", "api dev"]);
    clickHeader("Last opened", table());
    expect(listed()).toEqual(["[This Mac]", "fish", "bash", "zsh", "[Custom]", "api dev"]);
  });
});

describe("the context menu of a profile", () => {
  const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);

  it("lists what the inspector offers for a found shell, and does the same", async () => {
    show();
    await settle();
    fireEvent.contextMenu(row("fish"), { clientX: 200, clientY: 150 });
    expect(row("fish")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("menu", { name: "fish" })).toBeInTheDocument();
    expect(items()).toEqual(["Open↵", "Open in a Split on the Right", "Edit…", "Use for ⌘T", "Hide"]);

    fireEvent.click(screen.getByRole("menuitem", { name: "Use for ⌘T" }));
    expect(api.profileSetDefault).toHaveBeenCalledWith("p-fish");

    fireEvent.contextMenu(row("fish"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));
    expect((useStore.getState().tabs.at(-1) as TerminalTab).panes[0]).toMatchObject({ profileId: "p-fish" });

    act(() => useStore.setState({ activeTab: "home" }));
    fireEvent.contextMenu(row("fish"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide" }));
    expect(api.profileHide).toHaveBeenCalledWith("p-fish", "shell:/opt/homebrew/bin/fish", true);
  });

  it("offers Delete… for one's own profile and no Use for ⌘T for the default", async () => {
    show();
    await settle();
    fireEvent.contextMenu(row("api dev"));
    expect(items()).toEqual(["Open↵", "Open in a Split on the Right", "Edit…", "Use for ⌘T", "Delete…"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("api dev");
    expect(api.profileDelete).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Cancel/ }));

    fireEvent.contextMenu(row("zsh"));
    expect(items()).toEqual(["Open↵", "Open in a Split on the Right", "Edit…", "Hide"]);
  });

  it("greys Open for a shell that is no longer found, and opens from the keyboard", async () => {
    list.profiles[2] = profile({ id: "p-fish", name: "fish", missing: true });
    show();
    await settle();
    const table = screen.getByRole("table", { name: "Environments" });
    fireEvent.mouseDown(row("fish"));
    fireEvent.keyDown(table, { key: "ContextMenu" });
    expect(screen.getByRole("menuitem", { name: "Open" })).toHaveAttribute("aria-disabled", "true");
    // The first action that can be chosen has the keyboard.
    expect(screen.getByRole("menuitem", { name: "Edit…" })).toHaveFocus();
    expect(items().at(-1)).toBe("Forget");
  });
});
