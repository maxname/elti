// Fixtures for the tests: snapshots of the app's sources, one tree per revision.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { Read } from "../src/reference/detect.ts";
import type { ShortcutsModule } from "../src/reference/shortcuts.ts";

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

/** A revision of a fixture: `<case>/<base|head>`. */
export function tree(name: string): Read {
  return (path) => {
    const file = join(FIXTURES, name, path);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  };
}

export function fixture(path: string): string {
  return readFileSync(join(FIXTURES, path), "utf8");
}

const scratch = mkdtempSync(join(tmpdir(), "elti-site-test-"));
let n = 0;
/** A version of src/lib/shortcuts.ts, loaded as a module the way the Docs check loads one. */
export async function loadShortcuts(source: string): Promise<ShortcutsModule> {
  const file = join(scratch, `shortcuts-${n++}.ts`);
  writeFileSync(file, source);
  return (await import(pathToFileURL(file).href)) as ShortcutsModule;
}
