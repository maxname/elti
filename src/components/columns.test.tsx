import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useTranslation } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";

import { applyLanguageSetting } from "../lib/i18n";
import { Cell, type Column, List, Row, TableHeader } from "./panes";

// A fixed column may be wider in a language whose words need it (R2-17): the
// header and the cells under it take the same width, so they stay aligned.

const LAST: Column = { label: "hosts.columns.last", width: 138, widths: { ru: 164 }, align: "right" };
const flexOf = (element: HTMLElement) => element.style.flex;

afterEach(() => applyLanguageSetting("en"));

describe("column widths", () => {
  it("takes the width of the mockups in English", () => {
    applyLanguageSetting("en");
    render(
      <>
        <TableHeader columns={[LAST]} />
        <Cell column={LAST}>12 min ago</Cell>
      </>,
    );
    expect(flexOf(screen.getByRole("columnheader"))).toBe("0 0 138px");
    expect(flexOf(screen.getByRole("cell"))).toBe("0 0 138px");
  });

  it("takes the language's own width where it has one, header and cells alike", () => {
    applyLanguageSetting("ru");
    render(
      <>
        <TableHeader columns={[LAST]} />
        <Cell column={LAST}>12 мин назад</Cell>
      </>,
    );
    expect(screen.getByRole("columnheader")).toHaveTextContent("Последнее подключение");
    expect(flexOf(screen.getByRole("columnheader"))).toBe("0 0 164px");
    expect(flexOf(screen.getByRole("cell"))).toBe("0 0 164px");
  });

  it("falls back to the width where the language has none", () => {
    applyLanguageSetting("zh-Hans");
    render(<Cell column={LAST}>12 分钟前</Cell>);
    expect(flexOf(screen.getByRole("cell"))).toBe("0 0 138px");
  });

  it("follows a change of language while the table is open", () => {
    applyLanguageSetting("en");
    // As the rows of every table are: they render with useTranslation.
    function LastCell() {
      const { t } = useTranslation();
      return <Cell column={LAST}>{t("common.never")}</Cell>;
    }
    render(
      <>
        <TableHeader columns={[LAST]} />
        <LastCell />
      </>,
    );
    expect(flexOf(screen.getByRole("cell"))).toBe("0 0 138px");
    act(() => applyLanguageSetting("ru"));
    expect(flexOf(screen.getByRole("columnheader"))).toBe("0 0 164px");
    expect(flexOf(screen.getByRole("cell"))).toBe("0 0 164px");
    act(() => applyLanguageSetting("zh-Hans"));
    expect(flexOf(screen.getByRole("cell"))).toBe("0 0 138px");
  });

  it("marks the user's own text, which may end in an ellipsis", () => {
    render(
      <>
        <Cell column={LAST} clip>
          deploy@bastion.northwind.dev
        </Cell>
        <Cell column={LAST}>Never</Cell>
      </>,
    );
    const [address, words] = screen.getAllByRole("cell");
    expect(address).toHaveAttribute("data-clip");
    expect(words).not.toHaveAttribute("data-clip");
  });
});

