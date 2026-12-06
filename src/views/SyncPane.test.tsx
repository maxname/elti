import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AppInfo, DEFAULT_SETTINGS, type Host, type SyncStatus } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { SyncPane } from "./SyncPane";

const dialog = vi.hoisted(() => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => dialog);

const ME = "11111111-1111-4111-8111-111111111111";
const PIXEL = "22222222-2222-4222-8222-222222222222";
const WORDS = "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title".split(" ");

function info(): AppInfo {
  return {
    version: "0.0.0",
    capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
    home: "/Users/test",
    vaultError: null,
    systemLanguages: ["en-GB"],
  };
}

function off(): SyncStatus {
  return {
    phase: "off",
    storage: null,
    place: null,
    device: ME,
    deviceName: "Anna's MacBook",
    platform: "macos",
    lastSyncAt: null,
    error: null,
    devices: [],
    conflicts: [],
  };
}

function on(patch: Partial<SyncStatus> = {}): SyncStatus {
  return {
    ...off(),
    phase: "idle",
    storage: { kind: "folder", path: "/Users/test/Dropbox" },
    place: "/Users/test/Dropbox/Elti Sync",
    lastSyncAt: Date.now() - 3 * 60_000,
    devices: [
      { id: ME, name: "Anna's MacBook", platform: "macos", lastSyncAt: Date.now() - 3 * 60_000, thisDevice: true },
      { id: PIXEL, name: "Pixel 9", platform: "android", lastSyncAt: null, thisDevice: false },
    ],
    ...patch,
  };
}

let sent: { cmd: string; args: Record<string, unknown> }[] = [];
let answers: Record<string, unknown> = {};

function stub(status: SyncStatus, more: Record<string, unknown> = {}) {
  answers = { sync_status: status, sync_cloud_folders: [], ...more };
}

const calls = (cmd: string) => sent.filter((s) => s.cmd === cmd).map((s) => s.args);

async function renderPane() {
  render(
    <div className="window">
      <SyncPane />
      <div id="overlay" />
    </div>,
  );
  await act(async () => {});
}

beforeEach(() => {
  sent = [];
  applyLanguageSetting("en");
  mockIPC(
    (cmd, args) => {
      sent.push({ cmd, args: args as Record<string, unknown> });
      const answer = answers[cmd];
      if (answer instanceof Error) throw answer;
      if (typeof answer === "function") return (answer as (a: unknown) => unknown)(args);
      return answer ?? null;
    },
    { shouldMockEvents: true },
  );
  useStore.setState({
    info: info(),
    settings: DEFAULT_SETTINGS,
    vault: { groups: [], hosts: Array.from({ length: 3 }, (_, i) => ({ id: `h${i}` }) as Host), keys: [], snippets: [], forwards: [], knownHosts: [] },
  });
});

afterEach(async () => {
  // The pane listens for `sync-status`: unmount, and let it stop listening, before the mock goes.
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
  clearMocks();
  dialog.open.mockReset();
  applyLanguageSetting("system");
});

