// What the phone's pages are made of (PhoneHosts.dc.html): a large title with
// its action and a search field under it, groups with their counts, rows a
// finger can hit, and for a page opened from another a bar with Back.

import { ChevronLeft, ChevronRight, Info, Plus, Search, TriangleAlert, X } from "lucide-react";
import { type CSSProperties, type ReactNode, createContext, useContext, useRef } from "react";
import { useTranslation } from "react-i18next";

import { useLongPress } from "../../components/ContextMenu";
import { Lamp, cx } from "../../components/ui";
import { useBack } from "../../lib/back";
import type { MenuAction } from "../../lib/contextMenu";
import { SWIPE_ACTION_WIDTH, useSwipeRow } from "../../lib/swipe";
import { useStore } from "../../lib/store";

/** A page's own head: its name, large, with its action, and what is under it (the search). */
export function PhoneHead({
  title,
  action,
  children,
}: {
  title: string;
  /** The + of the page: a new host, snippet, profile. */
  action?: { label: string; onClick(): void };
  children?: ReactNode;
}) {
  return (
    <header className="phone-head">
      {/* The + reaches into the margin, to sit where the system puts it. */}
      <div className="-mr-2.5 flex h-12 items-center">
        <h1>{title}</h1>
        {action && (
          <button type="button" className="phone-action" aria-label={action.label} onClick={action.onClick}>
            <Plus size={24} style={{ strokeWidth: 2 }} />
          </button>
        )}
      </div>
      {children}
    </header>
  );
}

/** The search field under a large title: it narrows the list under it. */
export function PhoneSearch({ value, label, onChange }: { value: string; label: string; onChange(value: string): void }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-11 items-center">
      <div className="phone-search">
        <label className="flex min-w-0 flex-1 items-center gap-[7px]">
          <Search aria-hidden size={16} style={{ strokeWidth: 2 }} />
          <input
            type="search"
            value={value}
            aria-label={label}
            placeholder={t("phone.search")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            enterKeyHint="search"
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
        {value && (
          <button type="button" aria-label={t("chrome.clearSearch")} className="-mr-2 flex size-11 flex-none items-center justify-center" onClick={() => onChange("")}>
            <X size={16} style={{ strokeWidth: 2 }} />
          </button>
        )}
      </div>
    </div>
  );
}

/** The bar of a page opened from another: Back to it, this page's name, its tools. */
export function PhoneNav({ back, onBack, title, children, compact }: { back: string; onBack(): void; title?: ReactNode; children?: ReactNode; compact?: boolean }) {
  const { t } = useTranslation();
  const bar = useRef<HTMLElement>(null);
  // The system's Back (Android's button, an iPhone's edge swipe) is this one.
  useBack(bar, onBack);
  return (
    <header ref={bar} className={cx("phone-nav", compact && "max-[360px]:gap-1!")}>
      <button type="button" className="phone-back" aria-label={t("phone.backTo", { page: back })} onClick={onBack}>
        <ChevronLeft size={24} className="-ml-1 flex-none" style={{ strokeWidth: 2.2 }} />
        <span className="truncate">{back}</span>
      </button>
      <div className="flex min-w-0 flex-col items-center">{title}</div>
      <div className={cx("flex items-center justify-end gap-1", compact && "max-[360px]:gap-0")}>{children}</div>
    </header>
  );
}

/** The name of a pushed page, in its bar. */
export function PhoneNavTitle({ children, wrap = false }: { children: ReactNode; wrap?: boolean }) {
  return (
    <h1 className={cx(
      "max-w-full truncate text-[17px] leading-[22px] font-semibold",
      wrap && "max-[360px]:wrap-anywhere max-[360px]:text-center max-[360px]:whitespace-normal",
    )}>
      {children}
    </h1>
  );
}

/** The scrolling part of a page. */
export function PhoneBody({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div role={label ? "list" : undefined} aria-label={label} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6">
      {children}
    </div>
  );
}

/** A group's head: its mark, name and count, and on the right what it is (Docker, a key's type). */
export function PhoneGroup({ mark, name, count, detail }: { mark?: ReactNode; name: string; count?: number; detail?: string }) {
  return (
    <div role="presentation" className="phone-group">
      {mark}
      <span className="min-w-0 truncate">{name}</span>
      {count !== undefined && <span className="tnum font-normal text-ink3">{count}</span>}
      <span className="flex-1" />
      {detail && <span className="font-normal text-ink3">{detail}</span>}
    </div>
  );
}

/** One of the actions a swipe to the left shows: the row's own action, with a picture and a word short enough for its 72 pt. */
export interface SwipeAction {
  action: MenuAction;
  icon: ReactNode;
  /** One word under the picture: "Edit". A screen reader hears the action's own label, with the row's name. */
  label: string;
}

