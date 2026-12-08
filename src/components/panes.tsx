// What a pane is built from: a table with column headers, the inspector
// beside it, the strips under them and the status bar at the bottom.

import { ChevronDown, ChevronUp, Minus, Plus } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";

import { type MenuPlace, SEPARATOR, isMenuKey } from "../lib/contextMenu";
import { type Folding, closeGroup, foldingOf, openGroup, settle } from "../lib/motion";
import { type PaneSide, clearToggled, isToggled, markToggled, slideIn, slideOut } from "../lib/paneMotion";
import type { TableSort } from "../lib/sort";
import { useStore } from "../lib/store";
import { pointOf, useContextMenu } from "./ContextMenu";
import { type Column, ColumnResize, TableColumns, columnStyle, useTableLayout } from "./TableColumns";
import { MessageHistoryButton } from "./MessageHistory";
import { NoticeLine } from "./Notice";
import { AppMark, cx } from "./ui";

// ---- tables ------------------------------------------------------------------

export type { Column } from "./TableColumns";

/**
 * The header of a table. With `sort`, the header of each column the table can
 * be sorted by is a button: a click (or Enter, or Space) sorts by it
 * ascending, the next descending, the next gives the table its own order back.
 * The column the rows are ordered by is written in the first ink and carries
 * the arrow, down while ascending (docs/ui-rules.md §8).
 */
export function TableHeader<K extends string>({ columns, sort }: { columns: Column[]; sort?: TableSort<K> }) {
  const { t } = useTranslation();
  const layout = useTableLayout();
  const menu = useContextMenu();
  const visible = columns.filter((column) => !layout?.hidden(column));

  const openColumns = (header: HTMLElement, at: MenuPlace, keyboard: boolean) => {
    if (!layout) return;
    menu.open(t("tableColumns.title"), at, [
      ...columns.map((column) => {
        const hidden = layout.hidden(column);
        return {
          id: column.label,
          label: t(column.label),
          checked: !hidden,
          disabled: !hidden && visible.length === 1,
          run: () => {
            if (!hidden && document.activeElement?.closest("[data-column]")?.getAttribute("data-column") === column.label) {
              header.closest<HTMLElement>('[role="table"], [role="grid"]')?.focus({ preventScroll: true });
            }
            layout.toggleColumn(column);
          },
        };
      }),
      SEPARATOR,
      { id: "reset", label: t("tableColumns.reset"), run: layout.reset, disabled: Object.keys(layout.preferences).length === 0 },
    ], keyboard);
  };

  return (
    <div
      role="row"
      className="th bar th-sticky"
      onContextMenu={layout ? (event) => {
        if (event.defaultPrevented) return;
        event.stopPropagation();
        openColumns(event.currentTarget, pointOf(event), false);
      } : undefined}
    >
      {visible.map((column) => {
        const key = sort?.keyOf(column);
        const direction = key !== undefined && sort?.order?.column === key ? sort.order.direction : undefined;
        const label = <span className="truncate">{t(column.label)}</span>;
        const arrow =
          direction &&
          (direction === "ascending" ? (
            <ChevronDown aria-hidden size={10} className="flex-none text-ink2" style={{ strokeWidth: 2.4 }} />
          ) : (
            <ChevronUp aria-hidden size={10} className="flex-none text-ink2" style={{ strokeWidth: 2.4 }} />
          ));
        return (
          <div
            key={column.label}
            role="columnheader"
            aria-label={layout ? t(column.label) : undefined}
            aria-sort={direction}
            data-column={layout ? column.label : undefined}
            title={layout ? t(column.label) : undefined}
            style={columnStyle(column, layout)}
            className={cx(layout && "column-adjustable", direction && "text-ink")}
            onKeyDown={layout ? (event) => {
              if (!isMenuKey(event)) return;
              event.preventDefault();
              event.stopPropagation();
              openColumns(event.currentTarget, event.currentTarget, true);
            } : undefined}
          >
            {key === undefined ? (
              label
            ) : (
              <button
                type="button"
                className="th-sort"
                // A click leaves the keyboard with the list, and its selection lit; Tab still reaches the header.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => sort?.toggle(key)}
              >
                {label}
                {arrow}
              </button>
            )}
            {layout && <ColumnResize column={column} layout={layout} />}
          </div>
        );
      })}
      {menu.element}
    </div>
  );
}

