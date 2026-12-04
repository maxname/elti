import { afterEach, describe, expect, it } from "vitest";

import { errorMessage } from "./api";
import { formatBytes, formatDate, formatDateTime, formatNumber, formatSeconds, formatWhen } from "./format";
import { applyLanguageSetting, clauses, enumerate, i18n, language, locale, resolveLanguage, sentence, sentences, setSystemLanguages, t } from "./i18n";

// Intl puts a no-break space (or a narrow one) where a Russian number or date has a space.
const spaced = (text: string) => text.replace(/[  ]/g, " ");

afterEach(() => {
  setSystemLanguages(["en-US"]);
  applyLanguageSetting("system");
});

describe("the language", () => {
  it("is the one chosen, or the first preferred one the app speaks", () => {
    expect(resolveLanguage("ru", ["en-US"])).toBe("ru");
    expect(resolveLanguage("en", ["ru-RU"])).toBe("en");
    expect(resolveLanguage("system", ["ru-RU", "en-US"])).toBe("ru");
    expect(resolveLanguage("system", ["de-DE", "ru_RU"])).toBe("ru");
    expect(resolveLanguage("system", ["en-GB", "ru-RU"])).toBe("en");
    expect(resolveLanguage("system", ["fr-FR"])).toBe("en");
    expect(resolveLanguage("system", [])).toBe("en");
    expect(resolveLanguage("zh-Hans", ["en-US"])).toBe("zh-Hans");
  });

  it("is Simplified Chinese for zh, the mainland, Singapore and the Hans script, and passes over Traditional", () => {
    for (const tag of ["zh", "zh-CN", "zh_CN", "zh-SG", "zh-MY", "zh-Hans", "zh-Hans-CN", "zh-Hans-HK", "ZH-hans"]) {
      expect({ tag, language: resolveLanguage("system", [tag, "ru-RU"]) }).toEqual({ tag, language: "zh-Hans" });
    }
    for (const tag of ["zh-TW", "zh-HK", "zh-MO", "zh-Hant", "zh-Hant-TW", "zh-Hant-CN"]) {
      // Traditional is not written yet: the next language the system names, or English.
      expect({ tag, language: resolveLanguage("system", [tag]) }).toEqual({ tag, language: "en" });
      expect({ tag, language: resolveLanguage("system", [tag, "ru-RU"]) }).toEqual({ tag, language: "ru" });
    }
  });

  it("speaks Chinese when the system does", () => {
    setSystemLanguages(["zh-Hans-CN", "en-US"]);
    expect(language()).toBe("zh-Hans");
    expect(locale()).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-Hans");
    expect(t("sidebar.knownHosts")).toBe("已知主机");
    expect(t("sidebar.forwards")).toBe("端口转发");
    setSystemLanguages(["zh-TW", "en-US"]);
    expect(language()).toBe("en");
  });

  it("follows the setting, and the system's languages for System", () => {
    applyLanguageSetting("ru");
    expect(language()).toBe("ru");
    expect(locale()).toBe("ru-RU");
    expect(document.documentElement.lang).toBe("ru");
    expect(t("sidebar.knownHosts")).toBe("Известные хосты");

    applyLanguageSetting("system");
    expect(language()).toBe("en");
    setSystemLanguages(["ru-RU", "en-US"]);
    expect(language()).toBe("ru");
    expect(i18n.language).toBe("ru");

    applyLanguageSetting("en");
    expect(t("sidebar.knownHosts")).toBe("Known Hosts");
    expect(locale()).toBe("en-GB");
  });
});