describe("a header that sorts", () => {
  const NAME: Column = { label: "hosts.columns.name", flex: "1 1 170px" };
  const ADDRESS: Column = { label: "hosts.columns.address", flex: "1 1 200px" };
  const sortBy = (order: { column: "name" | "address"; direction: "ascending" | "descending" } | null) => ({
    order,
    keyOf: (column: object) => (column === NAME ? ("name" as const) : column === ADDRESS ? ("address" as const) : undefined),
    toggle: () => {},
  });

  it("is plain words without a way to sort", () => {
    render(<TableHeader columns={[NAME, ADDRESS]} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getAllByRole("columnheader").map((cell) => cell.getAttribute("aria-sort"))).toEqual([null, null]);
  });

  it("is a button named by the column, the arrow down while ascending and up while descending", () => {
    const { rerender } = render(<TableHeader columns={[NAME, ADDRESS]} sort={sortBy({ column: "name", direction: "ascending" })} />);
    const [name, address] = screen.getAllByRole("columnheader");
    expect(screen.getByRole("button", { name: "Name" })).toHaveAttribute("type", "button");
    expect(name).toHaveAttribute("aria-sort", "ascending");
    expect(name).toHaveClass("text-ink");
    expect(name.querySelector("svg")).toHaveClass("lucide-chevron-down");
    expect(address).not.toHaveAttribute("aria-sort");
    expect(address.querySelector("svg")).toBeNull();

    rerender(<TableHeader columns={[NAME, ADDRESS]} sort={sortBy({ column: "name", direction: "descending" })} />);
    expect(name).toHaveAttribute("aria-sort", "descending");
    expect(name.querySelector("svg")).toHaveClass("lucide-chevron-up");

    rerender(<TableHeader columns={[NAME, ADDRESS]} sort={sortBy(null)} />);
    expect(screen.getAllByRole("columnheader").some((cell) => cell.hasAttribute("aria-sort") || cell.querySelector("svg"))).toBe(false);
  });
});

describe("adjustable table columns", () => {
  const NAME: Column = { label: "hosts.columns.name", flex: "1 1 175px", min: 105 };
  const ADDRESS: Column = { label: "hosts.columns.address", width: 200, min: 120 };
  const last = "deploy@really-long.example.test";
  const toggle = vi.fn();

  function Adjustable({ table }: { table: string }) {
    return (
      <List
        label="Hosts"
        table={table}
        columns={[NAME, ADDRESS]}
        sort={{ order: null, keyOf: (column) => column === NAME ? "name" : undefined, toggle }}
        ids={["one"]}
        selected="one"
        onSelect={() => {}}
      >
        <Row id="one" selected onSelect={() => {}}>
          <Cell column={NAME}>Production</Cell>
          <Cell column={ADDRESS}>{last}</Cell>
        </Row>
      </List>
    );
  }

  it("resizes header and cells together without sorting and persists the setting", () => {
    const { unmount } = render(<Adjustable table="keyboard-table" />);
    const header = screen.getByRole("columnheader", { name: /Address/ });
    const grip = within(header).getByRole("separator", { name: "Resize Address column" });
    Object.defineProperty(header, "offsetWidth", { value: 200 });
    grip.focus();
    fireEvent.keyDown(grip, { key: "ArrowRight", shiftKey: true });
    expect(flexOf(header)).toBe("0 0 240px");
    expect(flexOf(screen.getByTitle(last))).toBe("0 0 240px");
    expect(grip).toHaveAttribute("aria-valuenow", "240");
    expect(toggle).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem("elti.columns.keyboard-table") ?? "{}")).toEqual({
      "hosts.columns.address": { width: 240 },
    });

    unmount();
    render(<Adjustable table="keyboard-table" />);
    expect(flexOf(screen.getByTitle(last))).toBe("0 0 240px");
  });

  it("hides and restores columns from the same keyboard menu, keeping at least one visible", () => {
    render(<Adjustable table="visibility-table" />);
    const heading = screen.getByRole("button", { name: "Name" });
    heading.focus();
    fireEvent.keyDown(heading, { key: "F10", shiftKey: true });
    const menu = screen.getByRole("menu", { name: "Columns" });
    const address = within(menu).getByRole("menuitemcheckbox", { name: "Address" });
    expect(address).toHaveAttribute("aria-checked", "true");
    fireEvent.click(address);
    expect(screen.queryByTitle(last)).toBeNull();
    expect(heading).toHaveFocus();

    fireEvent.keyDown(heading, { key: "ContextMenu" });
    expect(screen.getByRole("menuitemcheckbox", { name: "Name" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitemcheckbox", { name: "Address" })).toHaveAttribute("aria-checked", "false");
    fireEvent.click(screen.getByRole("menuitem", { name: "Reset Columns" }));
    expect(screen.getByTitle(last)).toBeInTheDocument();
    expect(localStorage.getItem("elti.columns.visibility-table")).toBeNull();
  });
});
