// WebGL draws a screen only where it draws right: a context can be made, its
// renderer is a GPU's and not a software one, and it has not been lost on
// this device lately. Otherwise the browser's own text; the hidden setting
// forces one or the other.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REMEMBER_FOR, chooseRenderer, forgetRendererChoice, isSoftwareRenderer, probeWebgl, rendererFor, webglFailed } from "./renderer";

const NOW = Date.UTC(2026, 11, 5, 9, 0);
const GPU = "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)";
const SWIFTSHADER = "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)";

const gpu = (name: string | null) => () => ({ context: true, gpu: name });
const none = () => ({ context: false, gpu: null });

/** A WebGL context as a browser gives it: the renderer by the debug extension when there is one. */
function canvasWith(renderer: string, { debugInfo = true } = {}) {
  const lose = vi.fn();
  const gl = {
    RENDERER: 0x1f01,
    getExtension: (name: string) =>
      name === "WEBGL_debug_renderer_info" && debugInfo ? { UNMASKED_RENDERER_WEBGL: 0x9246 } : name === "WEBGL_lose_context" ? { loseContext: lose } : null,
    getParameter: (parameter: number) => (parameter === 0x9246 ? renderer : parameter === 0x1f01 ? (debugInfo ? "WebKit WebGL" : renderer) : null),
  };
  const getContext = vi.fn(() => gl);
  return { make: () => ({ getContext }) as unknown as HTMLCanvasElement, getContext, lose };
}

beforeEach(() => {
  localStorage.clear();
  forgetRendererChoice();
});

afterEach(() => {
  localStorage.clear();
  forgetRendererChoice();
});

describe("software renderers", () => {
  it("are told from a GPU by their names", () => {
    for (const name of [
      "Google SwiftShader",
      SWIFTSHADER,
      "llvmpipe (LLVM 15.0.7, 256 bits)",
      "Mesa softpipe",
      "ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)",
      "Apple Software Renderer",
      "lavapipe",
    ]) {
      expect(isSoftwareRenderer(name), name).toBe(true);
    }
    for (const name of [GPU, "Adreno (TM) 740", "Mali-G715", "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)", "Apple GPU", "Intel(R) UHD Graphics 620"]) {
      expect(isSoftwareRenderer(name), name).toBe(false);
    }
    // A renderer not named is not taken for software.
    expect(isSoftwareRenderer(null)).toBe(false);
  });
});

describe("a test context", () => {
  it("is WebGL 2, as xterm.js needs, names its renderer by the debug extension, and is let go", () => {
    const canvas = canvasWith(SWIFTSHADER);
    expect(probeWebgl(canvas.make)).toEqual({ context: true, gpu: SWIFTSHADER });
    expect(canvas.getContext).toHaveBeenCalledWith("webgl2");
    expect(canvas.lose).toHaveBeenCalled();
  });

  it("names it by RENDERER where the debug extension is left out", () => {
    expect(probeWebgl(canvasWith("Apple GPU", { debugInfo: false }).make)).toEqual({ context: true, gpu: "Apple GPU" });
  });

  it("is none when the browser makes none, or throws", () => {
    expect(probeWebgl(() => ({ getContext: () => null }) as unknown as HTMLCanvasElement)).toEqual({ context: false, gpu: null });
    expect(
      probeWebgl(
        () =>
          ({
            getContext: () => {
              throw new Error("no GPU process");
            },
          }) as unknown as HTMLCanvasElement,
      ),
    ).toEqual({ context: false, gpu: null });
  });
});

