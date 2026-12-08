import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GroupRow } from "./panes";
import { Button, LayerProvider, Lamp, Meter, Segmented, Sheet, SheetFooter, Switch, ToolButton } from "./ui";

it("adds aria-keyshortcuts to the icon tooltip and keeps the button name", () => {
  const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
  const { rerender } = render(<ToolButton label="Split" aria-keyshortcuts="Meta+D" />);
  const button = screen.getByRole("button", { name: "Split" });
  expect(button).toHaveAttribute("title", "Split (⌘D)");
  expect(button).toHaveAttribute("aria-keyshortcuts", "Meta+D");
  rerender(<ToolButton label="Split" title="Split this pane" />);
  expect(button).toHaveAttribute("title", "Split this pane");
  agent.mockRestore();
});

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

describe("Sheet keys and focus", () => {
  let overlay: HTMLElement;
  let onClose: Mock<() => void>;
  let onSubmit: Mock<() => void>;

  beforeEach(() => {
    overlay = document.createElement("div");
    overlay.id = "overlay";
    document.body.append(overlay);
    onClose = vi.fn<() => void>();
    onSubmit = vi.fn<() => void>();
  });

  afterEach(() => overlay.remove());

  function Rename({ refusal = null, children }: { refusal?: string | null; children?: ReactNode }) {
    return (
      <Sheet label="Rename" refusal={refusal} onClose={onClose} onSubmit={onSubmit}>
        {children ?? (
          <>
            <p data-testid="words">Give the host a new name.</p>
            <input aria-label="Name" defaultValue="web-01" />
            <textarea aria-label="Notes" />
          </>
        )}
        <SheetFooter>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit">
            Rename
          </Button>
        </SheetFooter>
      </Sheet>
    );
  }

  it("presses the default button on Return from anywhere that has no use of its own for the key", () => {
    render(<Rename />);
    fireEvent.keyDown(screen.getByTestId("words"), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("leaves Return to a text area, a button and a field, and to whoever took it first", () => {
    render(<Rename />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Notes" }), { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Name" }), { key: "Enter" });
    const words = screen.getByTestId("words");
    words.addEventListener("keydown", (event) => event.preventDefault());
    fireEvent.keyDown(words, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits with the default button, and not with Cancel", () => {
    render(<Rename />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape from anywhere in the window, and the key goes no further", () => {
    const behind = vi.fn();
    window.addEventListener("keydown", behind);
    render(<Rename />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Name" }), { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(behind).not.toHaveBeenCalled();
    window.removeEventListener("keydown", behind);
  });

  it("leaves Escape that something before it has dealt with", () => {
    const first = (event: KeyboardEvent) => event.key === "Escape" && event.preventDefault();
    window.addEventListener("keydown", first, true);
    render(<Rename />);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    window.removeEventListener("keydown", first, true);
  });

  it("closes when the dimmed window behind it is clicked", () => {
    render(<Rename />);
    fireEvent.mouseDown(overlay.querySelector(".scrim")!);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps Tab inside: from the last stop to the first, and back with Shift", () => {
    render(<Rename />);
    const name = screen.getByRole("textbox", { name: "Name" });
    const submit = screen.getByRole("button", { name: "Rename" });
    submit.focus();
    fireEvent.keyDown(submit, { key: "Tab" });
    expect(name).toHaveFocus();
    fireEvent.keyDown(name, { key: "Tab", shiftKey: true });
    expect(submit).toHaveFocus();
    // In between, the browser moves the keyboard as usual.
    const notes = screen.getByRole("textbox", { name: "Notes" });
    notes.focus();
    expect(fireEvent.keyDown(notes, { key: "Tab" })).toBe(true);
    expect(notes).toHaveFocus();
  });

  it("puts the keyboard in the field marked for it, else the first field, else the default button", () => {
    const { unmount } = render(
      <Rename>
        <input aria-label="Name" defaultValue="web-01" />
        <input aria-label="Port" defaultValue="22" data-autofocus="select" />
      </Rename>,
    );
    const port = screen.getByRole<HTMLInputElement>("textbox", { name: "Port" });
    expect(port).toHaveFocus();
    expect([port.selectionStart, port.selectionEnd]).toEqual([0, 2]);
    unmount();

    const second = render(
      <Rename>
        <input type="checkbox" aria-label="Keep" />
        <input aria-label="Off" disabled />
        <input aria-label="Name" />
      </Rename>,
    );
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
    second.unmount();

    render(
      <Rename>
        <p>Delete web-01?</p>
      </Rename>,
    );
    expect(screen.getByRole("button", { name: "Rename" })).toHaveFocus();
  });

  it("takes no keys and no keyboard while its tab is behind another", () => {
    const behind = document.createElement("input");
    document.body.append(behind);
    behind.focus();
    render(
      <LayerProvider value={false}>
        <Rename />
      </LayerProvider>,
    );
    expect(behind).toHaveFocus();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(overlay.querySelector(".sheet-layer")).toHaveClass("hidden");
    behind.remove();
  });

  it("flinches at each new refusal, and not before", () => {
    const { rerender } = render(<Rename />);
    const sheet = screen.getByRole("dialog");
    expect(sheet).not.toHaveClass("sheet-refused");
    rerender(<Rename refusal="That name is taken." />);
    expect(sheet).toHaveClass("sheet-refused");
    sheet.classList.remove("sheet-refused");
    rerender(<Rename refusal="That name is taken." />);
    expect(sheet).not.toHaveClass("sheet-refused");
    rerender(<Rename refusal="A name cannot be empty." />);
    expect(sheet).toHaveClass("sheet-refused");
  });

  it("draws nothing without the overlay to draw in", () => {
    overlay.remove();
    render(<Rename />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
