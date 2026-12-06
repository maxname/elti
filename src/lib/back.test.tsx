// The system's Back on a phone goes back from what is on top: the last page
// bar or sheet in the page that is on the screen.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { type ReactNode, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LayerProvider, Sheet } from "../components/ui";
import { PhoneNav } from "../views/phone/parts";
import { goBack, listenForEdgeSwipe, listenForSystemBack, useBack } from "./back";
import { applyLanguageSetting } from "./i18n";

const backButton = vi.hoisted(() => ({ handler: null as null | (() => void), unregister: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: (handler: () => void) => {
    backButton.handler = handler;
    return Promise.resolve({ unregister: backButton.unregister });
  },
}));

function Spot({ name, onBack, enabled }: { name: string; onBack(name: string): void; enabled?: boolean }) {
  const node = useRef<HTMLParagraphElement>(null);
  useBack(node, () => onBack(name), enabled);
  return <p ref={node}>{name}</p>;
}

let overlay: HTMLDivElement;
beforeEach(() => {
  applyLanguageSetting("en");
  overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
});
afterEach(() => {
  cleanup();
  overlay.remove();
  backButton.handler = null;
});

describe("Back", () => {
  it("does nothing, and says so, with nothing to go back from", () => {
    expect(goBack()).toBe(false);
  });

  it("goes back from the last thing in the page, whatever came first", () => {
    const back = vi.fn();
    function Pages({ later }: { later: boolean }) {
      return (
        <>
          <Spot name="list" onBack={back} />
          <div>{later && <Spot name="page" onBack={back} />}</div>
        </>
      );
    }
    const { rerender } = render(<Pages later={false} />);
    rerender(<Pages later />);
    expect(goBack()).toBe(true);
    expect(back).toHaveBeenLastCalledWith("page");
    rerender(<Pages later={false} />);
    goBack();
    expect(back).toHaveBeenLastCalledWith("list");

    // Mounted last, but earlier in the page: the one after it is on top.
    cleanup();
    back.mockClear();
    function Order({ first }: { first: boolean }) {
      return (
        <>
          <div>{first && <Spot name="before" onBack={back} />}</div>
          <Spot name="after" onBack={back} />
        </>
      );
    }
    const second = render(<Order first={false} />);
    second.rerender(<Order first />);
    goBack();
    expect(back).toHaveBeenLastCalledWith("after");
  });

  it("leaves out what is out of sight: a layer behind, an inert part, one turned off", () => {
    const back = vi.fn();
    render(
      <>
        <Spot name="front" onBack={back} />
        <LayerProvider value={false}>
          <Spot name="another tab" onBack={back} />
        </LayerProvider>
        <div inert>
          <Spot name="under the lock" onBack={back} />
        </div>
        <Spot name="off" onBack={back} enabled={false} />
      </>,
    );
    goBack();
    expect(back).toHaveBeenCalledExactlyOnceWith("front");
  });

  it("closes a sheet before the page under it, then goes back from the page", () => {
    const pageBack = vi.fn();
    const closed = vi.fn();
    function Page() {
      const [sheet, setSheet] = useState(true);
      return (
        <>
          <PhoneNav back="Settings" onBack={pageBack} />
          {sheet && (
            <Sheet
              label="New key"
              onClose={() => {
                closed();
                setSheet(false);
              }}
            >
              <p>the form</p>
            </Sheet>
          )}
        </>
      );
    }
    // As in the app: the sheets' #overlay after the window's content.
    render(<Page />, { container: document.body.insertBefore(document.createElement("div"), overlay) });
    expect(screen.getByRole("dialog", { name: "New key" })).toBeInTheDocument();
    act(() => void goBack());
    expect(closed).toHaveBeenCalledOnce();
    expect(pageBack).not.toHaveBeenCalled();
    act(() => void goBack());
    expect(pageBack).toHaveBeenCalledOnce();
  });

  it("asks before a sheet with a change in it closes, Keep editing first, and closes after Discard", () => {
    const closed = vi.fn();
    function Form() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <PhoneNav back="Hosts" onBack={vi.fn()} />
          {open && (
            <Sheet
              label="New host"
              onClose={() => {
                closed();
                setOpen(false);
              }}
            >
              <input aria-label="Address" defaultValue="" />
              <input type="search" aria-label="Find" defaultValue="" />
            </Sheet>
          )}
        </>
      );
    }
    render(<Form />, { container: document.body.insertBefore(document.createElement("div"), overlay) });
    // A search is not an edit.
    fireEvent.change(screen.getByLabelText("Find"), { target: { value: "web" } });
    fireEvent.input(screen.getByLabelText("Find"));
    act(() => void goBack());
    expect(closed).toHaveBeenCalledOnce();

    cleanup();
    closed.mockClear();
    render(<Form />, { container: document.body.insertBefore(document.createElement("div"), overlay) });
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "10.0.4.30" } });
    act(() => void goBack());
    const question = screen.getByRole("dialog", { name: "Discard changes?" });
    expect(within(question).getByRole("button", { name: /Keep editing/ })).toHaveFocus();
    expect(closed).not.toHaveBeenCalled();
    // Back again is Keep editing: the question goes, the form stays as it was.
    act(() => void goBack());
    expect(screen.queryByRole("dialog", { name: "Discard changes?" })).toBeNull();
    expect(closed).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Address")).toHaveValue("10.0.4.30");
    act(() => void goBack());
    fireEvent.click(within(screen.getByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    expect(closed).toHaveBeenCalledOnce();
  });

  it("runs the latest handler a page was drawn with", () => {
    const seen: string[] = [];
    function Page({ word }: { word: string }) {
      return <PhoneNav back="Hosts" onBack={() => seen.push(word)} />;
    }
    const { rerender } = render(<Page word="first" />);
    rerender(<Page word="second" />);
    goBack();
    expect(seen).toEqual(["second"]);
  });
});

