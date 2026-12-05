import type { Snippet } from "./api";

export const MAX_STEPS = 24;
export const MAX_PARAMETERS = 32;
export const MAX_RECIPE_HOSTS = 100;
export const MAX_VALUE_BYTES = 4096;
const MAX_COMMAND_BYTES = 256 * 1024;
const TOKEN = /\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g;
const encoder = new TextEncoder();

export type SnippetValues = Record<string, string>;

export function hasRecipe(snippet: Snippet): boolean {
  return !!snippet.plan?.steps.length;
}

export function parameterNames(scripts: readonly string[]): string[] {
  return [...new Set(scripts.flatMap((script) => [...script.matchAll(TOKEN)].map((match) => match[1])))];
}

export function fieldsFor(snippet: Snippet) {
  const fields = snippet.plan?.parameters;
  if (!fields) return [];
  return parameterNames([snippet.script, ...(snippet.plan?.steps.map((step) => step.script) ?? [])])
    .filter((name) => Object.hasOwn(fields, name))
    .map((name) => ({ name, ...fields[name] }));
}

export function initialValues(snippet: Snippet): SnippetValues {
  return Object.fromEntries(fieldsFor(snippet).map(({ name, defaultValue }) => [
    name,
    snippet.parameterValues && Object.hasOwn(snippet.parameterValues, name) ? snippet.parameterValues[name] : defaultValue,
  ]));
}

export function effectiveValues(snippet: Snippet, draft: SnippetValues): SnippetValues {
  return Object.fromEntries(fieldsFor(snippet).map(({ name, defaultValue }) => [
    name,
    (Object.hasOwn(draft, name) ? draft[name] : "") || defaultValue,
  ]));
}

export function validValue(value: string): boolean {
  return !/[\u0000-\u001f\u007f-\u009f]/.test(value) && encoder.encode(value).length <= MAX_VALUE_BYTES;
}

export function interpolate(script: string, values: SnippetValues): string {
  return script.replace(TOKEN, (token, name: string) => Object.hasOwn(values, name) ? values[name] : token);
}

export function preparedScripts(snippet: Snippet, draft: SnippetValues): string[] | null {
  const values = effectiveValues(snippet, draft);
  for (const value of Object.values(values)) {
    if (!value || !validValue(value)) return null;
  }
  const scripts = [snippet.script, ...(snippet.plan?.steps.map((step) => step.script) ?? [])].map((script) => interpolate(script, values));
  return scripts.every((script) => script.trim() && encoder.encode(script).length <= MAX_COMMAND_BYTES) ? scripts : null;
}