/** The actions a row's swipe shows: those of `entries` that are there and can be done now. */
export function swipeActions(entries: readonly (SwipeAction | null | undefined | false)[]): SwipeAction[] {
  return entries.filter((entry): entry is SwipeAction => !!entry && !entry.action.disabled);
}

interface PhoneRowProps {
  lead?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  trail?: ReactNode;
  /** A line under all of that, as wide as the row: what there is no room for beside the state. */
  below?: ReactNode;
  dimmed?: boolean;
  chevron?: boolean;
  /** What a screen reader says for the row, when its words do not say it. */
  label?: string;
  onClick?(): void;
  more?: { label: string; onClick(): void; navigation?: boolean };
  /** A finger held on the row: its actions come up as a sheet (src/components/ContextMenu.tsx). */
  onLongPress?(at: { x: number; y: number }): void;
  /** A swipe to the left: the actions asked for most, of `name` (src/lib/swipe.ts). */
  swipe?: { name: string; actions: SwipeAction[] };
  /** On a tablet: the row whose page is open beside the list. */
  current?: boolean;
}

/**
 * A row with a main action and, optionally, a separate info button.
 * A chevron marks navigation to another page.
 */
export function PhoneRow(props: PhoneRowProps) {
  return props.swipe && props.swipe.actions.length > 0 ? <SwipeRow {...props} swipe={props.swipe} /> : <PlainRow {...props} />;
}

