import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PANE_MS, clearToggled, isToggled, markToggled, onPanesSettled, panesMoving, slideIn, slideOut, travelTime } from "./paneMotion";

// jsdom has no animation engine: these tests lend it a pretend `animate`
// whose animations finish when told to, and lay panes out 300 px wide.

interface FakeAnimation {
  element: HTMLElement;
  frames: Keyframe[];
  options: KeyframeAnimationOptions;
  cancel: ReturnType<typeof vi.fn>;
  finish(): void;
  finished: Promise<unknown>;
}

let animations: FakeAnimation[] = [];
const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;

function reduceMotion(on: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: on }) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  animations = [];
  prototype.animate = function (this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
    let finish = () => {};
    const finished = new Promise((resolve) => {
      finish = () => resolve(undefined);
    });
    const animation: FakeAnimation = { element: this, frames, options, cancel: vi.fn(), finish, finished };
    animations.push(animation);
    return animation;
  };
  reduceMotion(false);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
});

afterEach(async () => {
  // Whatever is still moving comes to rest, so that no test leaves the next one waiting.
  for (const animation of animations) animation.finish();
  await flush();
  delete prototype.animate;
  delete (window as Partial<Window>).matchMedia;
  document.body.innerHTML = "";
});

/** Lets queued microtasks and settled promises run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A list with an inspector beside it, the way a vault section lays them out. */
function panes() {
  const row = document.createElement("div");
  const list = document.createElement("main");
  const inspector = document.createElement("aside");
  inspector.setAttribute("aria-label", "Details of web-01");
  inspector.innerHTML = '<div class="scroller"><h2 id="title">web-01</h2><button>Connect</button></div>';
  row.append(list, inspector);
  document.body.append(row);
  return { row, inspector };
}

describe("travelTime", () => {
  it("takes the full 240 ms for the whole way and less for part of it", () => {
    expect(travelTime(300, 300)).toBe(PANE_MS);
    expect(travelTime(150, 300)).toBe(120);
    expect(travelTime(0, 300)).toBe(0);
    expect(travelTime(400, 300)).toBe(PANE_MS);
    expect(travelTime(100, 0)).toBe(0);
  });
});

describe("toggles", () => {
  it("are marked for the commit that shows or hides the pane, then cleared", () => {
    expect(isToggled("inspector")).toBe(false);
    markToggled("inspector");
    expect(isToggled("inspector")).toBe(true);
    expect(isToggled("sidebar")).toBe(false);
    clearToggled("inspector");
    expect(isToggled("inspector")).toBe(false);
  });
});

