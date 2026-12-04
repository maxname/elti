import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import type { Host } from "../lib/api";
import { i18n } from "../lib/i18n";
import { useStore } from "../lib/store";
import { Sidebar, tagsByUse } from "./chrome";

const tagged = (...tags: string[]) => ({ tags });

describe("tagsByUse", () => {
  it("puts the most used tag first", () => {
    const hosts = [tagged("web", "eu"), tagged("web", "db"), tagged("web", "eu"), tagged("backup")];
    expect(tagsByUse(hosts)).toEqual([
      ["web", 3],
      ["eu", 2],
      ["db", 1],
      ["backup", 1],
    ]);
  });

  it("keeps tied tags in the order they first came up, as in the mockup", () => {
    // Main.dc.html: prod 4, then postgres before nginx, both on two hosts.
    const hosts = [
      tagged("prod", "eu-central"),
      tagged("prod", "postgres"),
      tagged("prod", "nginx"),
      tagged("prod", "nginx"),
      tagged("staging"),
      tagged("staging", "postgres"),
    ];
    expect(tagsByUse(hosts).map(([tag]) => tag)).toEqual(["prod", "postgres", "nginx", "staging", "eu-central"]);
  });

  it("counts a host once for a tag it repeats", () => {
    expect(tagsByUse([tagged("web", "web"), tagged("web")])).toEqual([["web", 2]]);
  });

  it("is empty without tags", () => {
    expect(tagsByUse([tagged(), tagged()])).toEqual([]);
  });
});

describe("Sidebar", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("lists groups as they were made and tags by use", () => {
    const host = (id: string, groupId: string, tags: string[]) => ({ id, groupId, tags }) as unknown as Host;
    const vault = useStore.getState().vault;
    useStore.setState({
      section: "hosts",
      hostFilter: { kind: "all" },
      vault: {
        ...vault,
        groups: [
          { id: "p", name: "Production", updatedAt: 3 },
          { id: "s", name: "Staging", updatedAt: 1 },
          { id: "h", name: "Home lab", updatedAt: 2 },
        ],
        hosts: [host("1", "p", ["web", "eu"]), host("2", "p", ["web"]), host("3", "s", ["api", "eu"]), host("4", "h", ["web"])],
      },
    });
    render(<Sidebar />);
    const labels = within(screen.getByRole("navigation", { name: "Vault" }))
      .getAllByRole("button")
      .map((button) => button.textContent ?? "");
    const at = (name: string) => labels.findIndex((text) => text.startsWith(name));
    const groups = ["Production", "Staging", "Home lab"].map(at);
    const tags = ["web", "eu", "api"].map(at);
    expect([...groups, ...tags].every((index) => index >= 0)).toBe(true);
    expect([...groups].sort((a, b) => a - b)).toEqual(groups);
    expect([...tags].sort((a, b) => a - b)).toEqual(tags);
  });
});
