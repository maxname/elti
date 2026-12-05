// The menu bar item's panel (MenuBar.dc.html): a window of its own under the
// glyph in the macOS menu bar, beside the icon in the Windows system tray
// (src-tauri/src/tray_panel.rs). Tunnels with their switches and lamps, the
// open sessions and how long they have been open, a search that connects to
// a host, and the way to Elti, Port Forwarding, Settings and out.
//
// It reads what the main window reads (the vault, the tunnels' states) and
// hears the same events, so it is up to date whenever it is up; the open
// sessions come from the main window through the shell.

import { listen } from "@tauri-apps/api/event";
import { Search } from "lucide-react";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, HostMark, Lamp, Switch, cx } from "../components/ui";
import {
  type ForwardStatus,
  type Host,
  type Id,
  type PortForward,
  type Settings,
  type TrayAction,
  type TraySession,
  type VaultLock,
  api,
  errorMessage,
} from "../lib/api";
import { hostColor } from "../lib/colors";
import { errorText } from "../lib/errors";
import { hostTarget } from "../lib/format";
import { t as translate } from "../lib/i18n";
import { useLock } from "../lib/lock";
import { replay } from "../lib/motion";
import { type Os, currentOs } from "../lib/platform";
import { useStore } from "../lib/store";

/** As many hosts as the search shows at once. */
const RESULTS_SHOWN = 6;
/** How often the times of the open sessions move on. */
const TICK_MS = 30_000;

const STOPPED: ForwardStatus = { state: "stopped" };

function isOn(status: ForwardStatus): boolean {
  return status.state === "active" || status.state === "starting";
}

/** What a rule does, short, as the panel's second line says it (MenuBar.dc.html). */
export function routeOf(forward: PortForward, host: Host | undefined): string {
  const through = host?.label ?? "?";
  const bind = `${forward.bindAddress}:${forward.bindPort}`;
  if (forward.kind === "dynamic") return `SOCKS ${bind} → ${through}`;
  if (forward.kind === "remote") return `${through}:${forward.bindPort} → ${forward.destHost}:${forward.destPort}`;
  return `${bind} → ${through}`;
}

/** How long a session has been open: "38 min", "1 h 12 min", "2 d 3 h". */
export function openFor(since: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000);
  if (minutes < 1) return translate("menuBar.justOpened");
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) {
    const rest = hours % 24;
    return [translate("units.days", { count: days }), rest ? translate("units.hours", { count: rest }) : ""].filter(Boolean).join(" ");
  }
  if (hours > 0) {
    const rest = minutes % 60;
    return [translate("units.hours", { count: hours }), rest ? translate("units.minutes", { count: rest }) : ""].filter(Boolean).join(" ");
  }
  return translate("units.minutes", { count: minutes });
}

/**
 * The hosts a search finds: by name, address or `user@address`, those whose
 * name starts with it first, then the ones used last.
 */
export function findHosts(hosts: Host[], query: string): Host[] {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return [];
  const score = (host: Host) => {
    const label = host.label.toLocaleLowerCase();
    if (label.startsWith(q)) return 0;
    if (label.includes(q)) return 1;
    if (hostTarget(host).toLocaleLowerCase().includes(q)) return 2;
    return -1;
  };
  return hosts
    .map((host) => ({ host, score: score(host) }))
    .filter(({ score }) => score >= 0)
    .sort((a, b) => a.score - b.score || (b.host.lastConnectedAt ?? 0) - (a.host.lastConnectedAt ?? 0) || a.host.label.localeCompare(b.host.label))
    .slice(0, RESULTS_SHOWN)
    .map(({ host }) => host);
}

/** Asks the shell; the panel goes. */
function act(action: TrayAction, id: string | null = null) {
  void api.trayPanelAct(action, id).catch(() => undefined);
}