/** What is in a row, whether it slides or not. */
function RowFace({ lead, title, detail, trail, below, chevron = true, label, onClick, more }: PhoneRowProps) {
  const line = (
    <>
      {lead && <span className="flex min-w-3 flex-none items-center justify-center">{lead}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="phone-row-title">{title}</span>
        {detail && <span className="phone-row-detail" data-clip>{detail}</span>}
      </span>
      {trail && <span className="flex flex-none items-center gap-1.5 text-[15px]">{trail}</span>}
    </>
  );
  // Under the name, not under the mark: the mark's place is kept on the line below.
  const body = below ? (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="flex items-center gap-3">{line}</span>
      <span className="flex gap-3">
        {lead && <span aria-hidden className="invisible flex h-0 min-w-3 flex-none items-center justify-center overflow-hidden">{lead}</span>}
        <span className="min-w-0 flex-1">{below}</span>
      </span>
    </span>
  ) : (
    line
  );
  return (
    <>
      {onClick ? (
        <button type="button" aria-label={label} className={cx("flex min-h-[44px] min-w-0 flex-1 items-center gap-3 text-left", more && "py-1.5")} onClick={onClick}>
          {body}
          {chevron && !more && <ChevronRight aria-hidden size={18} className="flex-none text-ink3" />}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3">{body}</div>
      )}
      {more && (
        <button type="button" aria-label={more.label} className="flex h-14 w-11 flex-none items-center justify-center pr-1 text-ink3" onClick={more.onClick}>
          {more.navigation ? <ChevronRight aria-hidden size={18} /> : <Info aria-hidden size={18} />}
        </button>
      )}
    </>
  );
}

function rowClass({ dimmed, more, onLongPress }: PhoneRowProps) {
  return cx("phone-row", dimmed && "text-ink3", more && "!py-0 !pr-0", onLongPress && "phone-row-press");
}

function PlainRow(props: PhoneRowProps) {
  const press = useLongPress(props.onLongPress);
  return (
    <div role="listitem" aria-current={props.current ? "page" : undefined} className={rowClass(props)} {...press}>
      <RowFace {...props} />
    </div>
  );
}

/**
 * A row that slides to the left under a finger, with its actions behind its
 * right edge. They are ordinary buttons after the row's own, covered while
 * the row is closed and never hidden from a screen reader or the keyboard:
 * a web view has no way to offer them as the system's custom actions, so
 * they are read in turn after the row, and the row opens when one of them
 * has the keyboard.
 */
function SwipeRow(props: PhoneRowProps & { swipe: { name: string; actions: SwipeAction[] } }) {
  const { t } = useTranslation();
  const { name, actions } = props.swipe;
  const row = useRef<HTMLDivElement>(null);
  const behind = useRef<HTMLDivElement>(null);
  const width = actions.length * SWIPE_ACTION_WIDTH;
  const swipe = useSwipeRow(width, row, behind);
  const press = useLongPress(props.onLongPress);
  return (
    <div
      ref={row}
      role="listitem"
      className="phone-swipe"
      data-swipe={swipe.dragging ? "dragging" : swipe.open ? "open" : "closed"}
      style={{ "--swipe": `${swipe.offset}px`, "--swipe-width": `${width}px` } as CSSProperties}
      {...swipe.handlers}
    >
      <div className={cx(rowClass(props), "phone-swipe-face")} {...press}>
        <RowFace {...props} />
      </div>
      <div
        ref={behind}
        className="phone-swipe-actions"
        onFocus={swipe.reveal}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) swipe.close();
        }}
      >
        {actions.map(({ action, icon, label }) => (
          <button
            key={action.id}
            type="button"
            className={cx("phone-swipe-action", action.danger && "phone-swipe-danger")}
            aria-label={t("phone.swipe.of", { action: action.label, name })}
            onClick={() => {
              swipe.close();
              action.run();
            }}
          >
            {icon}
            <span aria-hidden className="max-w-full truncate">
              {label}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** A state with its lamp: "● Connected". */
export function PhoneState({ tone, hollow, children }: { tone: "good" | "warn" | "bad" | "off"; hollow?: boolean; children: ReactNode }) {
  return (
    <span title={typeof children === "string" ? children : undefined} className={cx("flex items-center gap-1.5 whitespace-nowrap", tone === "good" ? "text-good" : tone === "warn" ? "text-warn" : tone === "bad" ? "text-bad" : "text-ink3")}>
      <Lamp tone={tone} hollow={hollow} />
      {/* In a tablet's column the lamp says it alone (styles.css): the name needs the room. */}
      <span className="phone-state-word">{children}</span>
    </span>
  );
}

/**
 * What a list says about itself, between its groups: why there is no shell,
 * what a shell can do; with `tone`, what went wrong (a host Elti could not look on).
 */
export function PhoneNote({ tone, children }: { tone?: "warn" | "bad"; children: ReactNode }) {
  return (
    <p className="phone-note">
      {tone ? (
        <TriangleAlert aria-hidden size={15} className={cx("mt-px flex-none", tone === "bad" ? "text-bad" : "text-warn")} />
      ) : (
        <Info aria-hidden size={15} className="mt-px flex-none text-ink3" />
      )}
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** A list with nothing in it: what would be here, and how to add the first. */
export function PhoneEmpty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-8 pt-16 text-center">
      <h2 className="text-[17px] leading-[22px] font-semibold">{title}</h2>
      {children && <p className="text-[14px] leading-5 text-ink2">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Whether `needle` (already trimmed and lower-cased) is in any of `texts`. */
export function matches(needle: string, ...texts: (string | null | undefined)[]): boolean {
  return !needle || texts.some((text) => text?.toLowerCase().includes(needle));
}

/**
 * A view of the desktop's on a phone: a page of its Settings (Keys, Known
 * Hosts) or a section of the bar (Port Forwarding). It draws itself as a
 * list instead of a table with an inspector. Null on the desktop.
 */
export const PhonePageContext = createContext<PhonePage | null>(null);

/** Where such a view is: pushed over a page of Settings, with Back to it, or a section of its own (Port Forwarding). */
export type PhonePage = { back: string; onBack(): void } | { root: true };

export function usePhonePage(): PhonePage | null {
  return useContext(PhonePageContext);
}

/**
 * Such a view's page: Back (or, for a section, its large title), its name and its +, the search (the list's
 * query in the store, as on the desktop), and the rows; or, with one picked,
 * its details on a page of their own with Back to the list.
 */
export function PhoneListPage({
  page,
  title,
  action,
  search,
  detail,
  children,
}: {
  page: PhonePage;
  title: string;
  action?: { label: string; onClick(): void };
  search?: string;
  detail: { title: string; onBack(): void; content: ReactNode } | null;
  children: ReactNode;
}) {
  const query = useStore((s) => s.query);
  const setQuery = useStore((s) => s.setQuery);
  if (detail) {
    return (
      <>
        <PhoneNav back={title} onBack={detail.onBack} title={<PhoneNavTitle>{detail.title}</PhoneNavTitle>} />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-(--safe-bottom)">{detail.content}</div>
      </>
    );
  }
  if ("root" in page) {
    return (
      <>
        <PhoneHead title={title} action={action}>
          {search && <PhoneSearch value={query} label={search} onChange={setQuery} />}
        </PhoneHead>
        <PhoneBody label={title}>{children}</PhoneBody>
      </>
    );
  }
  return (
    <>
      <PhoneNav back={page.back} onBack={page.onBack} title={<PhoneNavTitle wrap>{title}</PhoneNavTitle>}>
        {action && (
          <button type="button" className="phone-action" aria-label={action.label} onClick={action.onClick}>
            <Plus size={24} style={{ strokeWidth: 2 }} />
          </button>
        )}
      </PhoneNav>
      {search && (
        <div className="flex-none px-4 pb-1.5">
          <PhoneSearch value={query} label={search} onChange={setQuery} />
        </div>
      )}
      <PhoneBody label={title}>{children}</PhoneBody>
    </>
  );
}

/**
 * On a tablet, where a page opened from the column on the left is drawn: the
 * room on the right, over the sessions (Settings' pages). Null on a phone,
 * where such a page takes the place of the one it was opened from.
 */
export const TabletDetail = createContext<HTMLElement | null>(null);

export function useTabletDetail(): HTMLElement | null {
  return useContext(TabletDetail);
}
