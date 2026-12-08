import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cancelRowDrag, isDraggingRows, startRowDrag } from "./rowDrag";

const PRESS = { button: 0, isPrimary: true, pointerType: "mouse", pointerId: 1, clientX: 100, clientY: 100 };

let row: HTMLElement;
let group: HTMLElement;
let inside: HTMLElement;
let other: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = `
    <div id="row">web-01</div>
    <button id="group" data-drop="hosts" data-drop-id="g-1"><span id="inside">Production</span></button>
    <section id="other" data-drop="files-local"></section>`;
  row = document.getElementById("row") as HTMLElement;
  group = document.getElementById("group") as HTMLElement;
  inside = document.getElementById("inside") as HTMLElement;
  other = document.getElementById("other") as HTMLElement;
});
afterEach(() => {
  cancelRowDrag();
  document.body.innerHTML = "";
});

const ghost = () => document.querySelector(".drag-ghost");
const start = (more: Partial<Parameters<typeof startRowDrag>[1]> = {}) => {
  const drag = { kind: "hosts", label: "web-01", onDrop: vi.fn(), onTap: vi.fn(), ...more };
  return { drag, taken: startRowDrag(PRESS, drag) };
};

describe("dragging rows with the pointer", () => {
  it("is a plain click until the pointer has gone far enough", () => {
    const { drag, taken } = start();
    expect(taken).toBe(true);
    fireEvent.pointerMove(row, { pointerId: 1, clientX: 102, clientY: 101 });
    expect(ghost()).toBeNull();
    expect(isDraggingRows()).toBe(false);
    fireEvent.pointerUp(row, { pointerId: 1, clientX: 102, clientY: 101 });
    expect(drag.onTap).toHaveBeenCalledTimes(1);
    expect(drag.onDrop).not.toHaveBeenCalled();
  });

  it("carries a label by the pointer, rings what takes it, and drops there", () => {
    const { drag } = start({ label: "3 hosts" });
    fireEvent.pointerMove(row, { pointerId: 1, clientX: 120, clientY: 100 });
    expect(ghost()).toHaveTextContent("3 hosts");
    expect(ghost()).toHaveAttribute("aria-hidden", "true");
    expect(isDraggingRows()).toBe(true);
    expect(group).not.toHaveAttribute("data-drop-over");

    fireEvent.pointerMove(inside, { pointerId: 1, clientX: 20, clientY: 300 });
    expect(group).toHaveAttribute("data-drop-over");
    fireEvent.pointerUp(inside, { pointerId: 1, clientX: 20, clientY: 300 });
    expect(drag.onDrop).toHaveBeenCalledWith(group);
    expect(drag.onTap).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
    expect(group).not.toHaveAttribute("data-drop-over");
    expect(isDraggingRows()).toBe(false);
  });

  it("drops nothing when released outside a place that takes it, or over one that takes another kind", () => {
    const { drag } = start();
    fireEvent.pointerMove(row, { pointerId: 1, clientX: 140, clientY: 100 });
    fireEvent.pointerMove(other, { pointerId: 1, clientX: 300, clientY: 300 });
    expect(other).not.toHaveAttribute("data-drop-over");
    fireEvent.pointerUp(other, { pointerId: 1, clientX: 300, clientY: 300 });
    expect(drag.onDrop).not.toHaveBeenCalled();
    expect(drag.onTap).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
  });

  it("does not ring a place the drag says it has nothing for", () => {
    const { drag } = start({ accepts: (place) => place.dataset.dropId !== "g-1" });
    fireEvent.pointerMove(row, { pointerId: 1, clientX: 140, clientY: 100 });
    fireEvent.pointerMove(group, { pointerId: 1, clientX: 20, clientY: 300 });
    expect(group).not.toHaveAttribute("data-drop-over");
    fireEvent.pointerUp(group, { pointerId: 1, clientX: 20, clientY: 300 });
    expect(drag.onDrop).not.toHaveBeenCalled();
  });

  it("is cancelled by Esc, which nothing else hears, and by the window losing the pointer or the keyboard", () => {
    const heard = vi.fn();
    document.body.addEventListener("keydown", heard);
    for (const cancel of [
      () => fireEvent.keyDown(document.body, { key: "Escape" }),
      () => fireEvent.pointerCancel(window, { pointerId: 1 }),
      () => fireEvent.blur(window),
    ]) {
      const { drag } = start();
      fireEvent.pointerMove(group, { pointerId: 1, clientX: 20, clientY: 300 });
      expect(group).toHaveAttribute("data-drop-over");
      cancel();
      expect(ghost()).toBeNull();
      expect(group).not.toHaveAttribute("data-drop-over");
      // The release that follows is nobody's.
      fireEvent.pointerUp(group, { pointerId: 1, clientX: 20, clientY: 300 });
      expect(drag.onDrop).not.toHaveBeenCalled();
      expect(drag.onTap).not.toHaveBeenCalled();
    }
    expect(heard).not.toHaveBeenCalled();
    document.body.removeEventListener("keydown", heard);
  });

  it("leaves Esc alone while nothing is dragged", () => {
    const heard = vi.fn();
    document.body.addEventListener("keydown", heard);
    start();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(heard).toHaveBeenCalledTimes(1);
    document.body.removeEventListener("keydown", heard);
  });

  it("swallows the click that ends a drag, and only that one", async () => {
    // The drags of the tests before have let go of their clicks.
    await new Promise((resolve) => setTimeout(resolve));
    const clicked = vi.fn();
    group.addEventListener("click", clicked);
    vi.useFakeTimers();
    start();
    fireEvent.pointerMove(group, { pointerId: 1, clientX: 20, clientY: 300 });
    fireEvent.pointerUp(group, { pointerId: 1, clientX: 20, clientY: 300 });
    fireEvent.click(group);
    expect(clicked).not.toHaveBeenCalled();
    vi.runAllTimers();
    vi.useRealTimers();
    fireEvent.click(group);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("is not for a finger, the right button or a second pointer", () => {
    for (const press of [{ pointerType: "touch" }, { button: 2 }, { isPrimary: false }]) {
      const drag = { kind: "hosts", label: "web-01", onDrop: vi.fn(), onTap: vi.fn() };
      expect(startRowDrag({ ...PRESS, ...press }, drag)).toBe(false);
      fireEvent.pointerMove(group, { pointerId: 1, clientX: 20, clientY: 300 });
      expect(ghost()).toBeNull();
    }
  });

  it("follows only the pointer that pressed", () => {
    const { drag } = start();
    fireEvent.pointerMove(group, { pointerId: 2, clientX: 20, clientY: 300 });
    expect(ghost()).toBeNull();
    fireEvent.pointerUp(group, { pointerId: 2 });
    expect(drag.onTap).not.toHaveBeenCalled();
  });
});