/** The panel's window: what it reads, and what it hears. */
export function MenuBarPanel() {
  const [sessions, setSessions] = useState<TraySession[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  // Bumped each time the panel comes up: the search starts empty, with the keyboard in it.
  const [shown, setShown] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const stops: (() => void)[] = [];
    const keep = (listening: Promise<() => void>) => void listening.then((stop) => (cancelled ? stop() : stops.push(stop)));
    const store = useStore.getState();
    const readVault = () => void useStore.getState().refreshVault();
    const readTunnels = () => void api.forwardStatuses().then(useStore.getState().setForwardStatuses, () => undefined);
    const readSessions = () => void api.traySessions().then((list) => !cancelled && setSessions(list), () => undefined);
    keep(listen<Settings>("settings-changed", (event) => useStore.getState().receiveSettings(event.payload)));
    keep(listen<{ id: Id; status: ForwardStatus }>("forward-status", ({ payload }) => useStore.getState().setForwardStatus(payload.id, payload.status)));
    keep(
      listen<VaultLock>("vault-lock", ({ payload }) => {
        useLock.getState().setLock(payload);
        readVault();
      }),
    );
    keep(listen("vault-changed", readVault));
    // The main window says this when its tabs or the vault changed.
    keep(
      listen<TraySession[]>("tray-sessions", ({ payload }) => {
        setSessions(payload);
        readVault();
      }),
    );
    // A click on the icon: everything read again, in case an event went by unheard.
    keep(
      listen("tray-panel-shown", () => {
        setShown((n) => n + 1);
        readVault();
        readTunnels();
        readSessions();
      }),
    );

    void (async () => {
      try {
        const info = await api.appInfo();
        if (cancelled) return;
        if (info.vaultError) throw info.vaultError;
        store.setInfo(info);
        store.setSettings(await api.settings());
        useLock.getState().setLock(await api.vaultLockStatus());
        await store.refreshVault();
        store.setForwardStatuses(await api.forwardStatuses());
        readSessions();
      } catch (error) {
        if (!cancelled) setFailure(errorMessage(error));
      }
    })();
    return () => {
      cancelled = true;
      for (const stop of stops) stop();
    };
  }, []);

  return <MenuBarContent sessions={sessions} failure={failure} shown={shown} />;
}