describe("plurals", () => {
  it("take one and other in English", () => {
    expect(t("hosts.count", { count: 1 })).toBe("1 host");
    expect(t("hosts.count", { count: 0 })).toBe("0 hosts");
    expect(t("hosts.count", { count: 21 })).toBe("21 hosts");
  });

  it("take one, few and many in Russian", () => {
    applyLanguageSetting("ru");
    const hosts = [1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111].map((count) => t("hosts.count", { count }));
    expect(hosts).toEqual([
      "1 хост",
      "2 хоста",
      "4 хоста",
      "5 хостов",
      "11 хостов",
      "12 хостов",
      "14 хостов",
      "21 хост",
      "22 хоста",
      "25 хостов",
      "101 хост",
      "111 хостов",
    ]);
    expect(t("status.tunnelsRunning", { count: 1 })).toBe("Работает 1 туннель");
    expect(t("status.tunnelsRunning", { count: 3 })).toBe("Работают 3 туннеля");
    expect(t("status.tunnelsRunning", { count: 7 })).toBe("Работают 7 туннелей");
    expect(t("settings.connections.timeoutAfter", { count: 15 })).toBe("секунд без ответа");
    expect(t("settings.connections.timeoutAfter", { count: 1 })).toBe("секунду без ответа");
  });
});

describe("punctuation", () => {
  it("joins parts and sentences the English way", () => {
    expect(clauses(["1 running", "", "2 failed"])).toBe("1 running, 2 failed");
    expect(enumerate(["web-01", "web-02"])).toBe("web-01, web-02");
    expect(sentence("the disk is full")).toBe("the disk is full.");
    expect(sentence("Stopped.")).toBe("Stopped.");
    expect(sentences("Stopped.", null, "Kept as a.part.")).toBe("Stopped. Kept as a.part.");
  });

  it("joins them the Chinese way, with full-width marks and no space", () => {
    applyLanguageSetting("zh-Hans");
    expect(clauses(["1 条运行中", "2 条失败"])).toBe("1 条运行中，2 条失败");
    expect(enumerate(["web-01", "web-02"])).toBe("web-01、web-02");
    expect(sentence("磁盘已满")).toBe("磁盘已满。");
    expect(sentence("已停止。")).toBe("已停止。");
    expect(sentences("传输已停止。", "已接收的部分保存为 a.part。")).toBe("传输已停止。已接收的部分保存为 a.part。");
  });
});

describe("plurals in Chinese", () => {
  it("take the one form there is, whatever the number", () => {
    applyLanguageSetting("zh-Hans");
    expect([0, 1, 2, 5, 21].map((count) => t("hosts.count", { count }))).toEqual(["0 台主机", "1 台主机", "2 台主机", "5 台主机", "21 台主机"]);
    expect(t("status.tunnelsRunning", { count: 1 })).toBe("1 个隧道正在运行");
    expect(t("keys.new.createAndInstall", { count: 3 })).toBe("创建并安装到 3 台主机");
  });
});

