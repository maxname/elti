import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GroupRow } from "./panes";
import { Lamp, Meter, Segmented, Sheet, Switch } from "./ui";

describe("Segmented", () => {
  const options = [
    { value: "list", label: "List" },
    { value: "grid", label: "Grid" },
  ] as const;

  it("is a radio group with the current value checked", () => {
    render(<Segmented label="View" value="grid" onChange={() => {}} options={[...options]} />);
    expect(screen.getByRole("radiogroup", { name: "View" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Grid" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "List" })).toHaveAttribute("aria-checked", "false");
  });

  it("reports the option that was clicked", () => {
    const onChange = vi.fn();
    render(<Segmented label="View" value="grid" onChange={onChange} options={[...options]} />);
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(onChange).toHaveBeenCalledWith("list");
  });
});

describe("Switch", () => {
  it("flips its state when clicked", () => {
    const onChange = vi.fn();
    render(<Switch label="Tunnel" on={false} onChange={onChange} />);
    const control = screen.getByRole("switch", { name: "Tunnel" });
    expect(control).toHaveAttribute("aria-checked", "false");
    fireEvent.click(control);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe("Segmented thumb", () => {
  const options = [
    { value: "local", label: "Local" },
    { value: "remote", label: "Remote" },
    { value: "dynamic", label: "Dynamic" },
  ];

  it("sits under the chosen segment and follows the choice", () => {
    // jsdom does no layout: every segment is 86 px wide, one after another.
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(86);
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
      const index = [...(this.parentElement?.querySelectorAll("button") ?? [])].indexOf(this as HTMLButtonElement);
      return 1 + Math.max(0, index) * 86;
    });
    const { container, rerender } = render(<Segmented label="Kind" value="local" onChange={() => {}} options={options} />);
    const thumb = container.querySelector<HTMLElement>(".seg-thumb")!;
    expect(thumb).toHaveAttribute("aria-hidden", "true");
    expect(thumb.style.transform).toBe("translateX(1px)");
    expect(thumb.style.width).toBe("86px");
    // The first placement does not slide; the ones after it do.
    expect(thumb.style.transition).toBe("");

    rerender(<Segmented label="Kind" value="dynamic" onChange={() => {}} options={options} />);
    expect(thumb.style.transform).toBe("translateX(173px)");
    // The thumb is not one of the choices.
    expect(screen.getAllByRole("radio")).toHaveLength(3);
  });

  it("hides when nothing is chosen", () => {
    const { container } = render(<Segmented label="Kind" value="none" onChange={() => {}} options={options} />);
    expect(container.querySelector<HTMLElement>(".seg-thumb")!.style.visibility).toBe("hidden");
  });
});

describe("Lamp", () => {
  it("pulses once for each new trouble, not for the one it was drawn with", () => {
    const { container, rerender } = render(<Lamp tone="bad" pulse={1} />);
    const lamp = container.querySelector(".lamp")!;
    expect(lamp).not.toHaveClass("lamp-pulse");
    rerender(<Lamp tone="good" pulse={1} />);
    expect(lamp).not.toHaveClass("lamp-pulse");
    rerender(<Lamp tone="bad" pulse={2} />);
    expect(lamp).toHaveClass("lamp-pulse");
  });

  it("stays still without a pulse", () => {
    const { container, rerender } = render(<Lamp tone="good" />);
    rerender(<Lamp tone="bad" pulse={null} />);
    expect(container.querySelector(".lamp")).not.toHaveClass("lamp-pulse");
  });
});

describe("Meter", () => {
  it("follows a known amount", () => {
    render(<Meter label="orders.csv" value={0.654} />);
    const bar = screen.getByRole("progressbar", { name: "orders.csv" });
    expect(bar).toHaveAttribute("aria-valuenow", "65");
    expect(bar).not.toHaveClass("meter-sweep");
    expect(bar.querySelector("span")!.style.width).toBe("65%");
  });

  it("sweeps when there is no end in sight", () => {
    render(<Meter label="Checking the host key" />);
    const bar = screen.getByRole("progressbar");
    expect(bar).toHaveClass("meter-sweep");
    expect(bar).not.toHaveAttribute("aria-valuenow");
  });

  it("keeps out-of-range values on the bar and greys finished work", () => {
    render(<Meter label="done" value={1.7} state="done" />);
    const bar = screen.getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "100");
    expect(bar).toHaveClass("meter-done");
  });
});

describe("Sheet leaving", () => {
  const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;
  let overlay: HTMLElement;

  beforeEach(() => {
    overlay = document.createElement("div");
    overlay.id = "overlay";
    document.body.append(overlay);
    // Pretend the engine animates, so that the sheet leaves a copy behind.
    prototype.animate = vi.fn();
  });

  afterEach(() => {
    delete prototype.animate;
    overlay.remove();
    vi.useRealTimers();
  });

  it("is gone at once, gives the keys back and leaves only an inert copy", async () => {
    vi.useFakeTimers();
    const behind = document.createElement("input");
    document.body.append(behind);
    behind.focus();

    function Host({ open }: { open: boolean }) {
      return open ? (
        <Sheet label="Rename" onClose={() => {}}>
          <input aria-label="Name" defaultValue="web-01" />
        </Sheet>
      ) : null;
    }
    const { rerender } = render(<Host open />);
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();

    rerender(<Host open={false} />);
    await act(async () => {});
    // The real sheet is gone: nothing finds a dialog, and the keyboard is back.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector('[role="dialog"][aria-modal]')).toBeNull();
    expect(behind).toHaveFocus();
    // What is typed now goes where the keyboard is.
    fireEvent.change(behind, { target: { value: "ls" } });
    expect(behind.value).toBe("ls");

    const ghost = overlay.querySelector(".leaving");
    expect(ghost).toHaveClass("sheet-layer");
    expect(ghost).toHaveAttribute("inert");
    act(() => {
      vi.advanceTimersByTime(170);
    });
    expect(overlay.querySelector(".leaving")).toBeNull();
    behind.remove();
  });
});

describe("GroupRow", () => {
  it("turns its triangle and says whether it is open", () => {
    const onToggle = vi.fn();
    const { container, rerender } = render(<GroupRow name="Production" count={3} open onToggle={onToggle} />);
    const button = screen.getByRole("button", { name: /Production/ });
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(".gr-tri")).not.toHaveClass("gr-tri-closed");
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledOnce();
    rerender(<GroupRow name="Production" count={3} open={false} onToggle={onToggle} />);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".gr-tri")).toHaveClass("gr-tri-closed");
  });
});

describe("GroupRow movement", () => {
  const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;

  beforeEach(() => {
    prototype.animate = vi.fn(() => ({ cancel: vi.fn(), finished: new Promise(() => {}) }));
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(28);
  });

  afterEach(() => {
    delete prototype.animate;
    vi.useRealTimers();
  });

  function Table({ open, onToggle }: { open: boolean; onToggle(): void }) {
    return (
      <div>
        <div style={{ display: "contents" }}>
          <GroupRow name="Production" count={2} open={open} onToggle={onToggle} />
          {open && (
            <>
              <div className="tr">bastion</div>
              <div className="tr">web-01</div>
            </>
          )}
        </div>
      </div>
    );
  }

  it("moves when its own button closes it", () => {
    const { rerender } = render(<Table open onToggle={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /Production/ }));
    rerender(<Table open={false} onToggle={() => {}} />);
    expect(prototype.animate).toHaveBeenCalled();
  });

  it("does not move later for a click its parent ignored", () => {
    vi.useFakeTimers();
    const { rerender } = render(<Table open onToggle={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /Production/ }));
    act(() => {
      vi.runAllTimers();
    });
    // Closed from somewhere else (a search, say): at once.
    rerender(<Table open={false} onToggle={() => {}} />);
    expect(prototype.animate).not.toHaveBeenCalled();
  });
});
