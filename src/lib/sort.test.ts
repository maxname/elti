import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { applyLanguageSetting } from "./i18n";
import { type SortOrder, compareValues, forgetSortOrders, nextOrder, sortRows, useTableSort } from "./sort";

afterEach(() => applyLanguageSetting("en"));

const asc = <K extends string>(column: K): SortOrder<K> => ({ column, direction: "ascending" });
const desc = <K extends string>(column: K): SortOrder<K> => ({ column, direction: "descending" });

describe("compareValues", () => {
  const order = (values: string[], at = "en-GB") => [...values].sort((a, b) => compareValues(a, b, at));

  it("reads the numbers in names as numbers", () => {
    expect(order(["web-10", "web-2", "web-01", "web-1"])).toEqual(["web-01", "web-1", "web-2", "web-10"]);
    expect(order(["node10.example.net", "node9.example.net"])).toEqual(["node9.example.net", "node10.example.net"]);
  });

  it("does not let case decide before the letters do", () => {
    expect(order(["beta", "Alpha", "alpha2", "Gamma"])).toEqual(["Alpha", "alpha2", "beta", "Gamma"]);
  });

  it("puts Russian words in the Russian order, ё among е, Cyrillic before Latin", () => {
    expect(order(["жук", "ёж", "елка", "server", "сервер"], "ru-RU")).toEqual(["ёж", "елка", "жук", "сервер", "server"]);
    // In English the Latin letters come first.
    expect(order(["сервер", "server"], "en-GB")).toEqual(["server", "сервер"]);
  });

  it("puts Chinese by pinyin, not by code point", () => {
    // běi, guǎng, shàng; by code point 上 would come first.
    expect(order(["上海", "北京", "广州"], "zh-CN")).toEqual(["北京", "广州", "上海"]);
  });

  it("compares sizes and times as numbers, not as text", () => {
    const sizes = [1_048_576, 999, 10_240, 2];
    expect([...sizes].sort((a, b) => compareValues(a, b))).toEqual([2, 999, 10_240, 1_048_576]);
    const days = [Date.UTC(2026, 11, 5), Date.UTC(2025, 0, 31), Date.UTC(2026, 1, 1)];
    expect([...days].sort((a, b) => compareValues(a, b))).toEqual([Date.UTC(2025, 0, 31), Date.UTC(2026, 1, 1), Date.UTC(2026, 11, 5)]);
  });

  it("puts nothing after everything", () => {
    expect([null, 3, "", 1].sort((a, b) => compareValues(a, b))).toEqual([1, 3, null, ""]);
    expect(compareValues(undefined, "a")).toBeGreaterThan(0);
    expect(compareValues(Number.NaN, 0)).toBeGreaterThan(0);
  });

  it("compares lists item by item", () => {
    expect(compareValues(["db", 22], ["db", 2222])).toBeLessThan(0);
    expect(compareValues(["db", 22], ["api", 2222])).toBeGreaterThan(0);
    expect(compareValues([0], [1, "x"])).toBeLessThan(0);
  });
});

describe("sortRows", () => {
  type Row = { name: string; size: number | null; at: number };
  const rows: Row[] = [
    { name: "web-10", size: 300, at: 1 },
    { name: "web-2", size: null, at: 2 },
    { name: "db", size: 20, at: 3 },
    { name: "api", size: 300, at: 4 },
  ];
  const keys = { name: (r: Row) => r.name, size: (r: Row) => r.size };
  const names = (list: Row[]) => list.map((r) => r.name);

  it("keeps the rows as they came without an order", () => {
    expect(names(sortRows(rows, null, keys))).toEqual(["web-10", "web-2", "db", "api"]);
  });

  it("sorts up and down", () => {
    expect(names(sortRows(rows, asc("name"), keys))).toEqual(["api", "db", "web-2", "web-10"]);
    expect(names(sortRows(rows, desc("name"), keys))).toEqual(["web-10", "web-2", "db", "api"]);
  });

  it("keeps what has no value last both ways", () => {
    expect(names(sortRows(rows, asc("size"), keys))).toEqual(["db", "web-10", "api", "web-2"]);
    expect(names(sortRows(rows, desc("size"), keys)).at(-1)).toBe("web-2");
  });

  it("orders rows alike in the column by the table's own order", () => {
    // web-10 and api are both 300 bytes: by name, as the table is by default.
    expect(names(sortRows(rows, asc("size"), keys, asc("name")))).toEqual(["db", "api", "web-10", "web-2"]);
    expect(names(sortRows(rows, desc("size"), keys, asc("name")))).toEqual(["api", "web-10", "db", "web-2"]);
    // Without one, they keep the order they came in.
    expect(names(sortRows(rows, desc("size"), keys))).toEqual(["web-10", "api", "db", "web-2"]);
  });

  it("follows the language spoken", () => {
    const words = [{ name: "server", size: 0, at: 0 }, { name: "сервер", size: 0, at: 0 }];
    applyLanguageSetting("ru");
    expect(names(sortRows(words, asc("name"), keys))).toEqual(["сервер", "server"]);
    applyLanguageSetting("en");
    expect(names(sortRows(words, asc("name"), keys))).toEqual(["server", "сервер"]);
  });
});

