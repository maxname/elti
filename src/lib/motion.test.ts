import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LONG_GROUP, closeGroup, foldingOf, groupRows, inertCopy, leaveAsGhost, openGroup, rowFrames, settle } from "./motion";

// jsdom has no animation engine: these tests lend it a pretend `animate` and
// lay rows out 28 px tall, so that what the helpers ask for can be checked.

interface FakeAnimation {
  element: Element;
  frames: Keyframe[];
  options: KeyframeAnimationOptions;
  cancel: ReturnType<typeof vi.fn>;
  finish(): void;
  finished: Promise<unknown>;
}

let animations: FakeAnimation[] = [];
const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;

function lendAnimate() {
  prototype.animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    let finish = () => {};
    const finished = new Promise((resolve) => {
      finish = () => resolve(undefined);
    });
    const animation: FakeAnimation = { element: this, frames, options, cancel: vi.fn(), finish, finished };
    animations.push(animation);
    return animation;
  };
}

function reduceMotion(on: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: on }) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  animations = [];
  lendAnimate();
  reduceMotion(false);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(28);
});

afterEach(() => {
  delete prototype.animate;
  delete (window as Partial<Window>).matchMedia;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

/** A table the way HostsView draws one: each group wrapped with its rows in a `display: contents` box, stripes at the bottom. */
function table(sizes: number[]) {
  const body = document.createElement("div");
  const headers: HTMLElement[] = [];
  sizes.forEach((size, group) => {
    const wrapper = document.createElement("div");
    wrapper.style.display = "contents";
    const header = document.createElement("div");
    header.className = "gr";
    header.textContent = `Group ${group}`;
    wrapper.append(header);
    headers.push(header);
    for (let row = 0; row < size; row++) {
      const line = document.createElement("div");
      line.className = "tr";
      line.setAttribute("role", "row");
      line.dataset.row = `${group}-${row}`;
      line.textContent = `host ${group}-${row}`;
      wrapper.append(line);
    }
    body.append(wrapper);
  });
  const filler = document.createElement("div");
  filler.className = "filler";
  body.append(filler);
  document.body.append(body);
  return { body, headers, filler };
}

describe("rowFrames", () => {
  it("brings the rows out from under the header as one block", () => {
    // Three rows of 28: the first is the last to come out from under the header.
    const first = rowFrames(0, 28, 84, false);
    expect(first[1].offset).toBeCloseTo(2 / 3);
    expect(first.map((f) => ({ ...f, offset: Math.round((f.offset as number) * 1000) / 1000 }))).toEqual([
      { offset: 0, transform: "translateY(-84px)", clipPath: "inset(28px 0 0 0)" },
      { offset: 0.667, transform: "translateY(-28px)", clipPath: "inset(28px 0 0 0)" },
      { offset: 1, transform: "translateY(0px)", clipPath: "inset(0px 0 0 0)" },
      { offset: 1, transform: "translateY(0px)", clipPath: "inset(0px 0 0 0)" },
    ]);
    // The last row leads the block: it is out by a third of the way.
    const last = rowFrames(56, 28, 84, false);
    expect(last[0]).toEqual({ offset: 0, transform: "translateY(-84px)", clipPath: "inset(28px 0 0 0)" });
    expect(last[2]).toMatchObject({ transform: "translateY(-56px)", clipPath: "inset(0px 0 0 0)" });
    expect(last[2].offset).toBeCloseTo(1 / 3);
  });

  it("folds them back the same way, run backwards", () => {
    const frames = rowFrames(28, 28, 84, true);
    [0, 1 / 3, 2 / 3, 1].forEach((offset, index) => expect(frames[index].offset).toBeCloseTo(offset));
    expect(frames[0]).toMatchObject({ transform: "translateY(0px)", clipPath: "inset(0px 0 0 0)" });
    expect(frames[3]).toMatchObject({ transform: "translateY(-84px)", clipPath: "inset(28px 0 0 0)" });
  });

  it("never clips more than the row or less than nothing", () => {
    for (const frame of rowFrames(0, 28, 28 * 5, false)) {
      const clipped = Number(/inset\(([-\d.]+)px/.exec(frame.clipPath as string)?.[1]);
      expect(clipped).toBeGreaterThanOrEqual(0);
      expect(clipped).toBeLessThanOrEqual(28);
    }
  });
});

describe("groupRows", () => {
  it("finds a group's rows through the wrapper, and everything after them", () => {
    const { headers, filler } = table([2, 3]);
    const { own, below } = groupRows(headers[0]);
    expect(own.map((row) => row.dataset.row)).toEqual(["0-0", "0-1"]);
    expect(below[0]).toBe(headers[1]);
    expect(below).toHaveLength(1 + 3 + 1);
    expect(below.at(-1)).toBe(filler);
  });

  it("stops at the next header when groups are not wrapped", () => {
    const body = document.createElement("div");
    body.innerHTML = '<div class="gr"></div><div class="tr"></div><div class="gr"></div><div class="tr"></div>';
    document.body.append(body);
    const [first, , second] = [...body.children] as HTMLElement[];
    expect(groupRows(first).own).toHaveLength(1);
    expect(groupRows(first).below[0]).toBe(second);
  });
});

describe("openGroup", () => {
  it("slides the rows out and moves what is below out of the way", () => {
    const { headers } = table([3, 2]);
    openGroup(headers[0]);
    const rows = animations.filter((a) => a.element.classList.contains("tr") && a.element.parentElement === headers[0].parentElement);
    expect(rows).toHaveLength(3);
    expect(rows[0].options).toMatchObject({ duration: 150, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
    const below = animations.filter((a) => !rows.includes(a));
    // The next group's header, its two rows and the stripes.
    expect(below).toHaveLength(4);
    expect(below[0].frames[0]).toEqual({ transform: "translateY(-84px)" });
  });

  it("opens a long group at once", () => {
    const { headers } = table([LONG_GROUP + 1]);
    openGroup(headers[0]);
    expect(animations).toHaveLength(0);
  });

  it("only fades the rows in under Reduce Motion", () => {
    reduceMotion(true);
    const { headers } = table([2, 1]);
    openGroup(headers[0]);
    expect(animations).toHaveLength(2);
    expect(animations.every((a) => a.frames.every((f) => !("transform" in f)))).toBe(true);
    expect(animations[0].options).toMatchObject({ duration: 100 });
  });

  it("does nothing where nothing animates", () => {
    delete prototype.animate;
    const { headers } = table([2]);
    expect(() => openGroup(headers[0])).not.toThrow();
  });
});

describe("closeGroup", () => {
  it("folds copies of the rows away and takes them out at the end", async () => {
    const { headers } = table([2, 1]);
    const folding = foldingOf(headers[0]);
    expect(folding?.rows).toHaveLength(2);
    // What React does: the rows go.
    for (const row of groupRows(headers[0]).own) row.remove();

    closeGroup(headers[0], folding);
    const ghosts = headers[0].parentElement!.querySelectorAll(".tr");
    expect(ghosts).toHaveLength(2);
    for (const ghost of ghosts) {
      expect(ghost).toHaveAttribute("aria-hidden", "true");
      expect(ghost).not.toHaveAttribute("role");
      expect(ghost).not.toHaveAttribute("data-row");
    }
    expect(animations.every((a) => a.options.fill === "forwards")).toBe(true);
    expect(animations.at(-1)?.frames.at(-1)).toEqual({ transform: "translateY(-56px)" });

    animations.at(-1)?.finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(headers[0].parentElement!.querySelectorAll(".tr")).toHaveLength(0);
    for (const animation of animations) expect(animation.cancel).toHaveBeenCalled();
  });

  it("closes at once under Reduce Motion and for long groups", () => {
    reduceMotion(true);
    expect(foldingOf(table([2]).headers[0])).toBeNull();
    reduceMotion(false);
    expect(foldingOf(table([LONG_GROUP + 1]).headers[0])).toBeNull();
  });

  it("is cut short by the next toggle", () => {
    const { headers } = table([2]);
    const folding = foldingOf(headers[0]);
    for (const row of groupRows(headers[0]).own) row.remove();
    closeGroup(headers[0], folding);
    settle(headers[0]);
    expect(headers[0].parentElement!.querySelectorAll(".tr")).toHaveLength(0);
  });
});

describe("leaveAsGhost", () => {
  function layer() {
    const root = document.createElement("div");
    root.id = "overlay";
    const node = document.createElement("div");
    node.className = "sheet-layer";
    node.innerHTML = '<form role="dialog" aria-modal="true" aria-label="Edit"><input id="name"><button>Save</button></form>';
    root.append(node);
    document.body.append(root);
    return { root, node };
  }

  it("leaves an inert copy in its place for a moment", async () => {
    vi.useFakeTimers();
    const { root, node } = layer();
    node.querySelector("input")!.value = "web-01";
    leaveAsGhost(node, 170);
    node.remove();
    await Promise.resolve();

    const ghost = root.querySelector(".leaving");
    expect(ghost).not.toBeNull();
    expect(ghost).toHaveAttribute("aria-hidden", "true");
    expect(ghost).toHaveAttribute("inert");
    // Nothing can mistake it for an open sheet.
    expect(root.querySelector('[role="dialog"]')).toBeNull();
    expect(root.querySelector("#name")).toBeNull();
    expect(ghost!.querySelector("input")!.value).toBe("web-01");

    vi.advanceTimersByTime(170);
    expect(root.querySelector(".leaving")).toBeNull();
  });

  it("goes under a layer that took its place in the same moment", async () => {
    const { root, node } = layer();
    leaveAsGhost(node, 170);
    // What React does when one sheet replaces another: the old one goes, then the new one is added.
    node.remove();
    const next = document.createElement("div");
    next.className = "sheet-layer";
    root.append(next);
    await Promise.resolve();
    expect(root.firstElementChild).toHaveClass("leaving");
    expect(root.lastElementChild).toBe(next);
  });

  it("keeps its place between the layers that stay", async () => {
    const { root, node } = layer();
    const below = document.createElement("div");
    root.prepend(below);
    const above = document.createElement("div");
    root.append(above);
    leaveAsGhost(node, 170);
    node.remove();
    await Promise.resolve();
    expect([...root.children].map((child) => child.className)).toEqual(["", "sheet-layer leaving", ""]);
    expect(root.children[0]).toBe(below);
    expect(root.children[2]).toBe(above);
  });

  it("leaves nothing when the layer stays, was hidden, or nothing animates", async () => {
    const { root, node } = layer();
    leaveAsGhost(node, 170);
    await Promise.resolve();
    expect(root.querySelector(".leaving")).toBeNull();

    node.classList.add("hidden");
    leaveAsGhost(node, 170);
    node.remove();
    await Promise.resolve();
    expect(root.querySelector(".leaving")).toBeNull();

    const other = layer();
    delete prototype.animate;
    leaveAsGhost(other.node, 170);
    other.node.remove();
    await Promise.resolve();
    expect(other.root.querySelector(".leaving")).toBeNull();
  });
});

describe("inertCopy", () => {
  it("keeps what a checkbox shows", () => {
    const node = document.createElement("label");
    node.innerHTML = '<input type="checkbox">';
    node.querySelector("input")!.checked = true;
    expect(inertCopy(node).querySelector("input")!.checked).toBe(true);
  });
});
