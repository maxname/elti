import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useStore } from "../lib/store";
import { Inspector, useInspector } from "./panes";

// The inspector slides when it is shown or hidden, and only then: not when its
// section opens or closes around it. jsdom does not animate, so `animate` is
// lent a stand-in that records what it was asked.

interface FakeAnimation {
  element: HTMLElement;
  frames: Keyframe[];
  finish(): void;
}
let animations: FakeAnimation[] = [];
const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;

beforeEach(() => {
  animations = [];
  prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
    let finish = () => {};
    const finished = new Promise((resolve) => {
      finish = () => resolve(undefined);
    });
    const animation = { element: this, frames, finish, finished, cancel: vi.fn() };
    animations.push(animation);
    return animation;
  };
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  useStore.setState({ inspectorOpen: true, sidebarOpen: true });
});

afterEach(async () => {
  for (const animation of animations) animation.finish();
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  delete prototype.animate;
  delete (window as Partial<Window>).matchMedia;
});

/** A vault section the way the views lay one out: the list, then the inspector while it is open. */
function Section() {
  const inspector = useInspector();
  return (
    <div data-testid="panes" className="flex">
      <main>
        <button type="button" onClick={inspector.toggle}>
          Details
        </button>
      </main>
      {inspector.open && <Inspector label="Details of web-01">web-01</Inspector>}
    </div>
  );
}

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

describe("Inspector", () => {
  it("is simply there when its section opens, and simply gone when it closes", async () => {
    const { unmount } = render(<Section />);
    expect(screen.getByRole("complementary", { name: "Details of web-01" })).toBeInTheDocument();
    expect(animations).toHaveLength(0);
    unmount();
    await flush();
    expect(animations).toHaveLength(0);
    expect(document.querySelector(".leaving")).toBeNull();
  });

  it("slides out to the right when hidden, and back in when shown", async () => {
    render(<Section />);
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    await flush();
    const copy = screen.getByTestId("panes").querySelector(".leaving");
    expect(copy).not.toBeNull();
    expect(animations[0].element).toBe(copy);
    expect(animations[0].frames).toEqual([{ marginRight: "0px" }, { marginRight: "-300px" }]);

    animations[0].finish();
    await flush();
    expect(screen.getByTestId("panes").querySelector(".leaving")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    const inspector = screen.getByRole("complementary", { name: "Details of web-01" });
    expect(animations[1].element).toBe(inspector);
    expect(animations[1].frames).toEqual([{ marginRight: "-300px" }, { marginRight: "0px" }]);
  });

  it("steps aside, sliding, when the window gets too narrow for it", async () => {
    render(<Section />);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(screen.queryByRole("complementary")).toBeNull();
    await flush();
    expect(animations).toHaveLength(1);
    expect(animations[0].frames).toEqual([{ marginRight: "0px" }, { marginRight: "-300px" }]);
  });
});
