import { afterEach, describe, expect, it } from "vitest";

import { currentOs, drawsWindowButtons, hasTray, onThisMachine, osFromAgent, showOs } from "./platform";

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";

afterEach(() => {
  delete document.documentElement.dataset.os;
});

describe("an icon outside the windows", () => {
  it("is the menu bar item on a Mac and the icon in the system tray on Windows, and nothing elsewhere", () => {
    expect(hasTray("macos")).toBe(true);
    expect(hasTray("windows")).toBe(true);
    for (const os of ["linux", "ios", "android", ""]) expect(hasTray(os)).toBe(false);
  });
});

describe("the system", () => {
  it("is what the web view's user agent says until the core has spoken", () => {
    expect(osFromAgent(WINDOWS)).toBe("windows");
    expect(osFromAgent(MAC)).toBe("macos");
    expect(osFromAgent(LINUX)).toBe("linux");
    // An iPhone's agent mentions Mac OS X too.
    expect(osFromAgent(IPHONE)).toBe("ios");
    expect(osFromAgent("")).toBe("linux");
  });

  it("is the core's word once it has one", () => {
    expect(currentOs({ capabilities: { os: "windows" } })).toBe("windows");
    expect(currentOs({ capabilities: { os: "macos" } })).toBe("macos");
  });

  it("is written on the page, where the stylesheet picks the font by it", () => {
    showOs("windows");
    expect(document.documentElement.dataset.os).toBe("windows");
    showOs("macos");
    expect(document.documentElement.dataset.os).toBe("macos");
  });
});

describe("the window's own buttons", () => {
  it("are drawn by the page only on Windows", () => {
    expect(drawsWindowButtons("windows")).toBe(true);
    expect(drawsWindowButtons("macos")).toBe(false);
    expect(drawsWindowButtons("linux")).toBe(false);
  });
});

describe("the machine in front of the user", () => {
  const texts = { mac: "this Mac", windows: "this PC", other: "this computer" };

  it("is named as its system names it", () => {
    expect(onThisMachine("macos", texts)).toBe("this Mac");
    expect(onThisMachine("windows", texts)).toBe("this PC");
    expect(onThisMachine("linux", texts)).toBe("this computer");
    expect(onThisMachine("", texts)).toBe("this computer");
  });
});

describe("on Windows the stylesheet", () => {
  // Read as styles.test.ts reads it: Vite hands a stylesheet to a test as nothing.
  const css = async () => {
    const { readFileSync } = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
      readFileSync: (path: URL, encoding: "utf8") => string;
    };
    const sheet = "../styles.css";
    return readFileSync(new URL(sheet, import.meta.url), "utf8");
  };

  it("puts Segoe UI Variable first", async () => {
    const text = await css();
    const block = /:root\[data-os="windows"\]\s*\{([^}]*)\}/.exec(text)?.[1] ?? "";
    const fonts = /--font-sans:\s*([^;]+);/.exec(block)?.[1].split(",").map((font) => font.trim().replace(/"/g, ""));
    expect(fonts?.[0]).toBe("Segoe UI Variable Text");
    expect(fonts).toContain("Segoe UI");
  });

  it("gives the window's buttons a veil of their own in each appearance", async () => {
    const text = await css();
    const values = (head: string) => {
      const start = text.indexOf(`${head} {`);
      return text.slice(start, text.indexOf("}", start));
    };
    expect(values(":root")).toMatch(/--caption-hover:\s*rgba\(255, 255, 255/);
    expect(values(':root[data-theme="light"]')).toMatch(/--caption-hover:\s*rgba\(0, 0, 0/);
    expect(values(":root")).toMatch(/--caption-close:\s*#c42b1c/);
  });
});