/** A cell under `column`. `row` lays its children out in a line. */
export function Cell({
  column,
  row,
  role = "cell",
  className,
  children,
  title,
  clip,
}: {
  column: Column;
  row?: boolean;
  /** The user's own text (an address, a path, a command), which may end in an ellipsis; words of the interface may not. */
  clip?: boolean;
  role?: "cell" | "gridcell";
  className?: string;
  children?: ReactNode;
  title?: string;
}) {
  const layout = useTableLayout();
  if (layout?.hidden(column)) return null;
  const full = title ?? (typeof children === "string" || typeof children === "number" ? String(children) : undefined);
  return (
    <div
      role={role}
      title={full}
      data-clip={clip || undefined}
      data-column={layout ? column.label : undefined}
      onMouseEnter={layout && full === undefined ? (event) => {
        // Composite cells can contain marks, tags, or controls in addition to the value.
        const cell = event.currentTarget;
        cell.title = cell.textContent ?? "";
      } : undefined}
      onMouseLeave={layout && full === undefined ? (event) => event.currentTarget.removeAttribute("title") : undefined}
      style={columnStyle(column, layout)}
      className={cx(row && "flex items-center gap-[7px]", "tnum", className)}
    >
      {children}
    </div>
  );
}

/** Clicks on a control inside a row belong to the control, not to the row. */
function onControl(event: MouseEvent): boolean {
  return event.target instanceof Element && event.target.closest("button, input, select, a") !== null;
}

export function Row({
  id,
  selected,
  alt,
  height,
  className,
  onSelect,
  onPress,
  onActivate,
  children,
}: {
  id: string;
  selected: boolean;
  /** Every second row is a tone lighter. */
  alt?: boolean;
  height?: number;
  className?: string;
  onSelect(event: MouseEvent): void;
  /** The pointer went down on the row, before it is selected: where a drag of it starts (src/lib/rowDrag.ts). */
  onPress?(event: PointerEvent): void;
  /** The row's main action: a double click, or Enter. */
  onActivate?(): void;
  children: ReactNode;
}) {
  return (
    <div
      role="row"
      data-row={id}
      aria-selected={selected}
      className={cx("tr", alt && "tr-alt", className)}
      style={height ? { height } : undefined}
      onPointerDown={
        onPress &&
        ((event) => {
          if (!onControl(event)) onPress(event);
        })
      }
      onMouseDown={(event) => {
        if (!onControl(event) && event.button === 0) onSelect(event);
      }}
      onDoubleClick={(event) => {
        if (!onControl(event)) onActivate?.();
      }}
    >
      {children}
    </div>
  );
}

/**
 * A list that fills its pane and owns the keyboard while it has the focus:
 * arrows move the selection, Enter does the selected row's main action.
 * The selection glows only while the keyboard is here.
 */