describe("Settings › Sync, off", () => {
  it("asks for a folder and a name before it can be turned on", async () => {
    stub(off(), { sync_cloud_folders: [{ name: "Dropbox", path: "/Users/test/Dropbox" }] });
    await renderPane();
    expect(screen.getByText("Off")).toBeInTheDocument();
    const turnOn = screen.getByRole("button", { name: "Turn On Sync…" });
    expect(turnOn).toBeDisabled();
    // A cloud drive found here fills the folder in.
    fireEvent.click(screen.getByRole("button", { name: "Dropbox" }));
    expect(screen.getByLabelText("Folder")).toHaveValue("/Users/test/Dropbox");
    expect(turnOn).toBeEnabled();
    // An empty name is put back as it was.
    const name = screen.getByLabelText("This device");
    fireEvent.change(name, { target: { value: "  " } });
    fireEvent.blur(name);
    expect(name).toHaveValue("Anna's MacBook");
  });

  it("chooses the folder in the system's dialog; closing it changes nothing", async () => {
    stub(off());
    await renderPane();
    dialog.open.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button", { name: "Choose…" }));
    await act(async () => {});
    expect(screen.getByLabelText("Folder")).toHaveValue("");
    dialog.open.mockResolvedValueOnce("/Users/test/Library/Mobile Documents/com~apple~CloudDocs");
    fireEvent.click(screen.getByRole("button", { name: "Choose…" }));
    await act(async () => {});
    expect(screen.getByLabelText("Folder")).toHaveValue("/Users/test/Library/Mobile Documents/com~apple~CloudDocs");
    expect(dialog.open).toHaveBeenLastCalledWith(expect.objectContaining({ directory: true, multiple: false }));
  });

  it("starts a new sync in an empty folder and shows the phrase until it is written down", async () => {
    stub(off(), {
      sync_inspect: { inUse: false, place: "/Users/test/Dropbox/Elti Sync" },
      sync_start: WORDS,
    });
    await renderPane();
    fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "  /Users/test/Dropbox " } });
    fireEvent.click(screen.getByRole("button", { name: "Turn On Sync…" }));
    await act(async () => {});
    expect(calls("sync_inspect")).toEqual([{ storage: { kind: "folder", path: "/Users/test/Dropbox" } }]);
    const sheet = screen.getByRole("dialog", { name: "Turn On Sync" });
    expect(within(sheet).getByText(/Sync starts in \/Users\/test\/Dropbox\/Elti Sync with what this vault has: 3 hosts/)).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: /^Turn On/ }));
    await act(async () => {});
    expect(calls("sync_start")).toEqual([{ storage: { kind: "folder", path: "/Users/test/Dropbox" }, name: "Anna's MacBook" }]);

    const phrase = screen.getByRole("dialog", { name: "Recovery Phrase" });
    const words = within(phrase).getByRole("list", { name: "Recovery phrase, 24 words" });
    expect(within(words).getAllByRole("listitem")).toHaveLength(24);
    expect(within(phrase).getByText(/cannot be decrypted by anyone/)).toBeInTheDocument();
    const done = within(phrase).getByRole("button", { name: /^Done/ });
    expect(done).toBeDisabled();
    // Esc does not close it before the tick: the phrase is not shown again.
    fireEvent.keyDown(phrase, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Recovery Phrase" })).toBeInTheDocument();
    fireEvent.click(within(phrase).getByRole("checkbox", { name: "I have written the phrase down" }));
    fireEvent.click(done);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("says why it could not start, and keeps the sheet for another go", async () => {
    stub(off(), {
      sync_inspect: { inUse: false, place: "/x/Elti Sync" },
      sync_start: () => {
        throw { code: "syncFolderFailed", args: { path: "/x/Elti Sync", reason: "permission denied" }, message: "" };
      },
    });
    await renderPane();
    fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/x" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn On Sync…" }));
    await act(async () => {});
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Turn On/ }));
    await act(async () => {});
    expect(within(screen.getByRole("dialog")).getByText("/x/Elti Sync: permission denied.")).toBeInTheDocument();
  });

  it("says a missing folder beside Try Again, without a sheet", async () => {
    stub(off(), {
      sync_inspect: () => {
        throw { code: "syncFolderMissing", args: { path: "/nowhere" }, message: "" };
      },
    });
    await renderPane();
    fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/nowhere" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn On Sync…" }));
    await act(async () => {});
    expect(screen.getByText(/There is no folder at \/nowhere/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    await act(async () => {});
    expect(calls("sync_inspect")).toHaveLength(2);
  });
});

