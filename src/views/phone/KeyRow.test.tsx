import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { KeyRow } from "./KeyRow";
import { NO_MODIFIERS } from "./keys";

afterEach(() => vi.useRealTimers());

function pointer(target: HTMLElement, type: string) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });
  Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 } });
  fireEvent(target, event);
}

it("repeats a held arrow and stops on release or cancellation without a trailing key", () => {
  vi.useFakeTimers();
  const onKey = vi.fn();
  render(<KeyRow keys={["left"]} modifiers={NO_MODIFIERS} enabled onKey={onKey} onModifier={vi.fn()} onPaste={vi.fn()} />);
  const left = screen.getByRole("button", { name: "Left" });

  pointer(left, "pointerdown");
  act(() => vi.advanceTimersByTime(200));
  pointer(left, "pointercancel");
  act(() => vi.advanceTimersByTime(500));
  expect(onKey).not.toHaveBeenCalled();

  pointer(left, "pointerdown");
  act(() => vi.advanceTimersByTime(550));
  expect(onKey.mock.calls).toEqual([["left"], ["left"], ["left"]]);
  pointer(left, "pointerup");
  fireEvent.click(left, { detail: 1 });
  act(() => vi.advanceTimersByTime(500));
  expect(onKey).toHaveBeenCalledTimes(3);

  pointer(left, "pointerdown");
  pointer(left, "pointerup");
  fireEvent.click(left, { detail: 1 });
  expect(onKey).toHaveBeenCalledTimes(4);
});
