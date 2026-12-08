// Where a token is sent, told apart as the core does (sshterm_core::discovery::destination).

import { expect, it } from "vitest";

import { destination } from "./discovery";

it("tells an address by its scheme, host and port, and anything else by its text", () => {
  expect(destination("  https://PVE.example.test:8006/api2/json?x=1 ")).toBe("https://pve.example.test:8006");
  expect(destination("https://pve.example.test:443")).toBe(destination("HTTPS://pve.example.test/"));
  expect(destination("https://pve.example.test:8006")).not.toBe(destination("https://pve.example.test:8007"));
  expect(destination("https://pve.example.test")).not.toBe(destination("http://pve.example.test"));
  expect(destination("https://evil.example/pve.example.test")).toBe("https://evil.example");
  expect(destination(" /srv/hosts.ini ")).toBe("/srv/hosts.ini");
  expect(destination("")).toBe("");
});