describe("joining a sync that is there", () => {
  async function join() {
    await renderPane();
    fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/Users/test/Dropbox" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn On Sync…" }));
    await act(async () => {});
    return screen.getByRole("dialog", { name: "Join the Sync" });
  }

  it("with the recovery phrase: counts the words, then joins", async () => {
    stub(off(), { sync_inspect: { inUse: true, place: "/Users/test/Dropbox/Elti Sync" } });
    const sheet = await join();
    fireEvent.click(within(sheet).getByRole("radio", { name: "With the Recovery Phrase" }));
    fireEvent.click(within(sheet).getByRole("button", { name: /^Continue/ }));
    const field = screen.getByLabelText("Recovery phrase");
    fireEvent.change(field, { target: { value: WORDS.slice(0, 23).join(" ") } });
    expect(screen.getByText("23 of 24 words")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Join/ }));
    expect(screen.getByText("A recovery phrase has 24 words; words typed: 23.")).toBeInTheDocument();
    expect(calls("sync_join_phrase")).toEqual([]);

    fireEvent.change(field, { target: { value: WORDS.join(" ") } });
    fireEvent.click(screen.getByRole("button", { name: /^Join/ }));
    await act(async () => {});
    expect(calls("sync_join_phrase")).toEqual([{ storage: { kind: "folder", path: "/Users/test/Dropbox" }, name: "Anna's MacBook", phrase: WORDS.join(" ") }]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("with the recovery phrase: a wrong one is said under the field", async () => {
    stub(off(), {
      sync_inspect: { inUse: true, place: "/p" },
      sync_join_phrase: () => {
        throw { code: "syncPhraseWord", args: { number: 3, word: "thnak" }, message: "" };
      },
    });
    const sheet = await join();
    fireEvent.click(within(sheet).getByRole("radio", { name: "With the Recovery Phrase" }));
    fireEvent.click(within(sheet).getByRole("button", { name: /^Continue/ }));
    fireEvent.change(screen.getByLabelText("Recovery phrase"), { target: { value: WORDS.join(" ") } });
    fireEvent.click(screen.getByRole("button", { name: /^Join/ }));
    await act(async () => {});
    expect(screen.getByText("Word 3, “thnak”, is not a word of recovery phrases. Check its spelling.")).toBeInTheDocument();
  });

  it("with another device: shows the code and its QR code, and Cancel takes the request back", async () => {
    let resolveWait: (() => void) | null = null;
    stub(off(), {
      sync_inspect: { inUse: true, place: "/p" },
      sync_pair_begin: { code: "7KQ2-ABCD-EFGH-JKMN-PQRS", qr: [[true, false], [false, true]], expiresAt: Date.now() + 600_000 },
      sync_pair_wait: () => new Promise<void>((resolve) => (resolveWait = resolve)),
    });
    const sheet = await join();
    fireEvent.click(within(sheet).getByRole("button", { name: /^Continue/ }));
    await act(async () => {});
    const code = screen.getByRole("dialog", { name: "Approve on Another Device" });
    expect(within(code).getByLabelText("Code")).toHaveTextContent("7KQ2-ABCD-EFGH-JKMN-PQRS");
    expect(within(code).getByRole("img", { name: "The code as a QR code" })).toBeInTheDocument();
    expect(within(code).getByText("Waiting for the other device…")).toBeInTheDocument();
    expect(calls("sync_pair_begin")).toEqual([{ storage: { kind: "folder", path: "/Users/test/Dropbox" }, name: "Anna's MacBook" }]);
    fireEvent.click(within(code).getByRole("button", { name: /^Cancel/ }));
    await act(async () => {});
    expect(calls("sync_pair_cancel")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(resolveWait).not.toBeNull();
  });

  it("with another device: an expired code offers Try Again for a new one", async () => {
    stub(off(), {
      sync_inspect: { inUse: true, place: "/p" },
      sync_pair_begin: { code: "7KQ2-ABCD-EFGH-JKMN-PQRS", qr: [], expiresAt: Date.now() },
      sync_pair_wait: () => {
        throw { code: "syncCodeExpired", args: {}, message: "" };
      },
    });
    const sheet = await join();
    fireEvent.click(within(sheet).getByRole("button", { name: /^Continue/ }));
    await act(async () => {});
    expect(screen.getByText("The code was not used in time. Start again for a new one.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    await act(async () => {});
    expect(calls("sync_pair_begin")).toHaveLength(2);
  });
});

describe("Settings › Sync, on", () => {
  it("shows the state, the folder, the devices and an empty journal", async () => {
    stub(on());
    await renderPane();
    expect(screen.getByRole("status")).toHaveTextContent("Synced 3 min ago");
    expect(screen.getByText("~/Dropbox/Elti Sync")).toBeInTheDocument();
    const devices = screen.getByRole("list", { name: "Devices" });
    expect(within(devices).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Anna's MacBook · this deviceMac · 3 min ago",
      "Pixel 9Android · Not synced yetRemove…",
    ]);
    expect(screen.getByText("None")).toBeInTheDocument();
  });

  it("follows the core's word on the state", async () => {
    stub(on());
    await renderPane();
    await act(async () => {
      await emit("sync-status", on({ phase: "syncing" }));
    });
    expect(screen.getByRole("status")).toHaveTextContent("Syncing…");
    expect(screen.getByRole("button", { name: "Sync Now" })).toBeDisabled();
    await act(async () => {
      await emit("sync-status", on({ phase: "failed", error: { code: "syncBusy", args: {}, message: "" } }));
    });
    expect(screen.getByRole("status")).toHaveTextContent("Did not sync");
    expect(screen.getByText("The other devices kept writing first. Sync tries again shortly.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    await act(async () => {});
    expect(calls("sync_now")).toHaveLength(1);
  });

  it("removes another device after asking", async () => {
    stub(on(), { sync_remove_device: on({ devices: on().devices.slice(0, 1) }) });
    await renderPane();
    fireEvent.click(screen.getByRole("button", { name: "Remove Pixel 9…" }));
    const sheet = screen.getByRole("dialog", { name: "Remove Pixel 9 from the sync?" });
    expect(within(sheet).getByText(/change the passwords and keys it held/)).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: /^Remove/ }));
    await act(async () => {});
    expect(calls("sync_remove_device")).toEqual([{ id: PIXEL }]);
    expect(within(screen.getByRole("list", { name: "Devices" })).getAllByRole("listitem")).toHaveLength(1);
  });

  it("renames this device when the field is left", async () => {
    stub(on(), { sync_rename: on({ deviceName: "Work Mac" }) });
    await renderPane();
    const name = screen.getByLabelText("This device");
    fireEvent.change(name, { target: { value: " Work Mac " } });
    fireEvent.keyDown(name, { key: "Enter" });
    await act(async () => {});
    expect(calls("sync_rename")).toEqual([{ name: "Work Mac" }]);
  });

  it("shows the journal, five at first, and clears it", async () => {
    const conflicts = Array.from({ length: 7 }, (_, i) => ({
      id: `c${i}`,
      noticedAt: Date.now(),
      kind: "host",
      label: `web-0${i}`,
      field: "port",
      edited: null,
      kept: "2222",
      lost: "22",
      keptBy: "Anna's MacBook",
      lostBy: "Pixel 9",
      keptAt: Date.now(),
      lostAt: Date.now(),
      secret: false,
    }));
    stub(on({ conflicts }), { sync_clear_conflicts: on() });
    await renderPane();
    expect(screen.getByText("7 changes were settled")).toBeInTheDocument();
    const journal = screen.getByRole("list", { name: "Conflicts" });
    expect(within(journal).getAllByRole("listitem")).toHaveLength(5);
    expect(within(journal).getByText("Host “web-00”: port")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show all 7" }));
    expect(within(journal).getAllByRole("listitem")).toHaveLength(7);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await act(async () => {});
    expect(calls("sync_clear_conflicts")).toHaveLength(1);
    expect(screen.getByText("None")).toBeInTheDocument();
  });

  it("turns off after asking", async () => {
    stub(on(), { sync_turn_off: off() });
    await renderPane();
    fireEvent.click(screen.getByRole("button", { name: "Turn Off Sync…" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Turn off sync on this device?" })).getByRole("button", { name: /^Turn Off/ }));
    await act(async () => {});
    expect(calls("sync_turn_off")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Turn On Sync…" })).toBeInTheDocument();
  });

  it("says when another device removed this one, and offers to turn off", async () => {
    stub(on({ phase: "removed" }), { sync_turn_off: off() });
    await renderPane();
    expect(screen.getByText("This device was removed from the sync")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Devices" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Turn Off Sync" }));
    await act(async () => {});
    expect(calls("sync_turn_off")).toHaveLength(1);
  });
});

describe("adding a device from this one", () => {
  it("wants the whole code, then asks with the new device's name, then sends the key", async () => {
    stub(on(), { sync_pair_lookup: { name: "Pixel 9", platform: "android", askedAt: Date.now() } });
    await renderPane();
    fireEvent.click(screen.getByRole("button", { name: "Add Device…" }));
    const sheet = screen.getByRole("dialog", { name: "Add a Device" });
    const field = within(sheet).getByLabelText("Code");
    fireEvent.change(field, { target: { value: "7kq2abcd" } });
    expect(field).toHaveValue("7KQ2-ABCD");
    fireEvent.click(within(sheet).getByRole("button", { name: /^Continue/ }));
    expect(within(sheet).getByText("The code has 20 letters and digits, as the new device shows it.")).toBeInTheDocument();
    expect(calls("sync_pair_lookup")).toEqual([]);

    fireEvent.change(field, { target: { value: "7KQ2ABCDEFGHJKMNPQRS" } });
    fireEvent.click(within(sheet).getByRole("button", { name: /^Continue/ }));
    await act(async () => {});
    expect(calls("sync_pair_lookup")).toEqual([{ code: "7KQ2-ABCD-EFGH-JKMN-PQRS" }]);
    const ask = screen.getByRole("dialog", { name: "Add “Pixel 9” to the sync?" });
    expect(within(ask).getByText(/calls itself Android/)).toBeInTheDocument();
    fireEvent.click(within(ask).getByRole("button", { name: /^Add Device/ }));
    await act(async () => {});
    expect(calls("sync_pair_approve")).toHaveLength(1);
    await waitFor(() => expect(screen.getByText("Pixel 9 is added. It syncs in a moment.")).toBeInTheDocument());
  });

  it("says no word when Touch ID is refused, and keeps the question", async () => {
    stub(on(), {
      sync_pair_lookup: { name: "Pixel 9", platform: "android", askedAt: Date.now() },
      sync_pair_approve: () => {
        throw { code: "cancelled", args: {}, message: "" };
      },
    });
    await renderPane();
    fireEvent.click(screen.getByRole("button", { name: "Add Device…" }));
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "7KQ2ABCDEFGHJKMNPQRS" } });
    fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
    await act(async () => {});
    const ask = screen.getByRole("dialog", { name: "Add “Pixel 9” to the sync?" });
    fireEvent.click(within(ask).getByRole("button", { name: /^Add Device/ }));
    await act(async () => {});
    expect(within(ask).queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(within(ask).getByRole("button", { name: /^Cancel/ }));
    await act(async () => {});
    expect(calls("sync_pair_cancel")).toHaveLength(1);
  });

  it("says when the code matches no device", async () => {
    stub(on(), {
      sync_pair_lookup: () => {
        throw { code: "syncRequestMissing", args: {}, message: "" };
      },
    });
    await renderPane();
    fireEvent.click(screen.getByRole("button", { name: "Add Device…" }));
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "7KQ2ABCDEFGHJKMNPQRS" } });
    fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
    await act(async () => {});
    expect(screen.getByText(/No device with this code is waiting in the sync/)).toBeInTheDocument();
  });
});