/** What the panel shows; `shown` changes each time it comes up. */
export function MenuBarContent({ sessions, failure, shown }: { sessions: TraySession[]; failure: string | null; shown: number }) {
  const { t } = useTranslation();
  const info = useStore((s) => s.info);
  const vault = useStore((s) => s.vault);
  const statuses = useStore((s) => s.forwardStatus);
  const locked = useLock((s) => s.lock?.locked ?? false);
  const os: Os = currentOs(info);
  const mac = os === "macos";
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  // Times move on while it is up, and are right for sessions just heard of.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => setNow(Date.now()), [sessions]);

  // Each time it comes up: from the icon, a new search, the keyboard in it.
  useEffect(() => {
    if (shown === 0) return;
    setQuery("");
    setPicked(0);
    setNow(Date.now());
    if (root.current) replay(root.current, "trayp-in");
    (search.current ?? root.current?.querySelector<HTMLElement>("[data-nav]"))?.focus();
  }, [shown]);

  // The window is as tall as what it shows (the shell keeps it on the screen).
  useEffect(() => {
    const node = content.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    let last = 0;
    const observer = new ResizeObserver(() => {
      const height = Math.ceil(node.getBoundingClientRect().height);
      if (height !== last) {
        last = height;
        void api.trayPanelResize(height).catch(() => undefined);
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const hosts = useMemo(() => new Map(vault.hosts.map((host) => [host.id, host])), [vault.hosts]);
  const found = useMemo(() => findHosts(vault.hosts, query), [vault.hosts, query]);
  const statusOf = (id: Id) => statuses[id] ?? STOPPED;
  const running = vault.forwards.filter((forward) => statusOf(forward.id).state === "active").length;
  const choice = Math.min(picked, Math.max(0, found.length - 1));

  const turn = (forward: PortForward, on: boolean) => {
    // Why it would not start is said under its name, as in the main window.
    const call = on ? api.forwardStart(forward.id) : api.forwardStop(forward.id);
    void call.catch(() => undefined);
  };

  const connect = (host: Host | undefined) => host && act("host", host.id);

  /** ↑ and ↓ go from one control to the next, as in a menu; Tab does too. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      if (query) setQuery("");
      else void api.trayPanelHide().catch(() => undefined);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    // In the search the arrows go through what it found.
    if (event.target === search.current && found.length > 0) return;
    const all = [...(root.current?.querySelectorAll<HTMLElement>("[data-nav]") ?? [])];
    if (all.length === 0) return;
    event.preventDefault();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    all[at < 0 ? 0 : (at + step + all.length) % all.length].focus();
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      connect(found[choice]);
      return;
    }
    if (found.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (choice < found.length - 1) setPicked(choice + 1);
      else {
        // Past the last host, on to what follows the search.
        const all = [...(root.current?.querySelectorAll<HTMLElement>("[data-nav]") ?? [])];
        all[all.indexOf(event.currentTarget) + 1]?.focus();
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (choice > 0) setPicked(choice - 1);
      else {
        const all = [...(root.current?.querySelectorAll<HTMLElement>("[data-nav]") ?? [])];
        all[all.indexOf(event.currentTarget) - 1]?.focus();
      }
    }
  };

  const title = mac ? t("menuBar.title") : t("menuBar.titleTray");

  return (
    <div ref={root} role="dialog" aria-label={title} className="trayp trayp-in" onKeyDown={onKeyDown}>
      <div className="sand" />
      <div ref={content} className="trayp-content">
        {failure ? (
          <p className="trayp-note text-bad">{t("menuBar.notRead", { reason: failure })}</p>
        ) : locked ? (
          <div className="trayp-note">
            <p className="text-ink2 font-medium">{t("menuBar.locked")}</p>
            <p className="text-ink3">{t("menuBar.lockedHint")}</p>
          </div>
        ) : (
          <>
              <section aria-labelledby="trayp-tunnels">
                <div className="trayp-head">
                  <h2 id="trayp-tunnels">{t("menuBar.tunnels")}</h2>
                  {vault.forwards.length > 0 && <span>{t("forwards.runningOf", { running, count: vault.forwards.length })}</span>}
                </div>
                {vault.forwards.length === 0 && <p className="trayp-empty">{t("menuBar.noRules")}</p>}
                {vault.forwards.map((forward) => (
                  <Tunnel key={forward.id} forward={forward} host={hosts.get(forward.hostId)} status={statusOf(forward.id)} onTurn={(on) => turn(forward, on)} />
                ))}
              </section>

              {sessions.length > 0 && (
                <>
                  <div aria-hidden className="trayp-rule" />
                  <section aria-labelledby="trayp-sessions">
                    <div className="trayp-head">
                      <h2 id="trayp-sessions">{t("menuBar.sessions")}</h2>
                    </div>
                    {sessions.map((session) => {
                      const time = session.since ? openFor(session.since, now) : null;
                      return (
                        <button
                          key={session.tabId}
                          type="button"
                          data-nav
                          className="trayp-item"
                          aria-label={time ? t("menuBar.sessionFor", { title: session.title, time }) : session.title}
                          onClick={() => act("tab", session.tabId)}
                        >
                          {session.color ? <HostMark color={session.color} /> : <span aria-hidden className="trayp-local" />}
                          <span className="min-w-0 flex-1 truncate" data-clip>
                            {session.title}
                          </span>
                          {time && <span className="trayp-time">{time}</span>}
                        </button>
                      );
                    })}
                  </section>
                </>
              )}

              <div aria-hidden className="trayp-rule" />
              <div className="trayp-search">
                <label className="trayp-field">
                  <Search aria-hidden size={13} strokeWidth={2} className="flex-none" />
                  <input
                    ref={search}
                    type="text"
                    role="combobox"
                    data-nav
                    aria-label={t("menuBar.search")}
                    aria-expanded={found.length > 0}
                    aria-controls="trayp-found"
                    aria-autocomplete="list"
                    aria-activedescendant={found.length > 0 ? `trayp-host-${found[choice].id}` : undefined}
                    placeholder={t("menuBar.search")}
                    spellCheck={false}
                    autoComplete="off"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setPicked(0);
                    }}
                    onKeyDown={onSearchKey}
                  />
                </label>
                {query.trim() && found.length === 0 && <p className="trayp-empty">{t("menuBar.noMatch", { query: query.trim() })}</p>}
                {found.length > 0 && (
                  <div id="trayp-found" role="listbox" aria-label={t("menuBar.found")} className="trayp-found">
                    {found.map((host, index) => (
                      <div
                        key={host.id}
                        id={`trayp-host-${host.id}`}
                        role="option"
                        aria-selected={index === choice}
                        className={cx("trayp-item trayp-option", index === choice && "trayp-option-on")}
                        onMouseMove={() => index !== choice && setPicked(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => connect(host)}
                      >
                        <HostMark color={hostColor(host)} />
                        <span className="min-w-0 flex-1 truncate" data-clip>
                          {host.label}
                        </span>
                        <span className="trayp-target min-w-0 truncate" data-clip>
                          {hostTarget(host)}
                        </span>
                        {index === choice && <kbd className="kbd">↵</kbd>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
          </>
        )}

        <div aria-hidden className="trayp-rule" />
        <nav aria-label={title}>
          <button type="button" data-nav className="trayp-item" onClick={() => act("open")}>
            <span className="flex-1">{t("menuBar.open")}</span>
          </button>
          {!locked && !failure && (
            <button type="button" data-nav className="trayp-item" onClick={() => act("forwards")}>
              <span className="flex-1">{t("menuBar.forwards")}</span>
            </button>
          )}
          <button type="button" data-nav className="trayp-item" onClick={() => act("settings")}>
            <span className="flex-1">{t("menuBar.settings")}</span>
            {mac && <span className="trayp-key">⌘,</span>}
          </button>
          <button type="button" data-nav className="trayp-item" onClick={() => act("quit")}>
            <span className="flex-1">{t("menuBar.quit")}</span>
            {mac && <span className="trayp-key">⌘Q</span>}
          </button>
        </nav>
      </div>
    </div>
  );
}

/** A tunnel: its switch, its name and route (or why it failed), its lamp. */
function Tunnel({ forward, host, status, onTurn }: { forward: PortForward; host: Host | undefined; status: ForwardStatus; onTurn(on: boolean): void }) {
  const { t } = useTranslation();
  const on = isOn(status);
  const lamp =
    status.state === "active"
      ? { tone: "good" as const, hollow: false }
      : status.state === "starting"
        ? { tone: "warn" as const, hollow: true }
        : status.state === "failed"
          ? { tone: "bad" as const, hollow: false }
          : null;
  return (
    <div className="trayp-tunnel">
      <Switch label={forward.label} on={on} onChange={onTurn} data-nav />
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <span className={cx("truncate font-medium", on ? "text-ink" : "text-ink2")} data-clip>
          {forward.label}
        </span>
        {status.state === "failed" ? (
          <span className="trayp-why" title={errorText(status.error)} data-clip>
            {errorText(status.error)}
          </span>
        ) : (
          <span className="trayp-route truncate" data-clip>
            {routeOf(forward, host)}
          </span>
        )}
      </div>
      {status.state === "failed" && (
        <Button size="xs" data-nav onClick={() => onTurn(true)}>
          {t("common.tryAgain")}
        </Button>
      )}
      {lamp && (
        <span role="img" aria-label={t(`forwards.state.${status.state}`)} className="flex flex-none">
          <Lamp tone={lamp.tone} hollow={lamp.hollow} />
        </span>
      )}
    </div>
  );
}