export function List<K extends string>({
  label,
  ids,
  selected,
  picked,
  onSelect,
  onExtend,
  onSelectAll,
  onActivate,
  onDelete,
  onMenu,
  table,
  columns,
  sort,
  rowHeight = 28,
  focusOnMount,
  empty,
  children,
}: {
  label: string;
  /** Row ids in the order they are shown. */
  ids: string[];
  selected: string | null;
  /**
   * In a list that takes several rows at once: all the selected ones.
   * `selected` is then the row the keyboard is on (src/lib/selection.ts).
   */
  picked?: ReadonlySet<string>;
  onSelect(id: string | null): void;
  /** Shift with an arrow, Home or End: the selection reaches to row `id`. */
  onExtend?(id: string): void;
  /** Cmd+A or Ctrl+A. */
  onSelectAll?(): void;
  onActivate?(id: string): void;
  onDelete?(id: string): void;
  /**
   * The context menu of row `id` is asked for: by a right click, at the
   * pointer, or by the menu key or Shift+F10, at the selected row
   * (`keyboard`). The row is selected first.
   */
  onMenu?(id: string, at: MenuPlace, keyboard: boolean): void;
  table: string;
  columns: Column[];
  sort?: TableSort<K>;
  rowHeight?: number;
  focusOnMount?: boolean;
  /** Shown when there are no rows, on a plain ground: with no rows the stripes have nothing to carry. */
  empty?: ReactNode;
  children: ReactNode;
}) {
  const node = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focusOnMount) node.current?.focus();
  }, [focusOnMount]);

  // The keys of a list: `list*` in src/lib/shortcuts.ts, where the site lists them.
  const keyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    const at = selected ? ids.indexOf(selected) : -1;
    let next = at;
    if (onSelectAll && event.key.toLowerCase() === "a" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      onSelectAll();
      return;
    }
    // Esc leaves one row of several selected: the one the keyboard is on.
    if (event.key === "Escape" && picked && picked.size > 1) {
      event.preventDefault();
      event.stopPropagation();
      onSelect(selected);
      return;
    }
    if (event.key === "ArrowDown") next = Math.min(ids.length - 1, at + 1);
    else if (event.key === "ArrowUp") next = at < 0 ? ids.length - 1 : Math.max(0, at - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = ids.length - 1;
    else if (isMenuKey(event)) {
      const row = selected ? node.current?.querySelector(`[data-row="${CSS.escape(selected)}"]`) : null;
      if (!selected || !row || !onMenu) return;
      event.preventDefault();
      row.scrollIntoView?.({ block: "nearest" });
      onMenu(selected, row, true);
      return;
    } else if (event.key === "Enter" && selected) {
      event.preventDefault();
      onActivate?.(selected);
      return;
    } else if ((event.key === "Backspace" || event.key === "Delete") && selected && onDelete) {
      event.preventDefault();
      onDelete(selected);
      return;
    } else return;
    event.preventDefault();
    if (ids.length === 0 || next === at) return;
    if (event.shiftKey && onExtend) onExtend(ids[next]);
    else onSelect(ids[next]);
    node.current?.querySelector(`[data-row="${CSS.escape(ids[next])}"]`)?.scrollIntoView({ block: "nearest" });
  };

  // A right click on a row selects it and asks for its menu; a field in a row keeps the system's.
  const contextMenu = (event: MouseEvent) => {
    const row = event.target instanceof Element ? event.target.closest("[data-row]") : null;
    const id = row?.getAttribute("data-row");
    if (!onMenu || !row || !id || !ids.includes(id) || (event.target as Element).closest("input, textarea")) return;
    event.preventDefault();
    node.current?.focus({ preventScroll: true });
    // A right click on one of several selected rows keeps them: the menu is of them all.
    if (picked ? !picked.has(id) : id !== selected) onSelect(id);
    onMenu(id, { x: event.clientX, y: event.clientY }, false);
  };

  return (
    <div
      ref={node}
      role="table"
      aria-label={label}
      data-multi={picked ? "" : undefined}
      tabIndex={0}
      onKeyDown={keyDown}
      onContextMenu={onMenu ? contextMenu : undefined}
      className="list relative flex min-h-0 flex-1 flex-col overflow-auto outline-none"
    >
      <TableColumns key={table} table={table} columns={columns}>
        <TableHeader columns={columns} sort={sort} />
        {children}
        <div
          aria-hidden
          className={cx("filler", ids.length % 2 === 1 && "filler-odd", ids.length === 0 && !!empty && "filler-plain")}
          style={{ "--row": `${rowHeight}px` } as CSSProperties}
          onMouseDown={() => onSelect(null)}
        />
      </TableColumns>
      {empty && <div className="pointer-events-none absolute inset-x-0 top-[23px] bottom-0 flex items-center justify-center">{empty}</div>}
    </div>
  );
}

/** A group inside a table: a triangle, a name, a count, and its own small actions. */
export function GroupRow({
  name,
  count,
  open,
  onToggle,
  mark,
  note,
  drop,
  children,
}: {
  name: string;
  /** What can be dropped on the group, and what the drop is told it landed on (src/lib/rowDrag.ts). */
  drop?: { kind: string; id: string };
  /** Left out where there is nothing to count: an engine that did not answer. */
  count?: number;
  open: boolean;
  onToggle(): void;
  /** A small icon before the name. */
  mark?: ReactNode;
  /** Where the group comes from, at the far end, faint: "from $SHELL and /etc/shells". */
  note?: ReactNode;
  children?: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  // Set when this row's own button changed `open`: only then does the group move. `null` opens or closes at once.
  const asked = useRef<Folding | null | undefined>(undefined);

  useLayoutEffect(() => {
    const node = row.current;
    const folding = asked.current;
    asked.current = undefined;
    if (!node || folding === undefined) return;
    if (open) openGroup(node);
    else closeGroup(node, folding);
  }, [open]);

  useLayoutEffect(() => {
    const node = row.current;
    return () => {
      if (node) settle(node);
    };
  }, []);

  const toggle = () => {
    const node = row.current;
    if (node) {
      // A second click while the group moves starts from where things will end up.
      settle(node);
      const ask = open ? foldingOf(node) : null;
      asked.current = ask;
      // A click the parent ignored must not make some later change of `open` move.
      setTimeout(() => {
        if (asked.current === ask) asked.current = undefined;
      });
    }
    onToggle();
  };

  return (
    <div ref={row} role="row" className="gr group/gr" data-drop={drop?.kind} data-drop-id={drop?.id}>
      <button type="button" aria-expanded={open} onClick={toggle} className="flex min-w-0 items-center gap-1.5">
        <span aria-hidden className={cx("gr-tri", !open && "gr-tri-closed")}>
          <svg width="9" height="9" viewBox="0 0 10 10" className="block fill-ink3">
            <path d="M1 2.5h8L5 8.5Z" />
          </svg>
        </span>
        {mark}
        <span className="truncate">{name}</span>
        {count !== undefined && <span className="tnum font-normal text-ink3">{count}</span>}
      </button>
      <span className="flex-1" />
      {note && <span className="truncate font-normal text-ink3 group-focus-within/gr:hidden group-hover/gr:hidden">{note}</span>}
      <span className="hidden items-center gap-1 group-focus-within/gr:flex group-hover/gr:flex">{children}</span>
    </div>
  );
}

/** A note laid over an empty table. */
export function ListNote({ children }: { children: ReactNode }) {
  return <p className="pointer-events-auto max-w-[360px] px-6 text-center text-[13px] leading-[18px] text-ink3">{children}</p>;
}

/** The strip under a pane. */
export function PaneFooter({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cx("bar-foot tnum flex min-h-7 flex-none items-center gap-2 pr-2 pl-2.5 text-[11px] text-ink2", className)}>
      {children}
    </div>
  );
}