describe("formatting", () => {
  const now = new Date(2026, 10, 28, 14, 30).getTime();

  it("writes English months the way the mockups do", () => {
    // en-GB data writes September as "Sept"; the interface does not.
    expect(formatDate(new Date(2026, 8, 14, 12, 0).getTime())).toBe("14 Sep 2026");
    expect(formatDateTime(new Date(2026, 11, 2, 22, 48).getTime())).toBe("2 Dec 2026, 22:48");
    expect(formatWhen(new Date(2026, 8, 3, 12, 0).getTime(), now)).toBe("3 Sep");
    expect(formatWhen(new Date(2025, 5, 30, 12, 0).getTime(), now)).toBe("30 Jun 2025");
  });

  it("writes sizes, counts and times in Russian", () => {
    applyLanguageSetting("ru");
    expect(formatBytes(1023)).toBe("1023 Б");
    expect(formatBytes(18.2 * 1024 * 1024)).toBe("18,2 МБ");
    expect(formatBytes(150 * 1024)).toBe("150 КБ");
    expect(spaced(formatNumber(10_000))).toBe("10 000");
    expect(formatSeconds(4_000)).toBe("4 с");
    expect(formatSeconds(125_000)).toBe("2 мин");
  });

  it("writes dates in Russian, with the day first and a 24-hour clock", () => {
    applyLanguageSetting("ru");
    const minutes = (n: number) => n * 60_000;
    expect(formatWhen(now - 30_000, now)).toBe("Только что");
    expect(formatWhen(now - minutes(12), now)).toBe("12 мин назад");
    expect(formatWhen(new Date(2026, 10, 28, 9, 15).getTime(), now)).toBe("Сегодня, 09:15");
    expect(formatWhen(new Date(2026, 10, 27, 18, 42).getTime(), now)).toBe("Вчера, 18:42");
    expect(formatWhen(new Date(2026, 10, 20, 12, 0).getTime(), now)).toBe("20 нояб.");
    expect(spaced(formatDate(new Date(2026, 8, 14, 12, 0).getTime()))).toBe("14 сент. 2026 г.");
    expect(spaced(formatDateTime(new Date(2026, 11, 2, 22, 48).getTime()))).toBe("2 дек. 2026 г., 22:48");
  });

  it("writes sizes, counts and times in Chinese", () => {
    applyLanguageSetting("zh-Hans");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(18.2 * 1024 * 1024)).toBe("18.2 MB");
    expect(formatBytes(150 * 1024)).toBe("150 KB");
    expect(formatNumber(10_000)).toBe("10,000");
    expect(formatSeconds(4_000)).toBe("4 秒");
    expect(formatSeconds(125_000)).toBe("2 分钟");
  });

  it("writes dates in Chinese, year, month, day and a 24-hour clock", () => {
    applyLanguageSetting("zh-Hans");
    const minutes = (n: number) => n * 60_000;
    expect(formatWhen(now - 30_000, now)).toBe("刚刚");
    expect(formatWhen(now - minutes(12), now)).toBe("12 分钟前");
    expect(formatWhen(new Date(2026, 10, 28, 9, 15).getTime(), now)).toBe("今天 09:15");
    expect(formatWhen(new Date(2026, 10, 27, 18, 42).getTime(), now)).toBe("昨天 18:42");
    expect(formatWhen(new Date(2026, 10, 20, 12, 0).getTime(), now)).toBe("11月20日");
    expect(formatDate(new Date(2026, 8, 14, 12, 0).getTime())).toBe("2026年9月14日");
    expect(formatDateTime(new Date(2026, 11, 2, 22, 48).getTime())).toBe("2026年12月2日 22:48");
  });

  it("writes English counts with a comma", () => {
    expect(formatNumber(10_000)).toBe("10,000");
  });
});

describe("errors from the core", () => {
  const authFailed = {
    code: "authFailed",
    args: { user: "deploy", host: "web-01" },
    message: "authentication failed for deploy@web-01",
  };

  it("are said by their code in the language spoken now", () => {
    expect(errorMessage(authFailed)).toBe("authentication failed for deploy@web-01");
    applyLanguageSetting("ru");
    expect(errorMessage(authFailed)).toBe("не удалось войти как deploy@web-01");
  });

  it("are said in Chinese too", () => {
    applyLanguageSetting("zh-Hans");
    expect(errorMessage(authFailed)).toBe("deploy@web-01 身份验证失败");
    expect(errorMessage({ code: "ssh.other", args: { detail: "Wrong packet" }, message: "Wrong packet" })).toBe("SSH 连接失败：Wrong packet");
  });

  it("say the reason underneath in the same language", () => {
    applyLanguageSetting("ru");
    const error = {
      code: "cannotWriteFile",
      args: { path: "/tmp/key", reason: "Permission denied (os error 13)" },
      message: "cannot write /tmp/key: Permission denied (os error 13)",
      cause: { code: "io.permissionDenied", args: { detail: "Permission denied (os error 13)" }, message: "Permission denied (os error 13)" },
    };
    expect(errorMessage(error)).toBe("не удалось записать /tmp/key: отказано в доступе");
  });

  it("fall back to their English message without words for the code", () => {
    applyLanguageSetting("ru");
    expect(errorMessage({ code: "invalid", args: {}, message: "SOCKS5: bad request" })).toBe("SOCKS5: bad request");
    expect(errorMessage({ code: "noSuchCode", args: {}, message: "the English" })).toBe("the English");
    // A library's own words, framed in the language spoken.
    expect(errorMessage({ code: "ssh.other", args: { detail: "Wrong packet" }, message: "Wrong packet" })).toBe(
      "сбой SSH-соединения: Wrong packet",
    );
    expect(errorMessage("a plain message")).toBe("a plain message");
    expect(errorMessage(new Error("thrown"))).toBe("thrown");
  });
});
