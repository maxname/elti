// How a terminal screen is drawn: with xterm.js's WebGL renderer where it
// draws right, with the browser's own text (xterm.js's DOM renderer)
// everywhere else. WebGL is fast, but some devices give it a context that
// draws the glyphs wrong or none at all: a software renderer (SwiftShader,
// which an Android emulator and a WebView without a GPU use, llvmpipe and the
// like) draws xterm.js's glyph atlas garbled. So WebGL is used only when a
// context can be made, its renderer is a real GPU, and it has not been lost
// on this device lately. What was found is remembered for the device
// (localStorage), and a hidden setting (`terminal.renderer`, settings.json)
// forces one for support.

import type { RendererSetting } from "./api";

export type Renderer = "webgl" | "dom";

/**
 * Why a screen is drawn as it is: forced by the setting, WebGL works, no
 * WebGL context could be made, its renderer is a software one, WebGL was
 * lost while drawing; `remembered` adds that it was found earlier.
 */
export type RendererWhy = "forced" | "works" | "noContext" | "software" | "contextLost";

export interface RendererChoice {
  renderer: Renderer;
  why: RendererWhy;
  /** The GPU's renderer as WebGL names it ("ANGLE (Apple, Apple M2, …)", "Google SwiftShader"), when it was asked. */
  gpu: string | null;
  /** Found on an earlier start rather than now. */
  remembered: boolean;
}

/** What a test context said: whether one could be made, and its renderer. */
export interface WebglProbe {
  context: boolean;
  gpu: string | null;
}

/** The choice kept for the device. */
interface Memory {
  renderer: Renderer;
  why: RendererWhy;
  gpu: string | null;
  at: number;
}

const KEY = "elti.renderer";
/** How long a choice is kept before WebGL is asked again: a driver may be updated, a lost context may have been a passing thing. */
export const REMEMBER_FOR = 7 * 24 * 3600_000;

/**
 * Renderers that are software, not a GPU, and draw xterm.js's glyphs wrong:
 * SwiftShader (Android emulators, Chrome without a GPU, as itself or under
 * ANGLE), Mesa's llvmpipe, softpipe and lavapipe, Windows' Basic Render
 * Driver, Apple's software renderer.
 */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|lavapipe|swrast|software|basic render driver|offscreen/i;

/** Whether a WebGL renderer's name is that of a software renderer. */
export function isSoftwareRenderer(gpu: string | null | undefined): boolean {
  return !!gpu && SOFTWARE.test(gpu);
}

/**
 * Makes a WebGL 2 context, as xterm.js's renderer needs, asks it for its
 * renderer (`WEBGL_debug_renderer_info`; browsers that leave that out give
 * the real one as RENDERER), and lets it go.
 */
export function probeWebgl(makeCanvas: () => HTMLCanvasElement = () => document.createElement("canvas")): WebglProbe {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = makeCanvas().getContext("webgl2");
  } catch {
    gl = null;
  }
  if (!gl) return { context: false, gpu: null };
  let gpu: string | null = null;
  try {
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name: unknown = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    gpu = typeof name === "string" && name ? name : null;
  } catch {
    gpu = null;
  }
  try {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    // Let go when the canvas is.
  }
  return { context: true, gpu };
}

/**
 * The renderer for a screen. The setting first; then what was found on
 * this device lately; then a test context: WebGL only if one is made and
 * its renderer is a GPU's.
 */
export function chooseRenderer({
  setting,
  memory,
  now,
  probe,
}: {
  setting: RendererSetting | undefined;
  memory: Memory | null;
  now: number;
  probe(): WebglProbe;
}): RendererChoice {
  if (setting === "dom") return { renderer: "dom", why: "forced", gpu: null, remembered: false };
  if (setting === "webgl") {
    // Forced, but there is no WebGL to force: the browser's text all the same.
    const found = probe();
    return found.context ? { renderer: "webgl", why: "forced", gpu: found.gpu, remembered: false } : { renderer: "dom", why: "noContext", gpu: null, remembered: false };
  }
  if (memory && now - memory.at >= 0 && now - memory.at < REMEMBER_FOR) {
    return { renderer: memory.renderer, why: memory.why, gpu: memory.gpu, remembered: true };
  }
  const found = probe();
  if (!found.context) return { renderer: "dom", why: "noContext", gpu: null, remembered: false };
  if (isSoftwareRenderer(found.gpu)) return { renderer: "dom", why: "software", gpu: found.gpu, remembered: false };
  return { renderer: "webgl", why: "works", gpu: found.gpu, remembered: false };
}

function readMemory(): Memory | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const kept = JSON.parse(raw) as Partial<Memory>;
    if ((kept.renderer !== "webgl" && kept.renderer !== "dom") || typeof kept.at !== "number") return null;
    return { renderer: kept.renderer, why: kept.why ?? "works", gpu: kept.gpu ?? null, at: kept.at };
  } catch {
    return null;
  }
}

function writeMemory(memory: Memory): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(memory));
  } catch {
    // Not kept: found again on the next start.
  }
}

/** The choice of this run, for the setting it was made with: a test context is made once, not for every screen. */
let current: { setting: RendererSetting; choice: RendererChoice } | null = null;

/**
 * The renderer for a new screen, with the setting as it is now. A choice
 * found now (not forced, not remembered) is kept for the device.
 */
export function rendererFor(setting: RendererSetting | undefined, probe: () => WebglProbe = probeWebgl, now = Date.now()): RendererChoice {
  const wanted = setting ?? "auto";
  if (current?.setting === wanted) return current.choice;
  const choice = chooseRenderer({ setting: wanted, memory: wanted === "auto" ? readMemory() : null, now, probe });
  if (wanted === "auto" && !choice.remembered) writeMemory({ renderer: choice.renderer, why: choice.why, gpu: choice.gpu, at: now });
  current = { setting: wanted, choice };
  return choice;
}

/**
 * WebGL failed in a screen: no context when its renderer was loaded, or the
 * context lost while drawing. That screen goes on with the browser's text,
 * and so do the screens opened after it, on this start and the next ones,
 * for a while (`REMEMBER_FOR`). A renderer forced by the setting stays forced
 * for the screens to come.
 */
export function webglFailed(why: "noContext" | "contextLost", now = Date.now()): RendererChoice {
  const gpu = current?.choice.gpu ?? null;
  const choice: RendererChoice = { renderer: "dom", why, gpu, remembered: false };
  if (current?.setting !== "webgl") {
    writeMemory({ renderer: "dom", why, gpu, at: now });
    current = { setting: current?.setting ?? "auto", choice };
  }
  return choice;
}

/** Forgets the choice of this run, as on the next start: for tests. */
export function forgetRendererChoice(): void {
  current = null;
}
