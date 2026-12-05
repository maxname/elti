// For the tests of a table sorted by its headers: find a header, press it as
// the mouse or the keyboard would, and read the order of the rows.

import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect } from "vitest";

/** The header of the column named `name` (its words, exactly), in `scope`. */
export function header(name: string, scope: HTMLElement = document.body): HTMLElement {
  const found = within(scope)
    .getAllByRole("columnheader")
    .filter((cell) => cell.textContent === name);
  if (found.length !== 1) throw new Error(`${found.length} headers named ${name}`);
  return found[0];
}

/** The button that sorts by column `name`. */
export function sortButton(name: string, scope?: HTMLElement): HTMLElement {
  return within(header(name, scope)).getByRole("button", { name });
}

/** A click on the header: the mouse goes down (and must not take the focus away from the list), then the click. */
export function clickHeader(name: string, scope?: HTMLElement) {
  const button = sortButton(name, scope);
  const down = fireEvent.mouseDown(button);
  expect(down, "the mouse going down on a header keeps the focus where it was").toBe(false);
  fireEvent.click(button);
}

/**
 * A key on the focused header, as a browser handles it: a button that has
 * the focus is pressed by Enter (on key down) or Space (on key up), unless
 * something on the way stopped the key. jsdom does not do this by itself.
 */
export function pressHeader(name: string, key: "Enter" | " ", scope?: HTMLElement) {
  const button = sortButton(name, scope);
  act(() => button.focus());
  expect(document.activeElement).toBe(button);
  const code = key === "Enter" ? "Enter" : "Space";
  const going = fireEvent.keyDown(button, { key, code });
  if (key === "Enter" && going) fireEvent.click(button);
  const up = fireEvent.keyUp(button, { key, code });
  if (key === " " && going && up) fireEvent.click(button);
}

/** The aria-sort of each header that has one: { Name: "ascending" }. */
export function sortState(scope: HTMLElement = document.body): Record<string, string> {
  return Object.fromEntries(
    within(scope)
      .getAllByRole("columnheader")
      .filter((cell) => cell.hasAttribute("aria-sort"))
      .map((cell) => [cell.textContent ?? "", cell.getAttribute("aria-sort") ?? ""]),
  );
}

/** Whether the header shows the arrow of its order. */
export function hasArrow(name: string, scope?: HTMLElement): boolean {
  return header(name, scope).querySelector("svg") !== null;
}

/** The text of cell `column` (0-based) in each row of the table in `scope`, in the order shown. */
export function columnText(column: number, scope: HTMLElement = screen.getByRole("table")): string[] {
  return within(scope)
    .getAllByRole("row")
    .filter((row) => row.querySelector('[role="cell"], [role="gridcell"]'))
    .map((row) => row.querySelectorAll('[role="cell"], [role="gridcell"]')[column]?.textContent ?? "");
}