describe("a new recovery phrase", () => {
  it("is made after asking, and shown once", async () => {
    stub(on(), { sync_new_phrase: WORDS });
    await renderPane();
    fireEvent.click(screen.getByRole("button", { name: "New Recovery Phrase…" }));
    const ask = screen.getByRole("dialog", { name: "Make a new recovery phrase?" });
    // The safe answer is the default one.
    expect(within(ask).getByRole("button", { name: /^Cancel/ })).toHaveAttribute("type", "submit");
    fireEvent.click(within(ask).getByRole("button", { name: "Make New Phrase" }));
    await act(async () => {});
    expect(calls("sync_new_phrase")).toHaveLength(1);
    expect(within(screen.getByRole("dialog", { name: "Recovery Phrase" })).getAllByRole("listitem")).toHaveLength(24);
  });
});

describe("in Russian", () => {
  it("says the journal with its plurals", async () => {
    applyLanguageSetting("ru");
    const entry = { id: "c", noticedAt: 0, kind: "host", label: "web", field: "port", edited: null, kept: "1", lost: "2", keptBy: "a", lostBy: "b", keptAt: 0, lostAt: 0, secret: false };
    stub(on({ conflicts: [entry, { ...entry, id: "d" }, { ...entry, id: "e" }] }));
    await renderPane();
    expect(screen.getByText("Разрешено 3 конфликта")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Выключить синхронизацию…" })).toBeInTheDocument();
  });
});

describe("Settings › Sync, storages besides a folder", () => {
  it("asks a WebDAV server for its address and sends the password along, once", async () => {
    stub(off(), { sync_inspect: { inUse: false, place: "https://dav.example/me/Elti Sync/", writes: "checked" } });
    await renderPane();
    fireEvent.click(screen.getByRole("radio", { name: "WebDAV" }));
    const turnOn = screen.getByRole("button", { name: "Turn On Sync…" });
    expect(turnOn).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: " https://dav.example/me/ " } });
    fireEvent.change(screen.getByLabelText("User name"), { target: { value: "anna" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "hunter2" } });
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "password");
    expect(screen.getByText(/Kept in the vault on this device, never synced/)).toBeInTheDocument();
    fireEvent.click(turnOn);
    await waitFor(() => expect(calls("sync_inspect")).toHaveLength(1));
    expect(calls("sync_inspect")[0].storage).toEqual({ kind: "webdav", url: "https://dav.example/me/", username: "anna", password: "hunter2" });
    // A server that checks versions needs no word of warning.
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("says before starting that a server does not check versions", async () => {
    stub(off(), { sync_inspect: { inUse: false, place: "http://nas.local:8080/Elti Sync/", writes: "unchecked" } });
    await renderPane();
    fireEvent.click(screen.getByRole("radio", { name: "WebDAV" }));
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "http://nas.local:8080/" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn On Sync…" }));
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("note")).toHaveTextContent("does not check versions on writes (If-Match)");
  });

  it("needs a bucket and both keys for S3, and leaves the endpoint empty for Amazon", async () => {
    stub(off(), { sync_inspect: { inUse: true, place: "s3://mine/elti-sync", writes: "checked" } });
    await renderPane();
    fireEvent.click(screen.getByRole("radio", { name: "S3" }));
    const turnOn = screen.getByRole("button", { name: "Turn On Sync…" });
    fireEvent.change(screen.getByLabelText("Bucket"), { target: { value: "mine" } });
    fireEvent.change(screen.getByLabelText("Access key ID"), { target: { value: "AKIA" } });
    expect(turnOn).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Secret access key"), { target: { value: "s3cr3t" } });
    expect(turnOn).toBeEnabled();
    fireEvent.click(turnOn);
    await waitFor(() => expect(calls("sync_inspect")).toHaveLength(1));
    expect(calls("sync_inspect")[0].storage).toEqual({ kind: "s3", endpoint: "", region: "", bucket: "mine", prefix: "", accessKey: "AKIA", secretKey: "s3cr3t" });
  });

  it("offers this device and the saved hosts for a Git repository", async () => {
    stub(off(), { sync_inspect: { inUse: false, place: "deploy@git.example:/srv/git/elti.git (elti-sync)", writes: "checked" } });
    useStore.setState({
      vault: { groups: [], hosts: [{ id: "h-git", label: "git.example" } as Host, { id: "h-web", label: "web-01" } as Host], keys: [], snippets: [], forwards: [], knownHosts: [] },
    });
    await renderPane();
    fireEvent.click(screen.getByRole("radio", { name: "Git" }));
    const where = screen.getByLabelText("Repository on");
    expect(within(where).getAllByRole("option").map((o) => o.textContent)).toEqual(["This device", "git.example", "web-01"]);
    expect(screen.getByLabelText("Repository")).toHaveAttribute("placeholder", "~/Sync/elti.git");
    fireEvent.change(where, { target: { value: "h-git" } });
    expect(screen.getByLabelText("Repository")).toHaveAttribute("placeholder", "/srv/git/elti.git");
    fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "/srv/git/elti.git" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn On Sync…" }));
    await waitFor(() => expect(calls("sync_inspect")).toHaveLength(1));
    expect(calls("sync_inspect")[0].storage).toEqual({ kind: "git", repo: "/srv/git/elti.git", host: "h-git", branch: "" });
  });

  it("keeps what was typed for each kind when switching between them", async () => {
    stub(off());
    await renderPane();
    fireEvent.click(screen.getByRole("radio", { name: "WebDAV" }));
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "https://dav.example/" } });
    fireEvent.click(screen.getByRole("radio", { name: "Cloud Folder" }));
    expect(screen.getByLabelText("Folder")).toHaveValue("");
    fireEvent.click(screen.getByRole("radio", { name: "WebDAV" }));
    expect(screen.getByLabelText("Address")).toHaveValue("https://dav.example/");
  });
});

describe("Settings › Sync, on a server", () => {
  it("names the kind of storage and says when it does not check versions", async () => {
    stub(
      on({
        storage: { kind: "webdav", url: "http://nas.local:8080/", username: "anna" },
        place: "http://nas.local:8080/Elti Sync/",
        writes: "unchecked",
      }),
    );
    await renderPane();
    expect(screen.getByText("WebDAV")).toBeInTheDocument();
    expect(screen.getByText("http://nas.local:8080/Elti Sync/")).toBeInTheDocument();
    expect(screen.getByText(/remove devices from one device at a time/)).toBeInTheDocument();
  });

  it("says nothing of versions for a storage that checks them", async () => {
    stub(on({ storage: { kind: "s3", endpoint: "", region: "eu-west-1", bucket: "mine", prefix: "", accessKey: "AKIA" }, place: "s3://mine/elti-sync", writes: "checked" }));
    await renderPane();
    expect(screen.getByText("S3")).toBeInTheDocument();
    expect(screen.queryByText(/does not check versions/)).toBeNull();
  });
});
