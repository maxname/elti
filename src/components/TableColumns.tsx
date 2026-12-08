import type { ParseKeys } from "i18next";
import {
  type CSSProperties,
  type ReactNode,
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { type Language, language } from "../lib/i18n";
import {
  type ColumnPreferences,
  MAX_COLUMN_WIDTH,
  clampColumnWidth,
  columnFloor,
  useColumnPreferences,
  widthForKey,
} from "../lib/tableColumns";

export interface Column {
  /** Stable column identifier and key of the translated header. */
  label: ParseKeys;
  /** A flexible column as a CSS flex value. Otherwise width is in pixels. */
  flex?: string;
  width?: number;
  widths?: Partial<Record<Language, number>>;
  /** Minimum width in CSS pixels, including the cell's padding. */
  min?: number;
  align?: "right";
}

interface TableLayout {
  preferences: ColumnPreferences;
  hidden(column: Column): boolean;
  preview: { label: ParseKeys; width: number } | null;
  setPreview(value: TableLayout["preview"]): void;
  saveWidth(column: Column, width: number): void;
  toggleColumn(column: Column): void;
  reset(): void;
}

const Layout = createContext<TableLayout | null>(null);

export function useTableLayout() {
  return useContext(Layout);
}

function fixedWidth(column: Column): number | undefined {
  return column.flex ? undefined : column.widths?.[language()] ?? column.width;
}

export function minColumnWidth(column: Column): number {
  return column.min ?? 52;
}

function widthOf(layout: TableLayout | null, column: Column): number | undefined {
  if (layout?.preview?.label === column.label) return layout.preview.width;
  const width = layout?.preferences[column.label]?.width;
  return width === undefined ? undefined : clampColumnWidth(width, minColumnWidth(column));
}

export function columnStyle(column: Column, layout: TableLayout | null): CSSProperties {
  const width = widthOf(layout, column);
  return {
    flex: width === undefined && column.flex ? column.flex : `0 0 ${width ?? fixedWidth(column)}px`,
    minWidth: layout ? minColumnWidth(column) : undefined,
    textAlign: column.align,
    justifyContent: column.align === "right" ? "flex-end" : undefined,
  };
}

export function TableColumns({ table, columns, children }: { table: string; columns: Column[]; children: ReactNode }) {
  // A language change can alter the default width of a fixed column.
  useTranslation();
  const [preferences, save] = useColumnPreferences(table);
  const [preview, setPreview] = useState<TableLayout["preview"]>(null);
  // An old configuration may only have shown a column that was later removed.
  const allHidden = columns.every((column) => preferences[column.label]?.hidden);
  const hidden = (column: Column) => !!preferences[column.label]?.hidden && !(allHidden && column === columns[0]);

  const layout: TableLayout = {
    preferences,
    hidden,
    preview,
    setPreview,
    saveWidth(column, width) {
      save((current) => ({ ...current, [column.label]: { ...current[column.label], width } }));
    },
    toggleColumn(column) {
      save((current) => {
        const { width, hidden: wasHidden } = current[column.label] ?? {};
        if (!wasHidden && !columns.some((other) => other !== column && !current[other.label]?.hidden)) {
          return current;
        }
        const next = { ...current };
        if (wasHidden && width === undefined) delete next[column.label];
        else next[column.label] = { width, hidden: !wasHidden };
        return next;
      });
    },
    reset() {
      save(() => ({}));
    },
  };
  const minWidth = columns.reduce(
    (sum, column) => hidden(column)
      ? sum
      : sum + columnFloor(fixedWidth(column), widthOf(layout, column), minColumnWidth(column)),
    0,
  );

  return (
    <Layout.Provider value={layout}>
      <div className="relative flex flex-[1_0_auto] flex-col" style={{ minWidth }} data-column-layout>
        {children}
      </div>
    </Layout.Provider>
  );
}

/** Measure intrinsic widths with the same fonts, icons, and padding as the actual cells. */
function fitColumn(header: HTMLElement, label: ParseKeys): number {
  const root = header.closest("[data-column-layout]");
  if (!root) return header.offsetWidth;
  const measure = document.createElement("div");
  measure.className = "column-measure";
  measure.inert = true;
  const clones = Array.from(root.querySelectorAll<HTMLElement>(`[data-column="${CSS.escape(label)}"]`), (cell) => {
    const row = document.createElement("div");
    row.className = cell === header ? "th" : "tr";
    const clone = cell.cloneNode(true) as HTMLElement;
    clone.querySelector(".column-resize")?.remove();
    row.append(clone);
    measure.append(row);
    return clone;
  });
  root.append(measure);
  const width = clones.reduce((max, cell) => Math.max(max, cell.offsetWidth), 0);
  measure.remove();
  // Allow for the border on non-first headers and fractional glyph widths.
  return width + 2;
}

export function ColumnResize({ column, layout }: { column: Column; layout: TableLayout }) {
  const { t } = useTranslation();
  const label = t("tableColumns.resize", { column: t(column.label) });
  const grip = useRef<HTMLDivElement>(null);
  const min = minColumnWidth(column);
  const [actualWidth, setActualWidth] = useState(min);
  const dragging = useRef<{ id: number; x: number; width: number; scale: number; next: number } | null>(null);

  useLayoutEffect(() => {
    const header = grip.current?.parentElement;
    if (!header) return;
    const measure = () => setActualWidth(clampColumnWidth(header.offsetWidth || min, min));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, [min]);

  const fit = (header: HTMLElement) => layout.saveWidth(column, clampColumnWidth(fitColumn(header, column.label), min));
  const cancel = () => {
    if (!dragging.current) return;
    dragging.current = null;
    layout.setPreview(null);
  };

  return (
    <div
      ref={grip}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={widthOf(layout, column) ?? actualWidth}
      aria-valuemin={min}
      aria-valuemax={MAX_COLUMN_WIDTH}
      title={label}
      tabIndex={0}
      className="column-resize"
      data-dragging={layout.preview?.label === column.label || undefined}
      onPointerDown={(event) => {
        const node = event.currentTarget;
        const header = node.parentElement;
        if (event.button !== 0 || !header || dragging.current) return;
        event.preventDefault();
        node.focus({ preventScroll: true });
        node.setPointerCapture(event.pointerId);
        const width = header.offsetWidth;
        const scale = width ? header.getBoundingClientRect().width / width : 1;
        dragging.current = { id: event.pointerId, x: event.clientX, width, scale: scale || 1, next: width };
      }}
      onPointerMove={(event) => {
        const drag = dragging.current;
        if (drag?.id !== event.pointerId) return;
        drag.next = clampColumnWidth(drag.width + (event.clientX - drag.x) / drag.scale, min);
        layout.setPreview(drag.next === drag.width ? null : { label: column.label, width: drag.next });
      }}
      onPointerUp={(event) => {
        const drag = dragging.current;
        if (drag?.id !== event.pointerId) return;
        cancel();
        if (drag.next !== drag.width) layout.saveWidth(column, drag.next);
      }}
      onLostPointerCapture={(event) => {
        if (dragging.current?.id === event.pointerId) cancel();
      }}
      onPointerCancel={(event) => {
        if (dragging.current?.id === event.pointerId) cancel();
      }}
      onDoubleClick={(event) => {
        if (event.currentTarget.parentElement) fit(event.currentTarget.parentElement);
      }}
      onKeyDown={(event) => {
        const header = event.currentTarget.parentElement;
        if (!header) return;
        if (dragging.current) {
          if (event.key !== "Escape") return;
          const { id } = dragging.current;
          cancel();
          if (event.currentTarget.hasPointerCapture(id)) event.currentTarget.releasePointerCapture(id);
        } else if (event.key === "Enter") {
          fit(header);
        } else {
          const width = widthForKey(event.key, header.offsetWidth || widthOf(layout, column) || actualWidth, min, event.shiftKey);
          if (width === undefined) return;
          layout.saveWidth(column, width);
        }
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  );
}
