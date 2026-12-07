// What an error says on its own and what is offered beside it. That every code
// the core gives has words and decided actions is checked in
// src/locales/errors.test.ts, against the Rust sources.

import { render, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StatusBar } from "../components/panes";
import { type CoreError, DEFAULT_SETTINGS, api } from "./api";
import { ERROR_ACTIONS, actionLabel, errorHost, errorText, offeredActions, remedies, remedyOf } from "./errors";
import { applyLanguageSetting } from "./i18n";
import { notifyError, useStore } from "./store";

const refused: CoreError = {
  code: "io.connectionRefused",
  args: { detail: "Connection refused (os error 111)" },
  message: "Connection refused (os error 111)",
};

const keyChanged: CoreError = {
  code: "hostKeyChanged",
  args: { host: "198.51.100.31", port: "22", expected: "SHA256:old", actual: "SHA256:new" },
  message: "the host key of 198.51.100.31:22 has changed",
};

/** `forward::listen_error`: a port something else holds, the system's reason underneath. */
const portInUse: CoreError = {
  code: "cannotListen",
  args: { address: "127.0.0.1:3000", reason: "Address already in use (os error 98)" },
  message: "cannot listen on 127.0.0.1:3000: Address already in use (os error 98)",
  cause: { code: "io.addressInUse", args: { detail: "Address already in use (os error 98)" }, message: "Address already in use (os error 98)" },
};

afterEach(() => {
  applyLanguageSetting("en");
  useStore.setState({ notice: null, noticesWaiting: [], section: "hosts", query: "" });
});

describe("an error said on its own", () => {
  it("is a sentence in the language spoken, never the system's raw words", () => {
    expect(errorText(refused)).toBe("The connection was refused: nothing is listening on that port.");
    applyLanguageSetting("ru");
    expect(errorText(refused)).toBe("В соединении отказано: на этом порту никто не слушает.");
  });

  it("puts the cause in its own words where the reason goes", () => {
    expect(errorText(portInUse)).toBe("Cannot listen on 127.0.0.1:3000: the address is already in use.");
  });

  it("keeps a full stop or question it already has, and says nothing for nothing", () => {
    const locked: CoreError = { code: "locked", args: {}, message: "The vault is locked in Elti" };
    expect(errorText(locked)).toBe("The vault is locked. Unlock it, then try again.");
    expect(errorText("")).toBe("");
    expect(errorText(new Error("thrown"))).toBe("Thrown.");
  });

  it("says a full disk and a used-up quota plainly", () => {
    const quota: CoreError = { code: "io.quotaExceeded", args: { detail: "Disk quota exceeded (os error 122)" }, message: "" };
    expect(errorText(quota)).toBe("The disk quota is used up.");
    applyLanguageSetting("ru");
    expect(errorText(quota)).toBe("Дисковая квота исчерпана.");
  });
});

