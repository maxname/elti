// A terminal pane's name as the tab, the title bar and the status bar show
// it: the program, or the folder, then the branch and the environment (see
// src/lib/tabName.ts), and the icon of a program that has one.

import { Activity, BookOpen, Code, Container, FilePen, GitBranch, Database, Hammer, Hexagon, type LucideProps, Network, PanelsTopLeft } from "lucide-react";
import { type ComponentType, useEffect, useLayoutEffect, useRef, useState } from "react";

import { ALL_OF_IT, api } from "../../lib/api";
import { t } from "../../lib/i18n";
import { type TerminalPane, paneTitle, useStore } from "../../lib/store";
import { type NameParts, type ProgramKind, SEPARATOR, fitName, nameParts } from "../../lib/tabName";
import { cx } from "../ui";
import { patchPane } from "./shellReports";

/** The parts of `pane`'s name, with what the settings say a tab shows. */
export function usePaneName(pane: TerminalPane): NameParts {
  const shows = useStore((s) => s.settings.terminal.tabShows ?? ALL_OF_IT);
  const home = useStore((s) => s.info?.home);
  return paneName(pane, shows, home);
}

export function paneName(pane: TerminalPane, shows = ALL_OF_IT, home?: string): NameParts {
  const ssh = pane.hostId !== null || !!pane.quickTarget;
  const remote = ssh || !!pane.kubernetes;
  const open = pane.status === "open";
  return nameParts(
    {
      ...pane,
      // An ended shell runs nothing.
      program: open ? pane.program : null,
      command: open ? pane.command : null,
    },
    {
      environment: paneTitle(pane),
      remote,
      home: remote ? undefined : home,
      user: ssh ? pane.target.slice(0, pane.target.lastIndexOf("@")) || undefined : undefined,
      shows,
    },
  );
}

const ICONS: Record<ProgramKind, ComponentType<LucideProps>> = {
  editor: FilePen,
  monitor: Activity,
  container: Container,
  python: Code,
  node: Hexagon,
  remote: Network,
  pager: BookOpen,
  git: GitBranch,
  database: Database,
  build: Hammer,
  multiplexer: PanelsTopLeft,
};

/** The icon of a program that has one. */
export function ProgramIcon({ kind, size = 13, className }: { kind: ProgramKind; size?: number; className?: string }) {
  const Icon = ICONS[kind];
  return <Icon size={size} aria-hidden className={cx("flex-none", className)} style={{ strokeWidth: 1.9 }} />;
}

/** What the tooltip of a tab or a title says: all of the name, a line for each part. */
export function nameLines(parts: NameParts, where: string): string {
  const lines = [parts.mains[0]];
  if (parts.folder && parts.mainIs !== "folder") lines.push(t("tabs.name.folder", { folder: parts.folder }));
  if (parts.program && parts.mainIs === "program" && parts.command && parts.command !== parts.program) lines.push(t("tabs.name.running", { command: parts.command }));
  if (parts.branch) lines.push(parts.detached ? t("tabs.name.detached", { commit: parts.branch }) : t("tabs.name.branch", { branch: parts.branch }));
  lines.push(parts.mainIs === "environment" ? where : `${parts.environment} (${where})`);
  return lines.join("\n");
}

/** How often the branch of a folder here is read again, for a checkout made in another window. */
const BRANCH_EVERY = 3000;

/**
 * Keeps the Git branch of a local pane's folder on it, as the repository's
 * HEAD has it: when the folder changes, when a program ends (a checkout), and
 * every few seconds. The core reads the file, never runs git.
 */
export function useLocalBranch(pane: TerminalPane): void {
  const wanted = useStore((s) => (s.settings.terminal.tabShows ?? ALL_OF_IT).branch);
  const local = pane.hostId === null && !pane.quickTarget && !pane.kubernetes;
  const folder = local && pane.status === "open" ? pane.seenCwd || pane.cwd || null : null;
  const program = pane.program ?? null;
  useEffect(() => {
    if (!local) return;
    if (!folder || !wanted) {
      patchPane(pane.id, { branch: null, detached: false });
      return;
    }
    let stopped = false;
    const ask = () =>
      api.gitHead(folder).then(
        (head) => stopped || patchPane(pane.id, { branch: head?.name ?? null, detached: head?.detached ?? false }),
        () => undefined,
      );
    void ask();
    const timer = setInterval(() => void ask(), BRANCH_EVERY);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [pane.id, local, folder, program, wanted]);
}

let canvas: CanvasRenderingContext2D | null | undefined;

/** How wide `text` is in the font of `element`. */
function textWidth(text: string, font: string): number {
  if (canvas === undefined) {
    canvas = typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent) ? null : document.createElement("canvas").getContext("2d");
  }
  if (!canvas) return text.length * 7;
  canvas.font = font;
  return canvas.measureText(text).width;
}

/**
 * A tab's name in the room it has: the main word, then the rest quieter.
 * Short of room the rest gives way from the end, then a folder is shortened
 * in the middle (`~/p/…/api`); the tooltip has all of it.
 */
export function TabName({ parts }: { parts: NameParts }) {
  const label = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  const [, setFonts] = useState(0);
  useLayoutEffect(() => {
    // The tab's button: its own ref is not set yet while this runs (a child's effects come first).
    const box = label.current?.parentElement;
    if (!box || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const style = getComputedStyle(box);
      const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const gap = parseFloat(style.columnGap) || 0;
      // What else is in the tab's button: its icon (an <svg>, which has no offsetWidth).
      let others = 0;
      for (const child of Array.from(box.children)) if (child !== label.current) others += child.getBoundingClientRect().width + gap;
      setWidth(Math.max(0, box.clientWidth - padding - others));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    // The interface's font may come after the name was first fitted, in a fallback's widths.
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    const refit = () => setFonts((n) => n + 1);
    fonts?.addEventListener?.("loadingdone", refit);
    void fonts?.ready?.then(refit);
    return () => {
      observer.disconnect();
      fonts?.removeEventListener?.("loadingdone", refit);
    };
  }, []);
  const font = () => {
    const element = label.current;
    if (!element) return "12px sans-serif";
    const style = getComputedStyle(element);
    return `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  };
  const fitted = width > 0 ? fitName(parts, width, (main, secondary) => textWidth(main + secondary.map((part) => SEPARATOR + part).join(""), font())) : { main: parts.mains[0], secondary: parts.secondary };
  return (
    <span ref={label} className="min-w-0 truncate">
      {fitted.main}
      {fitted.secondary.map((part, index) => (
        <span key={index} className="tab-secondary">
          {SEPARATOR}
          {part}
        </span>
      ))}
    </span>
  );
}

/** The branch as the bars show it: its icon and name. */
export function BranchMark({ name, size = 12 }: { name: string; size?: number }) {
  return (
    <>
      <GitBranch size={size} aria-hidden className="flex-none text-ink3" style={{ strokeWidth: 2 }} />
      <span data-clip className="truncate">
        {name}
      </span>
    </>
  );
}