describe("the choice", () => {
  it("is WebGL on a GPU", () => {
    expect(chooseRenderer({ setting: "auto", memory: null, now: NOW, probe: gpu(GPU) })).toEqual({ renderer: "webgl", why: "works", gpu: GPU, remembered: false });
  });

  it("is the browser's text without a WebGL context, and on a software renderer", () => {
    expect(chooseRenderer({ setting: "auto", memory: null, now: NOW, probe: none })).toMatchObject({ renderer: "dom", why: "noContext" });
    expect(chooseRenderer({ setting: "auto", memory: null, now: NOW, probe: gpu(SWIFTSHADER) })).toMatchObject({ renderer: "dom", why: "software", gpu: SWIFTSHADER });
  });

  it("is what was found lately on this device, without asking WebGL again", () => {
    const probe = vi.fn(gpu(GPU));
    const memory = { renderer: "dom" as const, why: "contextLost" as const, gpu: GPU, at: NOW - 3600_000 };
    expect(chooseRenderer({ setting: "auto", memory, now: NOW, probe })).toEqual({ renderer: "dom", why: "contextLost", gpu: GPU, remembered: true });
    expect(probe).not.toHaveBeenCalled();
    // After a while WebGL is asked again: a driver may have been updated.
    expect(chooseRenderer({ setting: "auto", memory: { ...memory, at: NOW - REMEMBER_FOR }, now: NOW, probe })).toMatchObject({ renderer: "webgl", remembered: false });
    // A clock set back does not keep a choice for ever.
    expect(chooseRenderer({ setting: "auto", memory: { ...memory, at: NOW + 3600_000 }, now: NOW, probe })).toMatchObject({ renderer: "webgl" });
  });

  it("is the setting's when one is forced, over what was found", () => {
    const memory = { renderer: "webgl" as const, why: "works" as const, gpu: GPU, at: NOW };
    expect(chooseRenderer({ setting: "dom", memory, now: NOW, probe: gpu(GPU) })).toMatchObject({ renderer: "dom", why: "forced" });
    // WebGL forced on a software renderer: the support's call.
    expect(chooseRenderer({ setting: "webgl", memory: null, now: NOW, probe: gpu(SWIFTSHADER) })).toMatchObject({ renderer: "webgl", why: "forced" });
    // But not where there is no WebGL at all.
    expect(chooseRenderer({ setting: "webgl", memory: null, now: NOW, probe: none })).toMatchObject({ renderer: "dom", why: "noContext" });
  });
});

describe("the choice of a device", () => {
  it("is made once a start, with one test context, and kept for the next", () => {
    const probe = vi.fn(gpu(SWIFTSHADER));
    expect(rendererFor("auto", probe, NOW).renderer).toBe("dom");
    expect(rendererFor(undefined, probe, NOW).renderer).toBe("dom");
    expect(probe).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem("elti.renderer")!)).toEqual({ renderer: "dom", why: "software", gpu: SWIFTSHADER, at: NOW });

    // The next start: remembered, no test context.
    forgetRendererChoice();
    const again = vi.fn(gpu(GPU));
    expect(rendererFor("auto", again, NOW + 1000)).toMatchObject({ renderer: "dom", why: "software", remembered: true });
    expect(again).not.toHaveBeenCalled();
  });

  it("goes over to the browser's text when WebGL is lost, for the screens to come and the next starts", () => {
    expect(rendererFor("auto", gpu(GPU), NOW).renderer).toBe("webgl");
    expect(webglFailed("contextLost", NOW + 60_000)).toMatchObject({ renderer: "dom", why: "contextLost", gpu: GPU });
    expect(rendererFor("auto", gpu(GPU), NOW + 61_000)).toMatchObject({ renderer: "dom", why: "contextLost" });
    forgetRendererChoice();
    expect(rendererFor("auto", gpu(GPU), NOW + 3600_000)).toMatchObject({ renderer: "dom", why: "contextLost", remembered: true });
    // A week on, WebGL is tried again.
    forgetRendererChoice();
    expect(rendererFor("auto", gpu(GPU), NOW + 60_000 + REMEMBER_FOR)).toMatchObject({ renderer: "webgl", why: "works" });
  });

  it("follows the setting as it changes, and keeps nothing a forced one found", () => {
    expect(rendererFor("auto", gpu(GPU), NOW).renderer).toBe("webgl");
    expect(rendererFor("dom", gpu(GPU), NOW)).toMatchObject({ renderer: "dom", why: "forced" });
    expect(JSON.parse(localStorage.getItem("elti.renderer")!)).toMatchObject({ renderer: "webgl", why: "works" });
    // Forced WebGL that is lost: that screen falls back, the next ones are WebGL as forced.
    expect(rendererFor("webgl", gpu(GPU), NOW).renderer).toBe("webgl");
    webglFailed("contextLost", NOW);
    expect(rendererFor("webgl", gpu(GPU), NOW).renderer).toBe("webgl");
    expect(JSON.parse(localStorage.getItem("elti.renderer")!)).toMatchObject({ renderer: "webgl" });
  });

  it("is found again when what was kept is not understood, or cannot be read", () => {
    localStorage.setItem("elti.renderer", "{not json");
    expect(rendererFor("auto", gpu(GPU), NOW)).toMatchObject({ renderer: "webgl", remembered: false });
    forgetRendererChoice();
    localStorage.setItem("elti.renderer", JSON.stringify({ renderer: "canvas", at: NOW }));
    expect(rendererFor("auto", none, NOW)).toMatchObject({ renderer: "dom", why: "noContext", remembered: false });
    forgetRendererChoice();
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(rendererFor("auto", gpu(GPU), NOW).renderer).toBe("webgl");
    read.mockRestore();
    write.mockRestore();
  });
});
