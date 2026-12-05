import { afterEach, describe, expect, it } from "vitest";
import {
  formatAlgorithm,
  formatBytes,
  formatDate,
  formatDateCompact,
  formatDateTimeCompact,
  formatMode,
  formatSeconds,
  formatSpace,
  formatWhen,
  hostAddress,
  hostTarget,
  joinPath,
  parentPath,
  pathCrumbs,
  shortFingerprint,
  tildePath,
} from "./format";
import { applyLanguageSetting } from "./i18n";

describe("formatBytes", () => {
  it("keeps bytes whole and gives larger units one decimal", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 kB");
    expect(formatBytes(1536)).toBe("1.5 kB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("drops the decimal from 100 up", () => {
    expect(formatBytes(150 * 1024)).toBe("150 kB");
  });

  it("stops at terabytes", () => {
    expect(formatBytes(2048 * 1024 ** 4)).toBe("2048 TB");
  });
});

describe("formatWhen", () => {
  // Local time, so that the test does not depend on the machine's time zone.
  const now = new Date(2026, 10, 28, 14, 30).getTime();
  const minutes = (n: number) => n * 60_000;

  it("says how many minutes ago within the hour", () => {
    expect(formatWhen(now - 30_000, now)).toBe("Just now");
    expect(formatWhen(now - minutes(12), now)).toBe("12 min ago");
    expect(formatWhen(now - minutes(59), now)).toBe("59 min ago");
  });

  it("gives the clock for today and yesterday", () => {
    expect(formatWhen(new Date(2026, 10, 28, 9, 15).getTime(), now)).toBe("Today, 09:15");
    expect(formatWhen(new Date(2026, 10, 27, 18, 42).getTime(), now)).toBe("Yesterday, 18:42");
  });

  it("gives the date for older times, with the year only when it is another year", () => {
    expect(formatWhen(new Date(2026, 10, 20, 12, 0).getTime(), now)).toBe("20 Nov");
    expect(formatWhen(new Date(2025, 11, 2, 12, 0).getTime(), now)).toBe("2 Dec 2025");
  });

  it("knows yesterday across a month boundary", () => {
    const first = new Date(2026, 11, 1, 8, 0).getTime();
    expect(formatWhen(new Date(2026, 10, 30, 23, 5).getTime(), first)).toBe("Yesterday, 23:05");
  });
});

describe("formatSeconds", () => {
  it("counts seconds, then whole minutes", () => {
    expect(formatSeconds(4_000)).toBe("4 s");
    expect(formatSeconds(59_400)).toBe("59 s");
    expect(formatSeconds(125_000)).toBe("2 min");
    expect(formatSeconds(-500)).toBe("0 s");
  });
});

describe("hostTarget", () => {
  it("leaves out the default port", () => {
    expect(hostTarget({ username: "root", address: "example.com", port: 22 })).toBe("root@example.com");
    expect(hostTarget({ username: "deploy", address: "10.0.0.5", port: 2222 })).toBe("deploy@10.0.0.5:2222");
  });
});

describe("hostAddress", () => {
  it("writes the address and a port other than 22, as the status bar of a session does", () => {
    expect(hostAddress({ address: "10.0.4.12", port: 5022 })).toBe("10.0.4.12:5022");
    expect(hostAddress({ address: "db-primary.example.net", port: 22 })).toBe("db-primary.example.net");
  });

  it("puts an IPv6 address in brackets when a port follows it", () => {
    expect(hostAddress({ address: "fe80::1", port: 2222 })).toBe("[fe80::1]:2222");
    expect(hostAddress({ address: "fe80::1", port: 22 })).toBe("fe80::1");
    expect(hostAddress({ address: "[fe80::1]", port: 2222 })).toBe("[fe80::1]:2222");
  });
});

describe("formatMode", () => {
  it("writes permissions the way ls -l does", () => {
    expect(formatMode(0o755, "dir")).toBe("drwxr-xr-x");
    expect(formatMode(0o644, "file")).toBe("-rw-r--r--");
    expect(formatMode(0o777, "symlink")).toBe("lrwxrwxrwx");
    expect(formatMode(0o100600, "file")).toBe("-rw-------");
  });
});

