import { act, render, screen } from "@testing-library/react";
import { useTranslation } from "react-i18next";
import { afterEach, describe, expect, it } from "vitest";

import { applyLanguageSetting } from "../lib/i18n";
import { Cell, type Column, TableHeader } from "./panes";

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
