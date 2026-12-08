// The commands the web side sends against the ones the Rust side takes. Every
// wrapper in `api` is called on a stand-in core, and what it sent is checked
// against src-tauri: the command is registered, and its arguments are the
// command's parameters by name (camelCase here, snake_case there). A typo on
// either side otherwise shows only when the command runs in the app. Then the
// words of a core error.
//
// What the check takes for granted, so that a failure here is read rightly:
// - every command is a `pub fn` in src-tauri/src/commands.rs and is registered
//   as `commands::<name>` in `generate_handler!` in src-tauri/src/lib.rs
//   (commands moved to other modules need both lists widened);
// - arguments go from camelCase to snake_case, as Tauri does by default; a
//   command marked `rename_all = "snake_case"` takes them as they are sent;
// - a wrapper sends what it is given: each is called with `{}` for every
//   argument, so one that branches on the type of an argument fails here.

import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type CoreError, api, asCoreError, errorMessage, isCancelled } from "./api";
import { applyLanguageSetting, i18n } from "./i18n";

const RUST = import.meta.glob(["/src-tauri/src/lib.rs", "/src-tauri/src/commands.rs", "/src-tauri/src/file_tools.rs", "/src-tauri/src/discovery.rs", "/src-tauri/src/phone_files.rs", "/src-tauri/src/phone_back.rs", "/src-tauri/src/menu_commands.rs", "/src-tauri/src/ui_scale.rs"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** The commands `generate_handler!` registers. */
function registered(): Set<string> {
  const lib = RUST["/src-tauri/src/lib.rs"];
  const start = lib.indexOf("generate_handler![");
  const list = lib.slice(start, lib.indexOf("])", start));
  return new Set([...list.matchAll(/(?:commands|file_tools|discovery|phone_files|phone_back|ui_scale)::(\w+)/g)].map((m) => m[1]));
}

/** Parameters Tauri fills in itself rather than taking from the call. */
const INJECTED = /^(State|AppHandle|Window|WebviewWindow|Webview)\b/;

interface Command {
  params: Param[];
  /** `#[tauri::command(rename_all = "snake_case")]`: the names are sent as they are. */
  snakeCase: boolean;
}

interface Param {
  name: string;
  /** An `Option<…>`: the call may leave it out. */
  optional: boolean;
}

/** Each command's parameters that come from the call, by name. */
function parameters(): Map<string, Command> {
  const source = Object.entries(RUST).filter(([path]) => !path.endsWith("/lib.rs")).map(([, contents]) => contents).join("\n");
  const found = new Map<string, Command>();
  const commands = /#\[tauri::command([^\]]*)\]\s*(?:#\[[^\]]*\]\s*)*pub (?:async )?fn (\w+)(?:<[^>]*>)?\(([\s\S]*?)\)\s*(?:->|\{|where)/g;
  for (const match of source.matchAll(commands)) {
    const params: Param[] = [];
    let depth = 0;
    let piece = "";
    for (const char of `${match[3]},`) {
      if (char === "<" || char === "(" || char === "[") depth += 1;
      if (char === ">" || char === ")" || char === "]") depth -= 1;
      if (char === "," && depth === 0) {
        const [name, type] = piece.split(/:(.*)/s).map((part) => part.trim());
        if (name && type && !INJECTED.test(type)) params.push({ name: name.replace(/^mut\s+/, ""), optional: /^Option\s*</.test(type) });
        piece = "";
      } else {
        piece += char;
      }
    }
    found.set(match[2], { params, snakeCase: /rename_all\s*=\s*"snake_case"/.test(match[1]) });
  }
  return found;
}

const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** What each wrapper sent: the command and the names of its arguments. */
async function sentByEveryWrapper(): Promise<Map<string, { cmd: string; args: string[] }>> {
  const sent = new Map<string, { cmd: string; args: string[] }>();
  let last: { cmd: string; args: string[] } | null = null;
  mockIPC((cmd, args) => {
    last = { cmd, args: Object.keys((args ?? {}) as object) };
    return null;
  });
  for (const [name, wrapper] of Object.entries(api)) {
    last = null;
    // Every argument a placeholder: only the names of what is sent matter here.
    // Options spread into the call add no names: those are left out, as callers may.
    const placeholders = Array.from({ length: 8 }, () => ({}));
    await (wrapper as (...args: unknown[]) => Promise<unknown>)(...placeholders);
    if (last) sent.set(name, last);
  }
  return sent;
}

afterEach(() => clearMocks());

describe("the commands api sends", () => {
  it("are all registered with the Rust side", async () => {
    const commands = registered();
    expect(commands.size).toBeGreaterThan(50);
    const sent = await sentByEveryWrapper();
    expect(sent.size).toBe(Object.keys(api).length);
    const unknown = [...sent].filter(([, s]) => !commands.has(s.cmd)).map(([name, s]) => `${name} → ${s.cmd}`);
    expect(unknown).toEqual([]);
  });

  it("give each command the parameters it takes, by name: all it needs, and nothing it does not take", async () => {
    const params = parameters();
    const sent = await sentByEveryWrapper();
    const wrong: string[] = [];
    for (const [name, { cmd, args }] of sent) {
      const command = params.get(cmd);
      if (!command) {
        wrong.push(`${name}: no #[tauri::command] fn ${cmd}`);
        continue;
      }
      const wanted = command.params;
      const given = new Set(command.snakeCase ? args : args.map(snake));
      const taken = new Set(wanted.map((p) => p.name));
      const extra = [...given].filter((arg) => !taken.has(arg));
      const missing = wanted.filter((p) => !p.optional && !given.has(p.name)).map((p) => p.name);
      if (extra.length > 0) wrong.push(`${name}: ${cmd} takes no ${extra.join(", ")}`);
      if (missing.length > 0) wrong.push(`${name}: ${cmd} needs ${missing.join(", ")}`);
    }
    expect(wrong).toEqual([]);
  });

  it("leave no registered command unused, so that one left behind is noticed", async () => {
    const used = new Set([...(await sentByEveryWrapper()).values()].map((s) => s.cmd));
    expect([...registered()].filter((cmd) => !used.has(cmd))).toEqual([]);
  });
});

describe("the words of a core error", () => {
  beforeEach(() => applyLanguageSetting("en"));
  afterEach(() => applyLanguageSetting("system"));

  const refused: CoreError = { code: "io.connectionRefused", args: {}, message: "Connection refused (os error 61)" };

  it("are the interface's own for a code it knows, with the cause's words where the reason goes", () => {
    expect(errorMessage(refused)).toBe("the connection was refused: nothing is listening on that port");
    expect(
      errorMessage({ code: "cannotReadFile", args: { path: "~/.ssh/config" }, message: "x", cause: { code: "io.permissionDenied", args: {}, message: "y" } }),
    ).toBe("cannot read ~/.ssh/config: permission denied");
  });

  it("go down a chain of causes", () => {
    const deep: CoreError = {
      code: "cannotReadFile",
      args: { path: "a" },
      message: "x",
      cause: { code: "cannotReadFile", args: { path: "b" }, message: "y", cause: refused },
    };
    expect(errorMessage(deep)).toBe("cannot read a: cannot read b: the connection was refused: nothing is listening on that port");
  });

  // Never a catalogue key as text: the most specific words known, else the
  // core's English, else a plain "something went wrong".
  describe("for a code the interface has no sentence for", () => {
    it("take the most specific sentence there is for it", () => {
      expect(errorMessage({ code: "ssh.kex.newAlgorithm", args: {}, message: "kex: new" })).toBe(errorMessage({ code: "ssh.kex", args: {}, message: "" }));
      expect(errorMessage({ code: "io.connectionRefused.again", args: {}, message: "x" })).toBe(errorMessage(refused));
    });

    it("take the core's English when there is only a family of sentences, or none", () => {
      for (const code of ["io", "sftp", "cli", "ssh", "notFound", "io.newKind", "somethingNew", "a.b.c"]) {
        expect(errorMessage({ code, args: {}, message: "the core's own words" })).toBe("the core's own words");
      }
    });

    it("take the core's English when the sentence would be left with a gap", () => {
      // `cannotList` reads "cannot list {{path}}: {{reason}}": without a path it is not said.
      expect(errorMessage({ code: "cannotList", args: {}, message: "cannot list the folder" })).toBe("cannot list the folder");
    });

    it("keep the sentence when a value given has braces of its own", () => {
      expect(errorMessage({ code: "cannotReadFile", args: { path: "/tmp/{{x}}", reason: "gone" }, message: "x" })).toBe(
        "cannot read /tmp/{{x}}: gone",
      );
      expect(
        errorMessage({ code: "cannotReadFile", args: { path: "a" }, message: "x", cause: { code: "io", args: {}, message: "odd {{y}}" } }),
      ).toBe("cannot read a: odd {{y}}");
    });

    it("say something went wrong when the core sent no words either", () => {
      expect(errorMessage({ code: "io", args: {}, message: "" })).toBe("something went wrong");
      expect(errorMessage({ code: "somethingNew", args: {}, message: "   " })).toBe("something went wrong");
      expect(errorMessage({ code: "invalid", args: {}, message: "" })).toBe("something went wrong");
      applyLanguageSetting("ru");
      expect(errorMessage({ code: "io", args: {}, message: "" })).toBe("что-то пошло не так");
    });

    it("put the cause's words where the reason goes, whatever step they came from", () => {
      const family: CoreError = { code: "cannotReadFile", args: { path: "a" }, message: "x", cause: { code: "io", args: {}, message: "odd failure" } };
      expect(errorMessage(family)).toBe("cannot read a: odd failure");
      const silent: CoreError = { code: "cannotReadFile", args: { path: "a" }, message: "x", cause: { code: "io", args: {}, message: "" } };
      expect(errorMessage(silent)).toBe("cannot read a: something went wrong");
    });

    it("never show a catalogue key, however the code is written", () => {
      for (const code of ["io", "io.", ".io", "errors", "errors.io", "", "sftp.other.x", "required", "key"]) {
        for (const message of ["", "words"]) {
          expect(errorMessage({ code, args: {}, message })).not.toMatch(/errors\.|\{\{/);
        }
      }
    });
  });

  it("exist in both languages for every code the core writes out", () => {
    const sources = import.meta.glob(["/crates/**/*.rs", "/src-tauri/src/**/*.rs"], {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const codes = new Set<string>();
    for (const [path, whole] of Object.entries(sources)) {
      // Test modules make up codes of their own, on purpose.
      const source = whole.split("#[cfg(test)]")[0];
      for (const match of source.matchAll(/(?:Error|Self)::coded\(\s*"([A-Za-z.]+)"/g)) codes.add(match[1]);
      // The codes made from the libraries' own errors, by kind (`io.timedOut`).
      if (path.endsWith("/error.rs")) for (const match of source.matchAll(/=>\s*"([a-z]+\.[A-Za-z]+)"/g)) codes.add(match[1]);
    }
    // "invalid" carries words the core wrote for the occasion.
    codes.delete("invalid");
    expect(codes.size).toBeGreaterThan(50);
    const missing = [...codes].flatMap((code) =>
      (["en", "ru"] as const)
        .filter((language) => typeof i18n.getResource(language, "translation", `errors.${code}`) !== "string")
        .map((language) => `${language}: errors.${code}`),
    );
    expect(missing).toEqual([]);
  });

  it("take a plain invalid one as the core wrote it", () => {
    expect(errorMessage({ code: "invalid", args: {}, message: "port must be a number" })).toBe("port must be a number");
  });

  it("are in Russian when Russian is spoken", () => {
    applyLanguageSetting("ru");
    expect(errorMessage(refused)).not.toBe(errorMessage({ ...refused, code: "unknownCode" }));
    expect(errorMessage(refused)).toMatch(/[а-я]/);
  });

  it("are said for what is not a core error too", () => {
    expect(errorMessage("plain words")).toBe("plain words");
    expect(errorMessage(new Error("thrown"))).toBe("thrown");
    expect(errorMessage(42)).toBe("42");
    expect(errorMessage(null)).toBe("null");
    expect(errorMessage({ code: 7, message: "not a code" })).toBe("[object Object]");
  });

  it("are kept as a core error, a plain failure as one without a code", () => {
    expect(asCoreError(refused)).toBe(refused);
    expect(asCoreError(new Error("boom"))).toEqual({ code: "invalid", args: {}, message: "boom" });
  });

  it("tell a refusal by the person (a dialog closed) from a failure", () => {
    expect(isCancelled({ code: "cancelled", args: {}, message: "cancelled" })).toBe(true);
    expect(isCancelled(refused)).toBe(false);
    expect(isCancelled("cancelled")).toBe(false);
    expect(isCancelled(undefined)).toBe(false);
  });
});
