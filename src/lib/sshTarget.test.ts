import { describe, expect, it } from "vitest";
import { parseSshAddress, quickSshTarget, sshPort } from "./sshTarget";

describe("SSH address", () => {
  it.each([
    ["host.example", "host.example", undefined, undefined],
    ["  user@host.example  ", "host.example", "user", undefined],
    ["host:2222", "host", undefined, 2222],
    ["user@host:2222", "host", "user", 2222],
    ["ssh user@host -p 2222", "host", "user", 2222],
    ["ssh\t-p 2222 user@host", "host", "user", 2222],
    ["[2001:db8::1]:2222", "2001:db8::1", undefined, 2222],
    ["user@[::ffff:192.0.2.1]:2222", "::ffff:192.0.2.1", "user", 2222],
    ["user@2001:db8::1", "2001:db8::1", "user", undefined],
    ["[fe80::a%eth0]", "fe80::a%eth0", undefined, undefined],
    ["ssh user@host\n", "host", "user", undefined],
  ])("parses %s", (text, address, username, port) => {
    expect(parseSshAddress(text)).toEqual({ address, username, port });
  });

  it.each([
    "", "   ", "multiple words", "user@", "@", "@host", "user@@host",
    "host:0", "host:65536", "host:2a", "host:", "host:-22", "host:22.0",
    "ssh user@host ls", "ssh -o ProxyCommand=foo user@host", "ssh user@host:2222 -p 22",
    "user@host\nuser@other", "[not-ipv6]:22", "user@[2001:::1]", "ssh://host",
    "a".repeat(254), "x".repeat(1025), `${"a".repeat(256)}@host`,
  ])("refuses malformed input %s", (text) => {
    expect(parseSshAddress(text)).toHaveProperty("error");
    expect(quickSshTarget(text)).toBeUndefined();
  });

  it("only offers quick connect with an explicit user and uses port 22 by default", () => {
    expect(quickSshTarget("host:2222")).toBeUndefined();
    expect(quickSshTarget("deploy@host")).toEqual({ username: "deploy", address: "host", port: 22 });
    expect(sshPort("1")).toBe(1);
    expect(sshPort("65535")).toBe(65535);
  });
});
