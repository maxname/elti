import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";

import type { Host } from "../lib/api";
import { i18n } from "../lib/i18n";
import { HostEditor } from "./HostEditor";

const HOST = {
  id: "h1",
  label: "web-01",
  address: "10.0.4.21",
  port: 22,
  username: "deploy",
  hasPassword: false,
  keyId: null,
  groupId: null,
  jumpHostId: null,
  tags: [],
  color: null,
  agentAccess: false,
  lastConnectedAt: null,
  updatedAt: 0,
} satisfies Host;

const noop = () => {};

describe("HostEditor", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    // Sheets are put in the window's overlay layer.
    const overlay = document.body.appendChild(Object.assign(document.createElement("div"), { id: "overlay" }));
    onTestFinished(() => overlay.remove());
  });

  it("puts the keyboard in Address when editing a host", () => {
    render(<HostEditor host={HOST} onSaved={noop} onDelete={noop} onClose={noop} />);
    expect(document.activeElement).toBe(document.getElementById("host-address"));
  });

  it("puts the keyboard in Address for a new host too", () => {
    render(<HostEditor host={null} onSaved={noop} onDelete={noop} onClose={noop} />);
    expect(document.activeElement).toBe(document.getElementById("host-address"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