describe("the actions of an error", () => {
  it("are decided by its code, the most useful first", () => {
    expect(remedies(refused)).toEqual(["tryAgain", "editHost"]);
    expect(remedies({ code: "authFailed", args: {}, message: "" })).toEqual(["editHost", "tryAgain"]);
    expect(remedies(keyChanged)).toEqual(["showInKnownHosts"]);
    expect(remedies({ code: "locked", args: {}, message: "" })).toEqual(["unlock"]);
  });

  it("include the cause's, after its own", () => {
    expect(remedies(portInUse)).toEqual(["tryAgain", "editRule"]);
  });

  it("come from the family when a code has no entry of its own", () => {
    expect(remedyOf("sftp.noSuchFile")).toEqual(["tryAgain"]);
    expect(remedyOf("required.username")).toEqual([]);
    expect(remedyOf("neverHeardOf")).toBeUndefined();
  });

  it("are Try Again for a code from a newer core, and for a plain failure", () => {
    expect(remedies({ code: "fromTheFuture", args: {}, message: "" })).toEqual(["tryAgain"]);
    expect(remedies(new Error("boom"))).toEqual([]);
  });

  it("leave a field's error to its sheet", () => {
    expect(remedies({ code: "portRange", args: {}, message: "" })).toEqual([]);
    expect(remedies({ code: "required.address", args: {}, message: "" })).toEqual([]);
  });

  it("are offered only where the screen can carry them out", () => {
    const tryAgain = vi.fn();
    const offered = offeredActions(refused, { tryAgain });
    expect(offered.map((o) => o.label)).toEqual(["Try Again"]);
    offered[0].run();
    expect(tryAgain).toHaveBeenCalledWith(refused);
  });

  it("have one name each on every screen, in both languages", () => {
    expect(ERROR_ACTIONS.map(actionLabel)).toEqual(["Try Again", "Edit Host…", "Show in Known Hosts", "Unlock…", "Edit Rule…"]);
    applyLanguageSetting("ru");
    expect(ERROR_ACTIONS.map(actionLabel)).toEqual([
      "Повторить",
      "Изменить хост…",
      "Показать в известных хостах",
      "Разблокировать…",
      "Изменить правило…",
    ]);
  });

  it("know the host an error is about, from it or its cause", () => {
    expect(errorHost(keyChanged)).toBe("198.51.100.31");
    expect(errorHost({ code: "cannotRead", args: {}, message: "", cause: keyChanged })).toBe("198.51.100.31");
    expect(errorHost(refused)).toBeNull();
  });
});

describe("an error in the status bar", () => {
  it("carries its first action beside the words", () => {
    const tryAgain = vi.fn();
    render(<StatusBar left={["Ready"]} />);
    act(() => notifyError(refused, { tryAgain }));
    expect(screen.getByRole("alert")).toHaveTextContent("The connection was refused: nothing is listening on that port.");
    act(() => screen.getByRole("button", { name: "Try Again" }).click());
    expect(tryAgain).toHaveBeenCalledOnce();
    // Pressing the action puts the note away.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("can show a host's changed key in Known Hosts from anywhere", () => {
    render(<StatusBar left={[]} />);
    act(() => notifyError(keyChanged));
    act(() => screen.getByRole("button", { name: "Show in Known Hosts" }).click());
    expect(useStore.getState().section).toBe("knownHosts");
    expect(useStore.getState().query).toBe("198.51.100.31");
  });

  it("has no button when nothing here can be done about it", () => {
    render(<StatusBar left={[]} />);
    act(() => notifyError({ code: "cancelled", args: {}, message: "cancelled" }, { tryAgain: vi.fn() }));
    expect(screen.getByRole("alert")).toHaveTextContent("Cancelled.");
    expect(screen.queryByRole("button", { name: "Try Again" })).not.toBeInTheDocument();
  });

  it("says it in the screen's own words when it has some", () => {
    render(<StatusBar left={[]} />);
    act(() => notifyError(refused, { tryAgain: vi.fn() }, "Could not install the key"));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not install the key");
  });
});

describe("settings that were not saved", () => {
  it("are saved as they are by then when tried again, so a later change is not undone", async () => {
    const saved: number[] = [];
    let refuse = true;
    vi.spyOn(api, "settingsSave").mockImplementation(async (settings) => {
      if (refuse) throw { code: "settingsNotWritten", args: { reason: "disk full" }, message: "the settings could not be written" };
      saved.push(settings.terminal.fontSize);
      return settings;
    });
    vi.spyOn(api, "settings").mockImplementation(async () => useStore.getState().settings);
    useStore.setState({ settings: DEFAULT_SETTINGS });
    render(<StatusBar left={[]} />);

    await act(() => useStore.getState().saveSettings((s) => ({ ...s, terminal: { ...s.terminal, fontSize: 14 } })));
    expect(screen.getByRole("alert")).toHaveTextContent("Try Again");
    refuse = false;
    // A newer change lands while the note is up; the button must not put 14 back.
    await act(() => useStore.getState().saveSettings((s) => ({ ...s, terminal: { ...s.terminal, fontSize: 16 } })));
    await act(async () => screen.getByRole("button", { name: "Try Again" }).click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(saved.at(-1)).toBe(16);
    expect(useStore.getState().settings.terminal.fontSize).toBe(16);
    vi.restoreAllMocks();
  });
});