/** Joined buttons under a list: add, remove. */
export function AddRemove({
  addLabel,
  removeLabel,
  onAdd,
  onRemove,
}: {
  addLabel: string;
  removeLabel: string;
  onAdd?(): void;
  onRemove?(): void;
}) {
  return (
    <div className="joined">
      <button type="button" aria-label={addLabel} title={addLabel} disabled={!onAdd} onClick={onAdd}>
        <Plus size={13} style={{ strokeWidth: 2 }} />
      </button>
      <button type="button" aria-label={removeLabel} title={removeLabel} disabled={!onRemove} onClick={onRemove}>
        <Minus size={13} style={{ strokeWidth: 2 }} />
      </button>
    </div>
  );
}

// ---- panes that come and go ----------------------------------------------------

/**
 * Says, while its owner renders, whether pane `name` is shown. When that has
 * changed since the last render, the pane coming or going in this commit
 * travels (see usePaneSlide); a pane that arrives or leaves with its whole
 * screen does not. `name` is unique among the panes on screen at once.
 */
export function usePaneToggle(name: string, open: boolean): void {
  const last = useRef<boolean | null>(null);
  // Marked while rendering: the pane's own layout effect, which runs before
  // the owner's below, reads it.
  if (last.current !== null && last.current !== open) markToggled(name);
  last.current = open;
  useLayoutEffect(() => clearToggled(name));
}

/**
 * Pane `name` (the element `ref` points at) comes in from its side of the
 * window when it is shown and goes out that way when it is hidden, while what
 * is beside it takes the room (docs/ui-rules.md, section 15, "Панель"). Its
 * owner calls usePaneToggle with the same name.
 */
export function usePaneSlide(ref: RefObject<HTMLElement | null>, name: string, side: PaneSide): void {
  useLayoutEffect(() => {
    const node = ref.current;
    if (node && isToggled(name)) slideIn(node, name, side);
    return () => {
      if (node && isToggled(name)) slideOut(node, name, side);
    };
  }, [ref, name, side]);
}

// ---- inspector ---------------------------------------------------------------

/** The fixed widths beside a list (docs/ui-rules.md, "Ширины"; App.tsx lays out the sidebar). */
const SIDEBAR_WIDTH = 212;
const INSPECTOR_WIDTH = 300;
/**
 * Narrower than this a list shows little more than names, so the inspector
 * steps aside. (Tables keep a wider minimum of their own and scroll sideways
 * below it.)
 */
const LIST_MIN_WIDTH = 420;

function onResize(change: () => void) {
  window.addEventListener("resize", change);
  return () => window.removeEventListener("resize", change);
}

/**
 * Whether the inspector is on screen, and what its toolbar button does. The
 * inspector gives way while the window is too narrow to keep a usable list
 * beside it, and comes back when the window is widened. Asking for it while
 * there is no room makes room by hiding the sidebar.
 */
export function useInspector(): { open: boolean; toggle(): void } {
  const wanted = useStore((s) => s.inspectorOpen);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const width = useSyncExternalStore(onResize, () => window.innerWidth);
  const fits = width - (sidebarOpen ? SIDEBAR_WIDTH : 0) - INSPECTOR_WIDTH >= LIST_MIN_WIDTH;
  const open = wanted && fits;
  usePaneToggle("inspector", open);

  const toggle = () => {
    const { toggleInspector, toggleSidebar } = useStore.getState();
    if (open) return toggleInspector();
    if (!wanted) toggleInspector();
    if (!fits && sidebarOpen) toggleSidebar();
  };
  return { open, toggle };
}