function touch(type: string, x: number, y: number, target: EventTarget = window) {
  const point = { identifier: 1, clientX: x, clientY: y, target };
  fireEvent(
    target as Element,
    Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      touches: type === "touchend" ? [] : [point],
      changedTouches: [point],
    }),
  );
}

describe("the edge swipe on an iPhone", () => {
  it("goes back on a swipe in from the left edge, and not on one that starts further in or goes up", () => {
    const back = vi.fn();
    const stop = listenForEdgeSwipe(window, back);
    touch("touchstart", 6, 300);
    touch("touchend", 120, 320);
    expect(back).toHaveBeenCalledOnce();

    touch("touchstart", 80, 300);
    touch("touchend", 240, 300);
    touch("touchstart", 6, 300);
    touch("touchend", 90, 420);
    touch("touchstart", 6, 300);
    touch("touchend", 40, 300);
    expect(back).toHaveBeenCalledOnce();

    stop();
    touch("touchstart", 6, 300);
    touch("touchend", 120, 300);
    expect(back).toHaveBeenCalledOnce();
  });

  it("keeps the swipe from what is under it", () => {
    const under = vi.fn();
    function Header({ children }: { children: ReactNode }) {
      return <header onTouchEnd={under}>{children}</header>;
    }
    render(<Header>web-01</Header>);
    const header = screen.getByText("web-01");
    const back = vi.fn();
    const stop = listenForEdgeSwipe(window, back);
    touch("touchstart", 4, 40, header);
    touch("touchend", 140, 44, header);
    expect(back).toHaveBeenCalledOnce();
    expect(under).not.toHaveBeenCalled();
    touch("touchstart", 200, 40, header);
    touch("touchend", 90, 44, header);
    expect(under).toHaveBeenCalledOnce();
    stop();
  });
});

describe("the system's Back", () => {
  it("is Android's button: back from what is on top, else what the shell does at its root", async () => {
    const back = vi.fn();
    const atRoot = vi.fn();
    const stop = listenForSystemBack("android", atRoot);
    await act(() => Promise.resolve());
    expect(backButton.handler).not.toBeNull();
    const { unmount } = render(<Spot name="page" onBack={back} />);
    backButton.handler?.();
    expect(back).toHaveBeenCalledOnce();
    expect(atRoot).not.toHaveBeenCalled();
    unmount();
    backButton.handler?.();
    expect(atRoot).toHaveBeenCalledOnce();
    stop();
    expect(backButton.unregister).toHaveBeenCalled();
  });

  it("is not taken over on a desktop", () => {
    listenForSystemBack("macos", vi.fn())();
    expect(backButton.handler).toBeNull();
  });
});