describe("nextOrder", () => {
  it("goes ascending, descending, then back to the table's own order", () => {
    let order = nextOrder<string>(null, "name", null);
    expect(order).toEqual(asc("name"));
    order = nextOrder(order, "name", null);
    expect(order).toEqual(desc("name"));
    expect(nextOrder(order, "name", null)).toBeNull();
  });

  it("starts ascending on another column", () => {
    expect(nextOrder(desc("name"), "size", null)).toEqual(asc("size"));
  });

  it("goes back to the table's own order where it has one", () => {
    expect(nextOrder(desc("size"), "size", asc("name"))).toEqual(asc("name"));
    // By name already: the click turns it around, the next turns it back.
    expect(nextOrder(asc("name"), "name", asc("name"))).toEqual(desc("name"));
    expect(nextOrder(desc("name"), "name", asc("name"))).toEqual(asc("name"));
  });
});

describe("useTableSort", () => {
  const COLUMNS = { name: {}, size: {}, kind: {} };
  const SORTABLE = ["name", "size"] as ("name" | "size" | "kind")[];

  it("keeps the order for the table", () => {
    const first = renderHook(() => useTableSort("test", COLUMNS, SORTABLE));
    expect(first.result.current.order).toBeNull();
    act(() => first.result.current.toggle("size"));
    expect(first.result.current.order).toEqual(asc("size"));
    expect(JSON.parse(localStorage.getItem("elti.sort.test")!)).toEqual(asc("size"));
    first.unmount();

    // Read again, as in a window opened later.
    forgetSortOrders();
    const again = renderHook(() => useTableSort("test", COLUMNS, SORTABLE));
    expect(again.result.current.order).toEqual(asc("size"));
    act(() => again.result.current.toggle("size"));
    act(() => again.result.current.toggle("size"));
    expect(again.result.current.order).toBeNull();
    expect(localStorage.getItem("elti.sort.test")).toBeNull();
  });

  it("is shared by every copy of the table, and only that table", () => {
    const one = renderHook(() => useTableSort("shared", COLUMNS, SORTABLE));
    const two = renderHook(() => useTableSort("shared", COLUMNS, SORTABLE));
    const other = renderHook(() => useTableSort("other", COLUMNS, SORTABLE));
    act(() => one.result.current.toggle("name"));
    expect(two.result.current.order).toEqual(asc("name"));
    expect(other.result.current.order).toBeNull();
  });

  it("does not keep the table's own order as a choice", () => {
    const { result } = renderHook(() => useTableSort("own", COLUMNS, SORTABLE, asc("name")));
    expect(result.current.order).toEqual(asc("name"));
    act(() => result.current.toggle("name"));
    act(() => result.current.toggle("name"));
    expect(result.current.order).toEqual(asc("name"));
    expect(localStorage.getItem("elti.sort.own")).toBeNull();
  });

  it("ignores a kept column the table cannot be sorted by, and storage it cannot read", () => {
    localStorage.setItem("elti.sort.stale", JSON.stringify(asc("kind")));
    localStorage.setItem("elti.sort.broken", "{");
    expect(renderHook(() => useTableSort("stale", COLUMNS, SORTABLE, asc("name"))).result.current.order).toEqual(asc("name"));
    expect(renderHook(() => useTableSort("broken", COLUMNS, SORTABLE)).result.current.order).toBeNull();
  });

  it("knows a column by its object, and only the sortable ones", () => {
    const { result } = renderHook(() => useTableSort("keys", COLUMNS, SORTABLE));
    expect(result.current.keyOf(COLUMNS.size)).toBe("size");
    expect(result.current.keyOf(COLUMNS.kind)).toBeUndefined();
    expect(result.current.keyOf({})).toBeUndefined();
  });
});