describe("paths", () => {
  it("finds the parent of POSIX paths", () => {
    expect(parentPath("/home/user/site")).toBe("/home/user");
    expect(parentPath("/home/user/site/")).toBe("/home/user");
    expect(parentPath("/home")).toBe("/");
    expect(parentPath("/")).toBe("/");
  });

  it("finds the parent of Windows paths, keeping the drive's backslash", () => {
    expect(parentPath("C:\\Users\\me")).toBe("C:\\Users");
    expect(parentPath("C:\\Users")).toBe("C:\\");
  });

  it("joins with the separator the folder uses", () => {
    expect(joinPath("/home/user", "a.txt")).toBe("/home/user/a.txt");
    expect(joinPath("/", "etc")).toBe("/etc");
    expect(joinPath("C:\\Users", "me")).toBe("C:\\Users\\me");
  });

  it("splits a path into crumbs, root first", () => {
    expect(pathCrumbs("/home/user/site")).toEqual([
      { name: "/", path: "/" },
      { name: "home", path: "/home" },
      { name: "user", path: "/home/user" },
      { name: "site", path: "/home/user/site" },
    ]);
  });

  it("writes the home folder as a tilde", () => {
    expect(tildePath("/home/user", "/home/user")).toBe("~");
    expect(tildePath("/home/user/site", "/home/user")).toBe("~/site");
    expect(tildePath("/home/username", "/home/user")).toBe("/home/username");
    expect(tildePath("/etc", null)).toBe("/etc");
    expect(tildePath("/etc", "/")).toBe("/etc");
  });
});

describe("keys", () => {
  it("shortens long fingerprints only", () => {
    expect(shortFingerprint("SHA256:Zk3vT0aQ1w2e3r4t5y6u7i8o9p0mR8e")).toBe("SHA256:Zk3vT0a…p0mR8e");
    expect(shortFingerprint("MD5:ab:cd")).toBe("MD5:ab:cd");
  });

  it("names key algorithms the way people say them", () => {
    expect(formatAlgorithm("ssh-ed25519")).toBe("ED25519");
    expect(formatAlgorithm("ssh-ed25519-cert-v01@openssh.com")).toBe("ED25519");
    expect(formatAlgorithm("sk-ssh-ed25519@openssh.com")).toBe("ED25519, security key");
    expect(formatAlgorithm("rsa-sha2-512")).toBe("RSA");
    expect(formatAlgorithm("ssh-dss")).toBe("DSA");
    expect(formatAlgorithm("ecdsa-sha2-nistp256")).toBe("ECDSA 256");
    expect(formatAlgorithm("sk-ecdsa-sha2-nistp256@openssh.com")).toBe("ECDSA 256, security key");
    expect(formatAlgorithm("something-new")).toBe("something-new");
  });
});

describe("formatSpace", () => {
  it("leaves out the decimal from ten of a unit up", () => {
    expect(formatSpace(66 * 1024 ** 3)).toBe("66 GB");
    expect(formatSpace(66.4 * 1024 ** 3)).toBe("66 GB");
    expect(formatSpace(4.2 * 1024 ** 3)).toBe("4.2 GB");
    expect(formatSpace(1.8 * 1024 ** 4)).toBe("1.8 TB");
    expect(formatSpace(0)).toBe("0 B");
  });
});

describe("formatDateCompact", () => {
  afterEach(() => applyLanguageSetting("en"));
  const autumn = new Date(2026, 8, 4, 9, 5).getTime();

  it("keeps the English month in words, as the full date has it", () => {
    applyLanguageSetting("en");
    expect(formatDateCompact(autumn)).toBe("4 Sep 2026");
    expect(formatDateCompact(autumn)).toBe(formatDate(autumn));
    expect(formatDateTimeCompact(autumn)).toBe("4 Sep 2026, 09:05");
  });

  it("writes Russian and Chinese dates in numbers, shorter than the month in words", () => {
    applyLanguageSetting("ru");
    expect(formatDateCompact(autumn)).toBe("04.09.2026");
    expect(formatDateTimeCompact(autumn)).toBe("04.09.2026, 09:05");
    expect(formatDateCompact(autumn).length).toBeLessThan(formatDate(autumn).length);
    applyLanguageSetting("zh-Hans");
    expect(formatDateCompact(autumn)).toBe("2026/9/4");
    expect(formatDateTimeCompact(autumn)).toBe("2026/9/4 09:05");
  });
});
