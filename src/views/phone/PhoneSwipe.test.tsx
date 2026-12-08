// A swipe to the left on a row of the phone's lists (src/lib/swipe.ts): the
// row's actions show at its right edge. Past the threshold it stays open; a
// touch the system takes away puts it back; a finger going down the list
// scrolls and swipes nothing; the left edge is the system's Back; and the
// actions are the row's own, the ones its long press lists.

import { act, cleanup, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AppInfo, type Host, type PortForward, type Snippet, type Vault } from "../../lib/api";
import { BACK_EDGE } from "../../lib/back";
import type { MenuAction } from "../../lib/contextMenu";
import { applyLanguageSetting } from "../../lib/i18n";
import { HOME, useStore } from "../../lib/store";
import { SWIPE_ACTION_WIDTH } from "../../lib/swipe";
import { PHONE as PHONE_WIDTH, resetWindowWidth, setWindowWidth } from "../../test/viewport";
import { ForwardsView } from "../ForwardsView";
import { PhoneHosts } from "./PhoneHosts";
import { PhoneSnippets } from "./PhoneSnippets";
import { PhoneBody, PhonePageContext, PhoneRow, swipeActions } from "./parts";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

const WIDTH = 2 * SWIPE_ACTION_WIDTH;

/** A touch event at a time of the test's choosing, so that how fast the finger went is what the test says. */
function touch(type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel", node: Element, at: { x: number; y?: number; ms?: number; id?: number }) {
  const event = createEvent[type](node, { bubbles: true, pointerId: at.id ?? 1, isPrimary: true, pointerType: "touch", button: 0, clientX: at.x, clientY: at.y ?? 300 });
  Object.defineProperty(event, "timeStamp", { value: at.ms ?? 0 });
  fireEvent(node, event);
}

/** A finger down at `from`, across to `to` in steps, slowly (a drag, not a flick), and up. */
function drag(node: Element, from: number, to: number, { up = true, y = 300 } = {}) {
  touch("pointerDown", node, { x: from, y, ms: 0 });
  const steps = 6;
  for (let step = 1; step <= steps; step++) touch("pointerMove", node, { x: from + ((to - from) * step) / steps, y, ms: step * 100 });
  if (up) touch("pointerUp", node, { x: to, y, ms: steps * 100 + 400 });
}

const stateOf = (row: Element) => row.getAttribute("data-swipe");
const offsetOf = (row: HTMLElement) => row.style.getPropertyValue("--swipe");

function Rows({ onTap = () => undefined, onLongPress, edit = vi.fn(), remove = vi.fn(), names = ["web-01"] }: { onTap?(): void; onLongPress?(): void; edit?(): void; remove?(): void; names?: string[] }) {
  const actions = (): Record<"edit" | "remove", MenuAction> => ({
    edit: { id: "edit", label: "Edit…", run: edit },
    remove: { id: "remove", label: "Delete…", danger: true, run: remove },
  });
  return (
    <PhoneBody label="Hosts">
      {names.map((name) => (
        <PhoneRow
          key={name}
          title={name}
          label={`Connect to ${name}`}
          onClick={onTap}
          onLongPress={onLongPress}
          swipe={{
            name,
            actions: swipeActions([
              { action: actions().edit, icon: null, label: "Edit" },
              { action: actions().remove, icon: null, label: "Delete" },
            ]),
          }}
        />
      ))}
    </PhoneBody>
  );
}

const rowOf = (name: string) => screen.getByRole("button", { name: `Connect to ${name}` }).closest<HTMLElement>(".phone-swipe")!;

const initial = useStore.getState();
const PHONE: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "android", mobile: true, localTerminal: true, environments: true, sshAgent: false, sshConfigImport: false, cli: false, backgroundSessions: true },
  home: "/data/user/0/sh.elti.app",
  vaultError: null,
  systemLanguages: ["en"],
};
const EMPTY: Vault = { groups: [], hosts: [], keys: [], snippets: [], forwards: [], knownHosts: [] };

beforeEach(() => {
  setWindowWidth(PHONE_WIDTH);
  applyLanguageSetting("en");
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  useStore.setState({ ...initial, info: PHONE, tabs: [], activeTab: HOME });
});

afterEach(() => {
  resetWindowWidth();
  cleanup();
  document.getElementById("overlay")?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  applyLanguageSetting("system");
});

