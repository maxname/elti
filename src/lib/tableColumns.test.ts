import { afterEach, describe, expect, it } from "vitest";

import { MAX_COLUMN_WIDTH, clampColumnWidth, columnFloor, readColumnPreferences, widthForKey, writeColumnPreferences } from "./tableColumns";

afterEach(() => localStorage.clear());

describe("table column widths", () => {
  it("only reserves the minimum for flexible columns, and the full width for fixed ones", () => {
    expect(columnFloor(undefined, undefined, 120)).toBe(120);
    expect(columnFloor(164, undefined, 80)).toBe(164);
    expect(columnFloor(52, undefined, 80)).toBe(80);
    expect(columnFloor(undefined, 207.8, 120)).toBe(208);
  });

  it("keeps measured, saved, and keyboard widths within the same bounds", () => {
    expect(clampColumnWidth(20, 100)).toBe(100);
    expect(clampColumnWidth(4_000, 100)).toBe(MAX_COLUMN_WIDTH);
    expect(widthForKey("ArrowLeft", 104, 100, false)).toBe(100);
    expect(widthForKey("ArrowRight", 200, 100, true)).toBe(240);
    expect(widthForKey("ArrowRight", MAX_COLUMN_WIDTH, 100, false)).toBe(MAX_COLUMN_WIDTH);
    expect(widthForKey("Home", 200, 100, false)).toBe(100);
    expect(widthForKey("End", 200, 100, false)).toBe(MAX_COLUMN_WIDTH);
    expect(widthForKey("ArrowDown", 200, 100, false)).toBeUndefined();
  });

  it("loads separate width and visibility settings for each table", () => {
    writeColumnPreferences("hosts", { address: { width: 240 }, tags: { hidden: true } });
    expect(readColumnPreferences("hosts")).toEqual({
      address: { width: 240, hidden: false },
      tags: { hidden: true },
    });
    expect(readColumnPreferences("snippets")).toEqual({});
    writeColumnPreferences("hosts", {});
    expect(localStorage.getItem("elti.columns.hosts")).toBeNull();
  });

  it("ignores damaged records and keeps valid fields in a partially readable record", () => {
    localStorage.setItem("elti.columns.hosts", "{");
    expect(readColumnPreferences("hosts")).toEqual({});
    localStorage.setItem("elti.columns.hosts", '{"bad":null,"address":{"hidden":true,"width":"wide"}}');
    expect(readColumnPreferences("hosts")).toEqual({ address: { hidden: true } });
  });
});
