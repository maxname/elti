import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { byFamily, errorEntries, messageHtml, parseRemedies } from "../src/reference/errors.ts";

describe("the error messages", () => {
  const remedies = parseRemedies(`
export const REMEDIES: Readonly<Record<string, readonly ErrorAction[]>> = {
  // Reaching the host.
  timeout: ["tryAgain", "editHost"],
  "ssh.*": ["tryAgain"],
  "ssh.kex": ["editHost"],
  portRange: [],
};`);

  it("read the actions of each code", () => {
    assert.deepEqual(remedies, { timeout: ["tryAgain", "editHost"], "ssh.*": ["tryAgain"], "ssh.kex": ["editHost"], portRange: [] });
  });

  const en = { errors: { timeout: "connection to {{target}} timed out", portRange: "port must be between 1 and 65535", ssh: { kex: "no method in common", disconnected: "closed" }, files_one: "{{count}} file", files_other: "{{count}} files" } };
  const ru = { errors: { timeout: "подключение к {{target}} не ответило", ssh: { kex: "нет общего метода", disconnected: "закрыто" }, files_one: "{{count}} файл", files_other: "{{count}} файлов" } };
  const entries = errorEntries(en, ru, remedies);

  it("list every code once, with both languages and the family's actions as fallback", () => {
    assert.deepEqual(
      entries.map((e) => [e.code, e.family, e.ru, e.actions]),
      [
        ["timeout", "", "подключение к {{target}} не ответило", ["tryAgain", "editHost"]],
        ["portRange", "", "port must be between 1 and 65535", []],
        ["ssh.kex", "ssh", "нет общего метода", ["editHost"]],
        ["ssh.disconnected", "ssh", "закрыто", ["tryAgain"]],
        ["files", "", "{{count}} файлов", ["tryAgain"]],
      ],
    );
  });

  it("take Chinese where it has words, and English where it has none", () => {
    const zh = { errors: { timeout: "连接 {{target}} 超时", files_other: "{{count}} 个文件" } };
    const withZh = errorEntries(en, ru, remedies, zh);
    assert.deepEqual(
      withZh.map((e) => [e.code, e.zh]),
      [
        ["timeout", "连接 {{target}} 超时"],
        ["portRange", "port must be between 1 and 65535"],
        ["ssh.kex", "no method in common"],
        ["ssh.disconnected", "closed"],
        ["files", "{{count}} 个文件"],
      ],
    );
  });

  it("group them by family, codes of their own first", () => {
    assert.deepEqual(
      byFamily(entries).map(([family, list]) => [family, list.length]),
      [
        ["", 3],
        ["ssh", 2],
      ],
    );
  });

  it("show values as variables and escape the rest", () => {
    assert.equal(messageHtml('cannot read {{path}}: <"x"> & {{ reason }}'), "cannot read <var>path</var>: &lt;&quot;x&quot;&gt; &amp; <var>reason</var>");
  });
});