describe("a swipe to the left on a row", () => {
  it("follows the finger, and stays open when let go past half of its actions", () => {
    render(<Rows />);
    const row = rowOf("web-01");
    expect(stateOf(row)).toBe("closed");
    drag(row, 300, 300 - 100, { up: false });
    expect(stateOf(row)).toBe("dragging");
    expect(offsetOf(row)).toBe("-100px");
    touch("pointerUp", row, { x: 200, ms: 1000 });
    expect(stateOf(row)).toBe("open");
    expect(offsetOf(row)).toBe(`-${WIDTH}px`);
  });

  it("goes back when let go short of the threshold", () => {
    render(<Rows />);
    const row = rowOf("web-01");
    drag(row, 300, 300 - (WIDTH / 2 - 10));
    expect(stateOf(row)).toBe("closed");
    expect(offsetOf(row)).toBe("0px");
  });

  it("opens on a quick flick that did not get far, and closes on one the other way", () => {
    render(<Rows />);
    const row = rowOf("web-01");
    // 30 px in 20 ms.
    touch("pointerDown", row, { x: 300, ms: 0 });
    touch("pointerMove", row, { x: 285, ms: 10 });
    touch("pointerMove", row, { x: 270, ms: 20 });
    touch("pointerUp", row, { x: 270, ms: 25 });
    expect(stateOf(row)).toBe("open");

    touch("pointerDown", row, { x: 200, ms: 1000 });
    touch("pointerMove", row, { x: 215, ms: 1010 });
    touch("pointerMove", row, { x: 230, ms: 1020 });
    touch("pointerUp", row, { x: 230, ms: 1025 });
    expect(stateOf(row)).toBe("closed");
  });

  it("is put back where it was when the system takes the touch away", () => {
    render(<Rows />);
    const row = rowOf("web-01");
    drag(row, 300, 150, { up: false });
    expect(stateOf(row)).toBe("dragging");
    touch("pointerCancel", row, { x: 150, ms: 900 });
    expect(stateOf(row)).toBe("closed");
    expect(offsetOf(row)).toBe("0px");

    // And an open one stays open.
    drag(row, 300, 100);
    expect(stateOf(row)).toBe("open");
    drag(row, 200, 290, { up: false });
    touch("pointerCancel", row, { x: 290, ms: 900 });
    expect(stateOf(row)).toBe("open");
  });

  it("is not what a finger going down the list does, even if it then strays across", () => {
    render(<Rows />);
    const row = rowOf("web-01");
    touch("pointerDown", row, { x: 300, y: 300, ms: 0 });
    touch("pointerMove", row, { x: 296, y: 330, ms: 50 });
    expect(stateOf(row)).toBe("closed");
    // The rest of this touch is the list's.
    touch("pointerMove", row, { x: 150, y: 340, ms: 100 });
    touch("pointerUp", row, { x: 150, y: 340, ms: 600 });
    expect(stateOf(row)).toBe("closed");
    expect(offsetOf(row)).toBe("0px");
  });

  it("does not begin within the slop: a finger that trembles is a tap", () => {
    const onTap = vi.fn();
    render(<Rows onTap={onTap} />);
    const row = rowOf("web-01");
    touch("pointerDown", row, { x: 300, ms: 0 });
    touch("pointerMove", row, { x: 292, ms: 50 });
    expect(stateOf(row)).toBe("closed");
    touch("pointerUp", row, { x: 292, ms: 100 });
    fireEvent.click(screen.getByRole("button", { name: "Connect to web-01" }));
    expect(onTap).toHaveBeenCalledTimes(1);
  });

  it("leaves the left edge to the system's Back, and a swipe to the right on a closed row to nobody", () => {
    render(<Rows />);
    const row = rowOf("web-01");
    drag(row, BACK_EDGE, BACK_EDGE + 200);
    expect(stateOf(row)).toBe("closed");
    drag(row, BACK_EDGE - 4, 0);
    expect(stateOf(row)).toBe("closed");
    touch("pointerDown", row, { x: 100, ms: 0 });
    touch("pointerMove", row, { x: 160, ms: 100 });
    expect(stateOf(row)).toBe("closed");
    // Nor does coming back to the left afterwards turn it into one.
    touch("pointerMove", row, { x: 20, ms: 200 });
    touch("pointerUp", row, { x: 20, ms: 900 });
    expect(stateOf(row)).toBe("closed");
  });

  it("is not a tap, and does not bring up the long press's sheet", () => {
    vi.useFakeTimers();
    const onTap = vi.fn();
    const onLongPress = vi.fn();
    render(<Rows onTap={onTap} onLongPress={onLongPress} />);
    const button = screen.getByRole("button", { name: "Connect to web-01" });
    const row = rowOf("web-01");
    // The finger stays down on the open row longer than a long press takes.
    drag(button, 300, 120, { up: false });
    act(() => void vi.advanceTimersByTime(900));
    touch("pointerUp", button, { x: 120, ms: 1600 });
    // The click a web view makes of the touch's end.
    const click = createEvent.click(button);
    Object.defineProperty(click, "timeStamp", { value: 1610 });
    fireEvent(button, click);
    expect(onLongPress).not.toHaveBeenCalled();
    expect(onTap).not.toHaveBeenCalled();
    expect(stateOf(row)).toBe("open");
  });

  it("closes on a tap on the open row, which does nothing else", () => {
    const onTap = vi.fn();
    render(<Rows onTap={onTap} />);
    const row = rowOf("web-01");
    drag(row, 300, 100);
    expect(stateOf(row)).toBe("open");
    touch("pointerDown", row, { x: 60, ms: 2000 });
    touch("pointerUp", row, { x: 60, ms: 2050 });
    fireEvent.click(screen.getByRole("button", { name: "Connect to web-01" }));
    expect(stateOf(row)).toBe("closed");
    expect(onTap).not.toHaveBeenCalled();
    // The next tap is a tap again.
    fireEvent.click(screen.getByRole("button", { name: "Connect to web-01" }));
    expect(onTap).toHaveBeenCalledTimes(1);
  });

  it("keeps one row open at a time, and closes when the list scrolls or Escape is pressed", () => {
    render(<Rows names={["web-01", "web-02"]} />);
    const first = rowOf("web-01");
    const second = rowOf("web-02");
    drag(first, 300, 100);
    expect(stateOf(first)).toBe("open");
    drag(second, 300, 100);
    expect(stateOf(first)).toBe("closed");
    expect(stateOf(second)).toBe("open");

    fireEvent.scroll(screen.getByRole("list", { name: "Hosts" }));
    expect(stateOf(second)).toBe("closed");

    drag(second, 300, 100);
    expect(stateOf(second)).toBe("open");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(stateOf(second)).toBe("closed");
  });

  it("runs the row's own action from its button, and closes", () => {
    const edit = vi.fn();
    const remove = vi.fn();
    render(<Rows edit={edit} remove={remove} />);
    const row = rowOf("web-01");
    drag(row, 300, 100);
    fireEvent.click(within(row).getByRole("button", { name: "web-01: Delete…" }));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(edit).not.toHaveBeenCalled();
    expect(stateOf(row)).toBe("closed");
  });

  it("has its actions as buttons a screen reader and the keyboard reach without the gesture: the row opens under the one in focus", () => {
    const edit = vi.fn();
    render(<Rows edit={edit} />);
    const row = rowOf("web-01");
    // There while the row is closed, named with the row, after the row's own button.
    const [connect, editButton, deleteButton] = within(row).getAllByRole("button");
    expect(connect).toHaveAccessibleName("Connect to web-01");
    expect(editButton).toHaveAccessibleName("web-01: Edit…");
    expect(deleteButton).toHaveAccessibleName("web-01: Delete…");
    expect(deleteButton).toHaveClass("phone-swipe-danger");
    expect(editButton.closest("[aria-hidden], [inert]")).toBeNull();

    act(() => editButton.focus());
    expect(stateOf(row)).toBe("open");
    act(() => deleteButton.focus());
    expect(stateOf(row)).toBe("open");
    act(() => connect.focus());
    expect(stateOf(row)).toBe("closed");

    // A screen reader's activation is a click on the button, with no touch before it.
    fireEvent.click(editButton);
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it("is not there for a row with nothing to offer", () => {
    render(
      <PhoneBody label="Rows">
        <PhoneRow title="plain" onClick={() => undefined} swipe={{ name: "plain", actions: swipeActions([{ action: { id: "edit", label: "Edit…", disabled: true, run: () => undefined }, icon: null, label: "Edit" }, null, false]) }} />
      </PhoneBody>,
    );
    expect(document.querySelector(".phone-swipe")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});

// ---- the lists that have it ---------------------------------------------------

function host(label: string, patch: Partial<Host> = {}): Host {
  return { id: `h-${label}`, label, address: `${label}.example.net`, port: 22, username: "deploy", hasPassword: false, keyId: null, groupId: null, jumpHostId: null, tags: [], color: null, agentAccess: false, lastConnectedAt: null, updatedAt: 0, ...patch };
}

const swipeButtons = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>(".phone-swipe-action")].map((button) => button.textContent);

describe("the phone's lists", () => {
  it("offer Edit, Files and Delete on a host, the same that its long press lists; no Files on one not over SSH", () => {
    const openFiles = vi.fn();
    const ssh = host("web-01");
    const serial = host("console", { transport: { kind: "serial", device: "/dev/ttyUSB0", baud: 115200 } as unknown as Host["transport"] });
    useStore.setState({ vault: { ...EMPTY, hosts: [ssh, serial] }, openFiles });
    render(<PhoneHosts />);
    const row = rowOf("web-01");
    expect(swipeButtons(row)).toEqual(["Edit", "Files", "Delete"]);
    expect(swipeButtons(rowOf("console"))).toEqual(["Edit", "Delete"]);

    drag(row, 300, 60);
    expect(stateOf(row)).toBe("open");
    fireEvent.click(within(row).getByRole("button", { name: "web-01: Open Files" }));
    expect(openFiles).toHaveBeenCalledWith(ssh);
    expect(stateOf(row)).toBe("closed");

    // Delete asks first, as it does from the sheet and the editor.
    fireEvent.click(within(row).getByRole("button", { name: "web-01: Delete…" }));
    expect(screen.getByRole("dialog", { name: "Delete “web-01”?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
    expect(useStore.getState().vault.hosts).toHaveLength(2);

    // Edit opens the host's settings.
    fireEvent.click(within(row).getByRole("button", { name: "web-01: Edit…" }));
    expect(screen.getByRole("dialog", { name: /web-01/ })).toBeInTheDocument();
  });

  it("offer Edit and Delete on a snippet", () => {
    const snippet = { id: "s1", name: "disk", script: "df -h", askBeforeRunning: false, updatedAt: 0 } as unknown as Snippet;
    useStore.setState({ vault: { ...EMPTY, snippets: [snippet] } });
    render(<PhoneSnippets />);
    const row = screen.getByRole("button", { name: "Details of disk" }).closest<HTMLElement>(".phone-swipe")!;
    expect(swipeButtons(row)).toEqual(["Edit", "Delete"]);
    fireEvent.click(within(row).getByRole("button", { name: "disk: Delete…" }));
    expect(screen.getByRole("dialog", { name: "Delete “disk”?" })).toBeInTheDocument();
  });

  it("offer Edit and Delete on a forwarding rule, and its actions on a long press", () => {
    vi.useFakeTimers();
    const web = host("web-01");
    const forward = { id: "f1", label: "Grafana", kind: "local", hostId: web.id, bindAddress: "127.0.0.1", bindPort: 3000, destHost: "grafana", destPort: 3000, autoStart: false, updatedAt: 0 } as unknown as PortForward;
    useStore.setState({ vault: { ...EMPTY, hosts: [web], forwards: [forward] } });
    render(
      <PhonePageContext.Provider value={{ root: true }}>
        <ForwardsView />
      </PhonePageContext.Provider>,
    );
    const row = screen.getByText("Grafana").closest<HTMLElement>(".phone-swipe")!;
    expect(swipeButtons(row)).toEqual(["Edit", "Delete"]);

    const face = row.querySelector(".phone-row")!;
    fireEvent.pointerDown(face, { clientX: 100, clientY: 200, pointerType: "touch" });
    act(() => void vi.advanceTimersByTime(600));
    fireEvent.pointerUp(face);
    fireEvent.click(face);
    vi.useRealTimers();
    const sheet = screen.getByRole("menu", { name: "Grafana" });
    expect(within(sheet).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Start", "Edit…", "Duplicate", "Delete…", "Cancel"]);
    fireEvent.click(within(sheet).getByRole("menuitem", { name: "Cancel" }));

    fireEvent.click(within(row).getByRole("button", { name: "Grafana: Delete…" }));
    expect(screen.getByRole("dialog", { name: "Delete “Grafana”?" })).toBeInTheDocument();
  });
});