describe("slideIn", () => {
  it("brings the pane in from its edge in 240 ms on the travel curve", async () => {
    const { inspector } = panes();
    const settled = vi.fn();
    const off = onPanesSettled(settled);
    slideIn(inspector, "inspector", "right");

    expect(animations).toHaveLength(1);
    expect(animations[0].frames).toEqual([{ marginRight: "-300px" }, { marginRight: "0px" }]);
    expect(animations[0].options).toMatchObject({ duration: 240, easing: "cubic-bezier(0.45, 0, 0.25, 1)" });
    expect(panesMoving()).toBe(true);
    expect(settled).not.toHaveBeenCalled();

    animations[0].finish();
    await flush();
    expect(panesMoving()).toBe(false);
    expect(settled).toHaveBeenCalledTimes(1);
    off();
  });

  it("comes from the left for the sidebar", () => {
    const { inspector } = panes();
    slideIn(inspector, "sidebar", "left");
    expect(animations[0].frames).toEqual([{ marginLeft: "-300px" }, { marginLeft: "0px" }]);
  });

  it("only fades in under Reduce Motion, and leaves the terminal free to fit at once", () => {
    reduceMotion(true);
    const { inspector } = panes();
    slideIn(inspector, "inspector", "right");
    expect(animations).toHaveLength(1);
    expect(animations[0].frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(animations[0].options).toMatchObject({ duration: 100, easing: "linear" });
    expect(panesMoving()).toBe(false);
  });

  it("does nothing where nothing animates", () => {
    delete prototype.animate;
    const { inspector } = panes();
    slideIn(inspector, "inspector", "right");
    expect(panesMoving()).toBe(false);
  });
});

describe("slideOut", () => {
  it("leaves an inert copy that travels out past the edge, then goes", async () => {
    const { row, inspector } = panes();
    const settled = vi.fn();
    const off = onPanesSettled(settled);
    inspector.querySelector(".scroller")!.scrollTop = 40;
    // An inspector scrolls itself.
    inspector.scrollTop = 120;
    slideOut(inspector, "inspector", "right");
    inspector.remove();
    await Promise.resolve();

    const copy = row.querySelector<HTMLElement>(".leaving");
    expect(copy).not.toBeNull();
    expect(copy).toHaveAttribute("inert");
    expect(copy).toHaveAttribute("aria-hidden", "true");
    expect(copy!.querySelector("#title")).toBeNull();
    // Where the pane was: after the list.
    expect(row.lastElementChild).toBe(copy);
    expect(copy!.querySelector(".scroller")!.scrollTop).toBe(40);
    expect(copy!.scrollTop).toBe(120);
    expect(animations[0].element).toBe(copy);
    expect(animations[0].frames).toEqual([{ marginRight: "0px" }, { marginRight: "-300px" }]);
    expect(animations[0].options).toMatchObject({ duration: 240, fill: "forwards" });
    expect(panesMoving()).toBe(true);

    animations[0].finish();
    await flush();
    expect(row.querySelector(".leaving")).toBeNull();
    expect(panesMoving()).toBe(false);
    expect(settled).toHaveBeenCalledTimes(1);
    off();
  });

  it("keeps its own place when something else arrives beside it in the same moment", async () => {
    const { row, inspector } = panes();
    slideOut(inspector, "inspector", "right");
    inspector.remove();
    const other = document.createElement("section");
    row.append(other);
    await Promise.resolve();
    expect([...row.children].map((child) => child.tagName)).toEqual(["MAIN", "ASIDE", "SECTION"]);
    expect(row.children[1]).toHaveClass("leaving");
  });

  it("turns round where it got to when shown again on its way out", async () => {
    const { row, inspector } = panes();
    slideOut(inspector, "inspector", "right");
    inspector.remove();
    await Promise.resolve();
    const copy = row.querySelector<HTMLElement>(".leaving")!;
    // A third of the way out.
    copy.style.marginRight = "-100px";

    const again = document.createElement("aside");
    row.append(again);
    slideIn(again, "inspector", "right");
    expect(row.querySelector(".leaving")).toBeNull();
    const back = animations[animations.length - 1];
    expect(back.element).toBe(again);
    expect(back.frames).toEqual([{ marginRight: "-100px" }, { marginRight: "0px" }]);
    expect(back.options.duration).toBe(80);
  });

  it("does not come to rest for a moment when it turns round", async () => {
    const { row, inspector } = panes();
    slideOut(inspector, "inspector", "right");
    inspector.remove();
    await Promise.resolve();
    row.querySelector<HTMLElement>(".leaving")!.style.marginRight = "-100px";
    const settled = vi.fn();
    const off = onPanesSettled(settled);

    const again = document.createElement("aside");
    row.append(again);
    slideIn(again, "inspector", "right");
    await flush();
    expect(settled).not.toHaveBeenCalled();
    expect(panesMoving()).toBe(true);

    animations[animations.length - 1].finish();
    await flush();
    expect(settled).toHaveBeenCalledTimes(1);
    off();
  });

  it("goes back from where it got to when hidden on its way in", async () => {
    const { row, inspector } = panes();
    inspector.style.marginRight = "-200px";
    slideOut(inspector, "inspector", "right");
    inspector.remove();
    await Promise.resolve();
    expect(row.querySelector(".leaving")).not.toBeNull();
    expect(animations[0].frames).toEqual([{ marginRight: "-200px" }, { marginRight: "-300px" }]);
    expect(animations[0].options.duration).toBe(80);
  });

  it("fades where it is under Reduce Motion", async () => {
    reduceMotion(true);
    const { row, inspector } = panes();
    slideOut(inspector, "inspector", "right");
    inspector.remove();
    await Promise.resolve();
    expect(row.querySelector(".leaving")).not.toBeNull();
    expect(animations[0].frames).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(animations[0].options).toMatchObject({ duration: 100, easing: "linear" });
  });

  it("leaves nothing when the pane stays, goes with its screen, or nothing animates", async () => {
    const first = panes();
    slideOut(first.inspector, "inspector", "right");
    await Promise.resolve();
    expect(first.row.querySelector(".leaving")).toBeNull();

    const second = panes();
    slideOut(second.inspector, "inspector", "right");
    second.row.remove();
    await Promise.resolve();
    expect(second.row.querySelector(".leaving")).toBeNull();

    const third = panes();
    delete prototype.animate;
    slideOut(third.inspector, "inspector", "right");
    third.inspector.remove();
    await Promise.resolve();
    expect(third.row.querySelector(".leaving")).toBeNull();
    expect(panesMoving()).toBe(false);
  });
});
