import { describe, expect, it } from "vitest";
import { HOST_COLORS, colorKey, hostColor } from "./colors";

const value = (key: string) => HOST_COLORS.find((c) => c.key === key)!.value;

describe("colorKey", () => {
  it("accepts palette keys and nothing else", () => {
    expect(colorKey("blue")).toBe("blue");
    expect(colorKey("chartreuse")).toBeNull();
    expect(colorKey("")).toBeNull();
    expect(colorKey(null)).toBeNull();
    expect(colorKey(undefined)).toBeNull();
  });

  it("maps names an earlier palette used", () => {
    expect(colorKey("orange")).toBe("yellow");
    expect(colorKey("violet")).toBe("purple");
  });
});

describe("hostColor", () => {
  it("uses the chosen colour", () => {
    expect(hostColor({ id: "a", color: "teal" })).toBe(value("teal"));
    expect(hostColor({ id: "a", color: "orange" })).toBe(value("yellow"));
  });

  it("picks a palette colour from the id when none is chosen, the same one every time", () => {
    const values = HOST_COLORS.map((c) => c.value as string);
    for (const id of ["0b4f…", "host-1", "host-2", "c7e1d2a4-9f00-4b3a-8f2e-1d2c3b4a5f6e"]) {
      const picked = hostColor({ id, color: null });
      expect(values).toContain(picked);
      expect(hostColor({ id, color: "not-a-colour" })).toBe(picked);
    }
  });

  it("spreads ids over more than one colour", () => {
    const picked = new Set(Array.from({ length: 32 }, (_, i) => hostColor({ id: `host-${i}`, color: null })));
    expect(picked.size).toBeGreaterThan(1);
  });
});
