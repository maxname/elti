// Permissions of a file on the server: the nine boxes and the number agree,
// a number that is not one is refused before anything is sent, and the
// server's refusal is said in the sheet, which stays open to try again.

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FileEntry } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { PermissionsSheet } from "./PermissionsSheet";

function entry(name: string, permissions: number | null, kind: FileEntry["kind"] = "file"): FileEntry {
  return {
    name,
    path: `/srv/orders/current/${name}`,
    kind,
    isLink: false,
    size: 120,
    modified: 0,
    permissions: permissions as number,
  };
}

const DEPLOY = entry("deploy.sh", 0o100644);

let onApply: ReturnType<typeof vi.fn<(mode: number) => Promise<void>>>;
let onClose: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  onApply = vi.fn<(mode: number) => Promise<void>>().mockResolvedValue(undefined);
  onClose = vi.fn<() => void>();
});

afterEach(() => {
  document.getElementById("overlay")?.remove();
  applyLanguageSetting("system");
});

function open(on: FileEntry = DEPLOY) {
  render(<PermissionsSheet entry={on} host="db-primary" onApply={onApply} onClose={onClose} />);
  return screen.getByRole("dialog");
}

const number = () => screen.getByRole<HTMLInputElement>("textbox", { name: "As a number" });
const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const ticked = () =>
  screen
    .getAllByRole<HTMLInputElement>("checkbox")
    .filter((b) => b.checked)
    .map((b) => b.getAttribute("aria-label"));
const apply = () => screen.getByRole("button", { name: /Apply/ });

describe("the permissions sheet", () => {
  it("shows the file's mode as boxes, a number and ls's letters, leaving out the file type", () => {
    const sheet = open();
    expect(within(sheet).getByRole("heading")).toHaveTextContent("Permissions for “deploy.sh”");
    expect(sheet).toHaveTextContent("/srv/orders/current on db-primary");
    expect(ticked()).toEqual(["Owner can read", "Owner can write", "Group can read", "Others can read"]);
    expect(number().value).toBe("644");
    expect(sheet).toHaveTextContent("-rw-r--r--");
  });

  it("changes the number and the letters as boxes are ticked", () => {
    const sheet = open();
    fireEvent.click(box("Owner can run"));
    fireEvent.click(box("Others can read"));
    expect(number().value).toBe("740");
    expect(sheet).toHaveTextContent("-rwxr-----");
  });

  it("ticks the boxes for a number typed, with spaces around it", () => {
    open();
    fireEvent.change(number(), { target: { value: " 755 " } });
    expect(ticked()).toHaveLength(7);
    expect(box("Others can write")).not.toBeChecked();
    expect(apply()).toBeEnabled();
  });

  it("refuses what is not three octal digits, and keeps the boxes as they were", () => {
    open();
    for (const wrong of ["", "64", "6444", "648", "rwx", "-1"]) {
      fireEvent.change(number(), { target: { value: wrong } });
      expect(number()).toHaveAttribute("aria-invalid", "true");
      expect(apply()).toBeDisabled();
      expect(ticked()).toHaveLength(4);
    }
    // Return sends nothing either.
    fireEvent.submit(screen.getByRole("dialog"));
    expect(onApply).not.toHaveBeenCalled();
  });

  it("sends the new mode, and closes once the server took it", async () => {
    open();
    fireEvent.change(number(), { target: { value: "600" } });
    await act(async () => fireEvent.click(apply()));
    expect(onApply).toHaveBeenCalledExactlyOnceWith(0o600);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("only closes when nothing was changed, or it was changed back", async () => {
    open();
    fireEvent.click(box("Group can write"));
    fireEvent.click(box("Group can write"));
    await act(async () => fireEvent.click(apply()));
    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sends once while the server is still answering", async () => {
    let answer = () => {};
    onApply.mockReturnValue(new Promise<void>((resolve) => (answer = resolve)));
    const sheet = open();
    fireEvent.change(number(), { target: { value: "700" } });
    fireEvent.submit(sheet);
    fireEvent.submit(sheet);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(apply()).toBeDisabled();
    await act(async () => answer());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says why the server refused in the sheet, which stays open to try again", async () => {
    onApply.mockRejectedValueOnce({ code: "sftp.permissionDenied", args: {}, message: "denied" });
    open();
    fireEvent.change(number(), { target: { value: "777" } });
    await act(async () => fireEvent.click(apply()));
    expect(screen.getByRole("alert")).toHaveTextContent(/denied permission/);
    expect(onClose).not.toHaveBeenCalled();
    expect(apply()).toBeEnabled();

    await act(async () => fireEvent.click(apply()));
    expect(onApply).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("changes nothing on Cancel or Escape", () => {
    open();
    fireEvent.change(number(), { target: { value: "000" } });
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    // A change typed in: Escape asks first.
    fireEvent.click(within(screen.getByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("calls running a folder opening it, and says what that means", () => {
    const sheet = open(entry("releases", 0o40755, "dir"));
    expect(within(sheet).getByRole("columnheader", { name: "Open" })).toBeInTheDocument();
    expect(box("Others can open")).toBeChecked();
    expect(sheet).toHaveTextContent("drwxr-xr-x");
    expect(sheet).toHaveTextContent("For a folder, Open lets one list it");
  });

  it("starts from nothing when the server did not say", () => {
    open(entry("odd", null));
    expect(number().value).toBe("000");
    expect(ticked()).toEqual([]);
  });

  it("says it in Russian", () => {
    applyLanguageSetting("ru");
    const sheet = open();
    expect(within(sheet).getByRole("heading")).toHaveTextContent("Права доступа к «deploy.sh»");
    expect(box("Владелец может запускать")).not.toBeChecked();
    expect(within(sheet).getByRole("button", { name: /Применить/ })).toBeInTheDocument();
  });
});