/** Facts about what is selected and its most frequent actions. Editing happens in a sheet. */
export function Inspector({ label, children }: { label: string; children: ReactNode }) {
  const pane = useRef<HTMLElement>(null);
  usePaneSlide(pane, "inspector", "right");
  return (
    <aside ref={pane} aria-label={label} className="flex w-[300px] flex-none flex-col overflow-y-auto border-l border-edge bg-panel">
      {children}
    </aside>
  );
}

/** The top of an inspector: what is selected, a line about it, and its actions. */
export function InspectorHead({
  mark,
  title,
  detail,
  children,
}: {
  mark?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-none flex-col gap-1 p-3.5">
      <div className="flex items-center gap-2">
        {mark}
        <h2 className="selectable min-w-0 truncate text-[15px] leading-5 font-semibold">{title}</h2>
      </div>
      {detail && <div className="text-[12px] leading-4 text-ink2">{detail}</div>}
      {/* The actions wrap onto a second line where their words are long (Russian), rather than run off the edge. */}
      {children && <div className="mt-2 flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

export function InspectorSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-none flex-col border-t border-edge pb-3 shadow-[inset_0_1px_0_var(--color-lit)]">
      <h3 className="px-3.5 pt-2.5 pb-[5px] text-[11px] leading-[14px] font-semibold text-ink3">{title}</h3>
      {children}
    </section>
  );
}

/** A fact: its name on the left, right-aligned, and the value. */
export function Fact({
  label,
  mono,
  faint,
  children,
}: {
  label: string;
  mono?: boolean;
  faint?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-2.5 px-3.5 py-0.5 text-[12px] leading-[18px]">
      {/* One line, in a column as wide as the language's longest name of a fact needs (--fact-label in styles.css). */}
      <span className="w-(--fact-label) flex-none text-right whitespace-nowrap text-ink3">{label}</span>
      <span className={cx("selectable min-w-0 flex-1 wrap-break-word", mono && "font-mono text-[11.5px]", faint ? "text-ink3" : "text-ink")}>
        {children}
      </span>
    </div>
  );
}

/** What an inspector says when nothing is selected. */
export function InspectorEmpty({ children }: { children: ReactNode }) {
  return <p className="px-6 pt-10 text-center text-[12px] leading-4 text-ink3">{children}</p>;
}

// ---- status bar --------------------------------------------------------------

export function StatusItem({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <span className={cx("flex min-w-0 items-center gap-1.5 whitespace-nowrap", className)} title={title}>
      {children}
    </span>
  );
}

function joined(items: ReactNode[]): ReactNode[] {
  return items.filter(Boolean).flatMap((item, index) =>
    index
      ? [<span key={`rule-${index}`} aria-hidden className="h-3 w-px flex-none bg-sep" />, <span key={index} className="contents">{item}</span>]
      : [<span key={index} className="contents">{item}</span>],
  );
}

/**
 * The strip at the bottom of the window: state on the left (a lamp and a
 * word), facts on the right. How the last action went is said here too.
 */
export function StatusBar({ left, right = [] }: { left: ReactNode[]; right?: ReactNode[] }) {
  const notice = useStore((s) => s.notice);

  return (
    <footer className="bar-foot tnum flex min-h-6 flex-none items-center gap-x-2.5 overflow-hidden px-3 text-[11px] leading-[14px] text-ink2">
      {notice ? <NoticeLine /> : joined(left)}
      <span className="min-w-0 flex-1" />
      {joined(right)}
      <MessageHistoryButton />
    </footer>
  );
}

// ---- empty state -------------------------------------------------------------

/** An invitation to act: a title, one paragraph, one default button and one plain one. */
export function EmptyState({
  title,
  children,
  actions,
  footnote,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  footnote?: ReactNode;
}) {
  return (
    // Measures from Empty.dc.html. The deeper bottom padding sets the block a little above the middle of the pane.
    <div className="pointer-events-auto flex max-w-[480px] flex-col items-center gap-2 px-6 pt-6 pb-24 text-center">
      <AppMark size={44} className="text-faint" />
      <h2 className="mt-2.5 text-[17px] leading-[22px] font-semibold">{title}</h2>
      <p className="max-w-[400px] text-[13px] leading-[18px] text-balance text-ink2">{children}</p>
      {actions && <div className="mt-2.5 flex flex-wrap justify-center gap-2">{actions}</div>}
      {footnote && <p className="mt-3.5 max-w-[400px] text-[11px] leading-4 text-ink3">{footnote}</p>}
    </div>
  );
}
