// Where a token is sent, told apart as the core does (sshterm_core::discovery::destination).

import { describe, expect, it } from "vitest";

import { bareToken, destination, looksLikeProxmoxUser, proxmoxToken, splitProxmoxToken } from "./discovery";

it("tells an address by its scheme, host and port, and anything else by its text", () => {
  expect(destination("  https://PVE.example.test:8006/api2/json?x=1 ")).toBe("https://pve.example.test:8006");
  expect(destination("https://pve.example.test:443")).toBe(destination("HTTPS://pve.example.test/"));
  expect(destination("https://pve.example.test:8006")).not.toBe(destination("https://pve.example.test:8007"));
  expect(destination("https://pve.example.test")).not.toBe(destination("http://pve.example.test"));
  expect(destination("https://evil.example/pve.example.test")).toBe("https://evil.example");
  expect(destination(" /srv/hosts.ini ")).toBe("/srv/hosts.ini");
  expect(destination("")).toBe("");
});

// The same table as the core's own test (a_proxmox_token_is_cleaned_or_refused_with_what_it_lacks).
describe("a Proxmox VE token", () => {
  it("is cleaned of what a paste brings", () => {
    for (const typed of ["user@pve!elti=secret", "  user@pve!elti=secret \n", "PVEAPIToken=user@pve!elti=secret", "pveapitoken= user@pve!elti=secret\r\n", "Authorization: PVEAPIToken=user@pve!elti=secret"]) {
      expect(proxmoxToken(typed), typed).toEqual({ token: "user@pve!elti=secret", id: "user@pve!elti", secret: "secret" });
    }
    expect(proxmoxToken("user@pve!elti=a=b!c")).toEqual({ token: "user@pve!elti=a=b!c", id: "user@pve!elti", secret: "a=b!c" });
    expect(bareToken(" PVEAPIToken=x ")).toBe("x");
  });

  it("is refused with what it lacks", () => {
    const cases: [string, string][] = [
      ["5f1c2a0e-9d7b-4c1e-8a55-0c2f6f1d3b9a", "discoveryTokenSecretOnly"],
      [" PVEAPIToken=5f1c2a0e-9d7b-4c1e-8a55-0c2f6f1d3b9a ", "discoveryTokenSecretOnly"],
      ["user@pve", "discoveryTokenNoName"],
      ["user@pve=secret", "discoveryTokenNoName"],
      ["user@pve!=secret", "discoveryTokenNoName"],
      ["user!elti=secret", "discoveryTokenNoUser"],
      ["@pve!elti=secret", "discoveryTokenNoUser"],
      ["user@!elti=secret", "discoveryTokenNoUser"],
      ["!elti=secret", "discoveryTokenNoUser"],
      ["user@pve!elti", "discoveryTokenNoSecret"],
      ["user@pve!elti=", "discoveryTokenNoSecret"],
      ["", "discoveryTokenFormat"],
      [" \n ", "discoveryTokenFormat"],
      ["PVEAPIToken=", "discoveryTokenFormat"],
      ["user@pve!elti=sec ret", "discoveryTokenFormat"],
      ["user@pve!elti=sec\nret", "discoveryTokenFormat"],
    ];
    for (const [typed, fault] of cases) expect(proxmoxToken(typed), JSON.stringify(typed)).toEqual({ fault });
  });

  it("pasted whole into one field is taken apart, and anything less is left where it was typed", () => {
    expect(splitProxmoxToken("PVEAPIToken=user@pve!elti=secret\n")).toEqual({ id: "user@pve!elti", secret: "secret" });
    expect(splitProxmoxToken("user@pve!elti=")).toEqual({ id: "user@pve!elti", secret: "" });
    expect(splitProxmoxToken("user@pve!elti=a=b")).toEqual({ id: "user@pve!elti", secret: "a=b" });
    for (const part of ["user@pve!elti", "5f1c2a0e", "user@pve=secret", "a=b!c", ""]) expect(splitProxmoxToken(part), part).toBeNull();
  });

  it("is not what the SSH user's field is for", () => {
    for (const name of ["root@pam", "user@pve", " ops@corp.example "]) expect(looksLikeProxmoxUser(name), name).toBe(true);
    for (const name of ["root", "", "user@pve!elti", "a@b@c", "user @pve", "@pve", "user@"]) expect(looksLikeProxmoxUser(name), name).toBe(false);
  });
});
