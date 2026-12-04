import { afterEach, describe, expect, it } from "vitest";

import { errorMessage } from "./api";
import { formatBytes, formatDate, formatDateTime, formatNumber, formatSeconds, formatWhen } from "./format";
import { applyLanguageSetting, i18n, language, locale, resolveLanguage, setSystemLanguages, t } from "./i18n";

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
