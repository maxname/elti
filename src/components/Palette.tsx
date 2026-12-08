// The command palette (Cmd+K): jump to a host, run a snippet in the session in
// front, turn a tunnel on or off, or go anywhere in the vault, from the keyboard.

import {
  ArrowRightLeft,
  BookOpen,
  Braces,
  Bug,
  Columns2,
  CloudDownload,
  Download,
  Eraser,
  Keyboard,
  KeyRound,
  LayoutList,
  type LucideIcon,
  Maximize,
  Plus,
  Rows2,
  Search,
  Server,
  Settings2,
  ShieldCheck,
  SquareTerminal,
  Type,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { type ForwardStatus, type Host, type PortForward, api } from "../lib/api";
import { hostColor } from "../lib/colors";
import { type CommandId, paletteCommands } from "../lib/commands";
import { commandLine, containerShell, homeShort, newTabKeys, offered, openCounts, showEnvironmentsKeys } from "../lib/environments";
import { hostTarget } from "../lib/format";
import { t } from "../lib/i18n";
import { quickSshTarget } from "../lib/sshTarget";
import { isShortcut, shortcutText } from "../lib/shortcuts";
import { type Section, allPanes, focusedPane, notifyError, useStore } from "../lib/store";
import { startSnippet } from "../lib/snippetRun";
import { hasRecipe } from "../lib/snippetParameters";
import { askTerminal } from "../lib/terminalRequests";
import { ProfileMark } from "./ProfileMenu";
import { HostMark, Lamp, cx, useLeaveAsGhost } from "./ui";

type Group = "quick" | "environments" | "hosts" | "snippets" | "forwards" | "commands";
const GROUPS: Group[] = ["hosts", "environments", "snippets", "forwards", "commands"];
/** How many of each group show, so that one long list does not bury the rest. */
const LIMIT: Record<Group, number> = { quick: 1, hosts: 8, environments: 5, snippets: 5, forwards: 5, commands: 6 };

/** The marks of the View and Help commands (src/lib/commands.ts) among the palette's. */
const COMMAND_ICONS: Partial<Record<CommandId, LucideIcon>> = {
  splitRight: Columns2,
  splitDown: Rows2,
  nextTab: ArrowRightLeft,
  previousTab: ArrowRightLeft,
  allTabs: LayoutList,
  find: Search,
  fontBigger: Type,
  fontSmaller: Type,
  fontReset: Type,
  zoomIn: ZoomIn,
  zoomOut: ZoomOut,
  zoomReset: RotateCcw,
  fullScreen: Maximize,
  shortcuts: Keyboard,
  docs: BookOpen,
  reportIssue: Bug,
};

interface Action {
  label: string;
  run(): void;
}

interface Item {
  id: string;
  group: Group;
  title: string;
  /** Searched too, after the title, but only for the query as typed: letters strewn over an address or a script are noise. */
  detail?: string;
  mono?: boolean;
  mark: ReactNode;
  /** What an unselected row says on its right: a selected one shows its keys instead. */
  state?: ReactNode;
  primary: Action;
  secondary?: Action;
  /** Order before any query is typed; lower first. */
  rank: number;
}

interface Found {
  item: Item;
  score: number;
  /** Letters of the title the query matched. */
  marks: number[];
}

/**
 * The query's letters, in order, somewhere in `text`. Runs of letters and
 * letters at the start of a word score higher; `null` when they are not all there.
 */
export function fuzzy(query: string, text: string): { score: number; marks: number[] } | null {
  const needle = query.toLowerCase().replace(/\s+/g, "");
  if (!needle) return { score: 0, marks: [] };
  const hay = text.toLowerCase();
  const marks: number[] = [];
  let score = 0;
  let from = 0;
  for (const letter of needle) {
    const at = hay.indexOf(letter, from);
    if (at < 0) return null;
    const previous = marks[marks.length - 1];
    if (previous !== undefined && at === previous + 1) score += 3;
    if (at === 0 || /[\s._@/:-]/.test(hay[at - 1])) score += 2;
    score -= Math.min(at - from, 4) * 0.25;
    marks.push(at);
    from = at + 1;
  }
  // A shorter text that matches is the likelier one.
  return { score: score - text.length * 0.01, marks };
}

function Title({ text, marks }: { text: string; marks: number[] }) {
  if (marks.length === 0) return <>{text}</>;
  const set = new Set(marks);
  return (
    <>
      {[...text].map((letter, index) =>
        set.has(index) ? (
          <span key={index} className="font-bold underline underline-offset-2">
            {letter}
          </span>
        ) : (
          letter
        ),
      )}
    </>
  );
}

function forwardRoute(forward: PortForward, host: Host | undefined): string {
  const bind = `${forward.bindAddress}:${forward.bindPort}`;
  const through = host?.label ?? t("palette.deletedHost");
  if (forward.kind === "dynamic") return `${bind} → ${through}`;
  return `${bind} → ${through} → ${forward.destHost}:${forward.destPort}`;
}

const FORWARD_STATE: Record<ForwardStatus["state"], { tone: "good" | "warn" | "bad" | "off" }> = {
  active: { tone: "good" },
  starting: { tone: "warn" },
  failed: { tone: "bad" },
  stopped: { tone: "off" },
};

export function Palette() {
  const open = useStore((s) => s.paletteOpen);
  return open ? <PalettePanel /> : null;
}

function PalettePanel() {
  const vault = useStore((s) => s.vault);
  const environments = useStore((s) => s.environments);
  const tabs = useStore((s) => s.tabs);
  const activeTab = useStore((s) => s.activeTab);
  const forwardStatus = useStore((s) => s.forwardStatus);
  const info = useStore((s) => s.info);
  const mac = info?.capabilities.os === "macos";
  const { t, i18n } = useTranslation();

  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);

  // The keyboard comes into the query, and goes back where it was afterwards.
  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    return () => previous?.focus();
  }, []);

  const close = () => useStore.getState().setPaletteOpen(false);
  // Called up from the keyboard, so it goes as fast as it came: 90 ms (with a little to spare).
  useLeaveAsGhost(layer, 130);

  const items = useMemo<Item[]>(() => {
    const store = useStore.getState();
    const front = tabs.find((t) => t.id === activeTab);
    // In a split tab, the pane with the keyboard.
    const session = front?.kind === "terminal" && focusedPane(front).status === "open" ? front : null;
    const go = (section: Section) => store.setSection(section);
    const out: Item[] = [];

    const recent = [...vault.hosts].sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0));
    recent.forEach((host, index) => {
      const jump = vault.hosts.find((h) => h.id === host.jumpHostId);
      const connected = allPanes(tabs).some((pane) => pane.hostId === host.id && pane.status === "open");
      out.push({
        id: `host:${host.id}`,
        group: "hosts",
        title: host.label,
        detail: jump ? t("palette.via", { target: hostTarget(host), jump: jump.label }) : hostTarget(host),
        mono: true,
        mark: <HostMark color={hostColor(host)} size={9} />,
        state: connected ? (
          <span className="flex items-center gap-1.5 text-good">
            <Lamp tone="good" />
            {t("common.connected")}
          </span>
        ) : undefined,
        primary: { label: t("common.connect"), run: () => store.openTerminal(host) },
        secondary: { label: t("palette.files"), run: () => store.openFiles(host) },
        rank: index,
      });
    });

    // Profiles open in a tab (Return) or beside the terminal in front (⌘Return).
    if (info?.capabilities.localTerminal) {
      const counts = openCounts(allPanes(tabs), environments);
      offered(environments)
        // The ones opened last first; the default before those never opened.
        .sort((a, b) => (b.lastOpenedAt ?? (b.id === environments?.defaultProfile ? 1 : 0)) - (a.lastOpenedAt ?? (a.id === environments?.defaultProfile ? 1 : 0)))
        .forEach((profile, index) => {
          const line = commandLine(profile, info.home);
          const open = counts.get(profile.id) ?? 0;
          out.push({
            id: `environment:${profile.id}`,
            group: "environments",
            title: profile.name,
            detail:
              profile.group === "container"
                ? t("palette.inContainer", { shell: containerShell(profile).shell, image: profile.container?.current?.image ?? "", engine: profile.groupLabel ?? "" })
                : profile.cwd
                  ? t("palette.commandIn", { command: line, folder: homeShort(profile.cwd, info.home) })
                  : line,
            mono: true,
            mark: <ProfileMark group={profile.group} size={14} />,
            state:
              open > 0 ? (
                <span className="flex items-center gap-1.5 text-good">
                  <Lamp tone="good" />
                  {t("environments.tabsOpen", { count: open })}
                </span>
              ) : undefined,
            primary: { label: t("palette.open"), run: () => store.openEnvironment(profile.id) },
            secondary: { label: t("palette.splitRight"), run: () => store.openEnvironment(profile.id, "split") },
            rank: index,
          });
        });
    }

    // Snippets go into the session in front, so they are offered only with one.
    if (session) {
      [...vault.snippets]
        .sort((a, b) => a.name.localeCompare(b.name))
        .forEach((snippet, index) => {
          out.push({
            id: `snippet:${snippet.id}`,
            group: "snippets",
            title: snippet.name,
            detail: snippet.script.trim().split("\n", 1)[0],
            mono: true,
            mark: <Braces size={14} className="text-ink2" />,
            // Run goes the way every run goes: asking first if marked so, and noted.
            primary: { label: t("palette.run"), run: () => startSnippet(snippet, { kind: "session", tabId: session.id }) },
            secondary: hasRecipe(snippet) ? undefined : {
              label: t("palette.paste"),
              run: () => askTerminal({ tabId: session.id, kind: "type", script: snippet.script, run: false }),
            },
            rank: index,
          });
        });
    }

    vault.forwards.forEach((forward, index) => {
      const status = forwardStatus[forward.id] ?? { state: "stopped" };
      const on = status.state === "active" || status.state === "starting";
      const host = vault.hosts.find((h) => h.id === forward.hostId);
      const state = FORWARD_STATE[status.state];
      out.push({
        id: `forward:${forward.id}`,
        group: "forwards",
        title: forward.label,
        detail: forwardRoute(forward, host),
        mono: true,
        mark: <ArrowRightLeft size={14} className="text-ink2" />,
        state: (
          <span className={cx("flex items-center gap-1.5", state.tone === "good" ? "text-good" : state.tone === "bad" ? "text-bad" : "text-ink3")}>
            <Lamp tone={state.tone} hollow={state.tone === "off"} />
            {t(`forwards.state.${status.state}`)}
          </span>
        ),
        primary: {
          label: on ? t("forwards.stop") : status.state === "failed" ? t("common.tryAgain") : t("forwards.start"),
          run: function turn() {
            void (on ? api.forwardStop(forward.id) : api.forwardStart(forward.id)).catch((error) =>
              notifyError(error, { tryAgain: turn }),
            );
          },
        },
        // Running ones first.
        rank: (on ? 0 : 1000) + index,
      });
    });

    const open = t("palette.open");
    const goVerb = t("palette.go");
    const fallback = environments?.profiles.find((p) => p.id === environments.defaultProfile);
    const newTabDetail = fallback ? `${fallback.name} · ${newTabKeys(mac)}` : undefined;
    // [id, title, what Return does, icon, action, left out, detail]
    const commands: [string, string, string, ReactNode, () => void, boolean?, string?][] = [
      ["newHost", t("palette.newHost"), open, <Plus key="i" size={14} />, () => store.requestVaultSheet("newHost")],
      [
        "newLocalTerminal",
        t("palette.newLocalTerminal"),
        open,
        <SquareTerminal key="i" size={14} />,
        () => store.openEnvironment(null),
        !info?.capabilities.localTerminal,
        newTabDetail,
      ],
      [
        "importConfig",
        t("palette.importConfig"),
        open,
        <Download key="i" size={14} />,
        () => store.requestVaultSheet("importConfig"),
        !info?.capabilities.sshConfigImport,
      ],
      ["hostSources", t("palette.hostSources"), open, <CloudDownload key="i" size={14} />, () => store.openHostSources()],
      [
        "clear",
        t("palette.clearTerminal"),
        t("palette.clear"),
        <Eraser key="i" size={14} />,
        () => session && askTerminal({ tabId: session.id, kind: "clear" }),
        !session,
      ],
      ["goHosts", t("palette.goHosts"), goVerb, <Server key="i" size={14} />, () => go("hosts")],
      [
        "goEnvironments",
        t("palette.goEnvironments"),
        goVerb,
        <LayoutList key="i" size={14} />,
        () => go("environments"),
        !info?.capabilities.environments,
        showEnvironmentsKeys(mac),
      ],
      ["goForwards", t("palette.goForwards"), goVerb, <ArrowRightLeft key="i" size={14} />, () => go("forwards")],
      ["goSnippets", t("palette.goSnippets"), goVerb, <Braces key="i" size={14} />, () => go("snippets")],
      ["goKeys", t("palette.goKeys"), goVerb, <KeyRound key="i" size={14} />, () => go("keys")],
      ["goKnownHosts", t("palette.goKnownHosts"), goVerb, <ShieldCheck key="i" size={14} />, () => go("knownHosts")],
      [
        "settings",
        t("palette.settings"),
        open,
        <Settings2 key="i" size={14} />,
        function openSettings() {
          void api.settingsOpen().catch((error) => notifyError(error, { tryAgain: openSettings }));
        },
      ],
    ];
    // What the View and Help menus of a Mac hold, for every system: after the palette's own.
    for (const command of paletteCommands(t, info?.capabilities.os, front?.kind === "terminal")) {
      const Icon = COMMAND_ICONS[command.id] ?? Settings2;
      commands.push([command.id, command.title, command.id === "docs" || command.id === "reportIssue" || command.id === "shortcuts" ? open : t("palette.run"), <Icon key="i" size={14} />, command.run, false, command.keys || undefined]);
    }
    commands.forEach(([id, title, label, icon, run, hidden, detail], index) => {
      if (hidden) return;
      out.push({
        id: `command:${id}`,
        group: "commands",
        title,
        detail,
        mark: <span className="text-ink2">{icon}</span>,
        primary: { label, run },
        rank: index,
      });
    });
    return out;
    // The words are in the items, so another language makes them again.
  }, [vault, environments, tabs, activeTab, forwardStatus, info, mac, t, i18n.language]);

  const found = useMemo<Found[]>(() => {
    const typed = query.trim();
    const groups = GROUPS.map((group) => {
      const matches: Found[] = [];
      for (const item of items.filter((i) => i.group === group)) {
        if (!typed) {
          matches.push({ item, score: -item.rank, marks: [] });
          continue;
        }
        const title = fuzzy(typed, item.title);
        if (title) {
          matches.push({ item, score: title.score + 10, marks: title.marks });
          continue;
        }
        const at = item.detail?.toLowerCase().indexOf(typed.toLowerCase()) ?? -1;
        if (at >= 0) matches.push({ item, score: typed.length - at * 0.05, marks: [] });
      }
      matches.sort((a, b) => b.score - a.score);
      // Before anything is typed, places to go are only a few keys away anyway.
      const limit = !typed && group === "commands" ? 4 : LIMIT[group];
      return matches.slice(0, limit);
    });
    // Once something is typed, the group with the best match comes first, so that the
    // top row, the one Return runs, is the best match there is.
    if (typed) groups.sort((a, b) => (b[0]?.score ?? -Infinity) - (a[0]?.score ?? -Infinity));
    const matches = groups.flat();
    const target = quickSshTarget(query);
    if (target) {
      matches.unshift({
        item: {
          id: "quick",
          group: "quick",
          title: t("palette.connectTo", { target: hostTarget(target) }),
          mark: <Server size={14} className="text-ink2" />,
          primary: { label: t("common.connect"), run: () => useStore.getState().openQuickSsh(target) },
          rank: 0,
        },
        score: Infinity,
        marks: [],
      });
    }
    return matches;
  }, [items, query, t]);

  // A new query starts from the top.
  useEffect(() => setSelected(0), [query]);
  const current = found[Math.min(selected, found.length - 1)];

  // The selected row stays in sight.
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const runAction = (entry: Found | undefined, secondary: boolean) => {
    const action = secondary ? entry?.item.secondary : entry?.item.primary;
    if (!action) return;
    close();
    action.run();
  };

  const second = shortcutText("paletteSecond", mac);
  const typed = query.trim();
  const shownQuery = typed.length > 256 ? `${typed.slice(0, 256)}…` : typed;
  let lastGroup: Group | null = null;

  const root = document.getElementById("overlay");
  if (!root) return null;

  return createPortal(
    <div ref={layer} className="palette-layer pointer-events-auto absolute inset-0 z-50" onMouseDown={close}>
      <div
        role="dialog"
        aria-label={t("palette.label")}
        className="palette"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (found.length === 0) return;
            const by = event.key === "ArrowDown" ? 1 : -1;
            setSelected((at) => (Math.min(at, found.length - 1) + by + found.length) % found.length);
          } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            runAction(current, isShortcut(event, "paletteSecond", mac));
          }
        }}
      >
        <div className="sand" />
        <div className="flex h-[52px] flex-none items-center gap-3 border-b border-edge px-4">
          <Search size={17} className="flex-none text-ink3" style={{ strokeWidth: 2 }} />
          <input
            ref={input}
            type="text"
            role="combobox"
            aria-expanded
            aria-controls="palette-results"
            aria-activedescendant={current ? `palette-${current.item.id}` : undefined}
            value={query}
            placeholder={t("palette.placeholder")}
            aria-label={t("palette.placeholder")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="h-[30px] min-w-0 flex-1 border-0 bg-transparent p-0 text-[17px] text-ink outline-0 placeholder:text-ink3"
            onChange={(event) => setQuery(event.target.value)}
          />
          <kbd className="kbd">esc</kbd>
        </div>

        <div ref={list} id="palette-results" role="listbox" aria-label={t("palette.results")} className="min-h-0 flex-1 overflow-y-auto pb-1.5">
          {found.length === 0 && (
            <p className="px-4 py-6 text-center text-[13px] break-words text-ink3">{t("palette.nothingMatches", { query: shownQuery })}</p>
          )}
          {found.map((entry, index) => {
            const header = entry.item.group !== lastGroup ? entry.item.group : null;
            lastGroup = entry.item.group;
            const isSelected = entry === current;
            return (
              <div key={entry.item.id}>
                {header && (
                  <div className="px-3.5 pt-[9px] pb-1 text-[11px] leading-[14px] font-semibold text-ink3">{t(`palette.groups.${header}`)}</div>
                )}
                <div
                  id={`palette-${entry.item.id}`}
                  role="option"
                  aria-selected={isSelected}
                  className={cx("palette-row", isSelected && "palette-row-on")}
                  onMouseMove={() => index !== selected && setSelected(index)}
                  onClick={(event) => runAction(entry, mac ? event.metaKey : event.ctrlKey)}
                >
                  <span className="flex w-4 flex-none justify-center">{entry.item.mark}</span>
                  <span
                    className={cx("text-[13px] font-medium whitespace-nowrap", entry.item.group === "quick" ? "min-w-0 truncate" : "flex-none")}
                    title={entry.item.group === "quick" ? entry.item.title : undefined}
                  >
                    <Title text={entry.item.title} marks={entry.marks} />
                  </span>
                  <span className={cx("min-w-0 flex-1 truncate text-[12px] text-ink3", entry.item.mono && "font-mono text-[11.5px]")}>
                    {entry.item.detail}
                  </span>
                  {isSelected ? (
                    <span aria-hidden className="flex flex-none items-center gap-2.5 text-[11px] text-ink2">
                      <span className="flex items-center gap-1.5">
                        {entry.item.primary.label}
                        <kbd className="kbd">↵</kbd>
                      </span>
                      {entry.item.secondary && (
                        <span className="flex items-center gap-1.5">
                          {entry.item.secondary.label}
                          <kbd className="kbd">{second}</kbd>
                        </span>
                      )}
                    </span>
                  ) : (
                    entry.item.state && <span className="flex-none text-[11px]">{entry.item.state}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="bar-foot flex h-[30px] flex-none items-center gap-4 px-4 text-[11px] text-ink2">
          <span className="flex items-center gap-1.5">
            <kbd className="kbd">↑</kbd>
            <kbd className="kbd">↓</kbd>
            {t("palette.move")}
          </span>
          {current && (
            <span className="flex items-center gap-1.5">
              <kbd className="kbd">↵</kbd>
              {current.item.primary.label}
            </span>
          )}
          {current?.item.secondary && (
            <span className="flex items-center gap-1.5">
              <kbd className="kbd">{second}</kbd>
              {current.item.secondary.label}
            </span>
          )}
          <span className="flex-1" />
          <span className="tnum">{t("palette.resultCount", { count: found.length })}</span>
        </div>
      </div>
    </div>,
    root,
  );
}
