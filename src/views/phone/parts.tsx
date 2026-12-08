// What the phone's pages are made of (PhoneHosts.dc.html): a large title with
// its action and a search field under it, groups with their counts, rows a
// finger can hit, and for a page opened from another a bar with Back.

import { ChevronLeft, ChevronRight, Info, Plus, Search, TriangleAlert, X } from "lucide-react";
import { type ReactNode, createContext, useContext, useRef } from "react";
import { useTranslation } from "react-i18next";

import { useLongPress } from "../../components/ContextMenu";
import { Lamp, cx } from "../../components/ui";
import { useBack } from "../../lib/back";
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

/**
 * A row with a main action and, optionally, a separate info button.
 * A chevron marks navigation to another page.
 */
export function PhoneRow({
  lead,
  title,
  detail,
  trail,
  dimmed,
  chevron = true,
  label,
  onClick,
  more,
  onLongPress,
}: {
  lead?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  trail?: ReactNode;
  dimmed?: boolean;
  chevron?: boolean;
  /** What a screen reader says for the row, when its words do not say it. */
  label?: string;
  onClick?(): void;
  more?: { label: string; onClick(): void; navigation?: boolean };
  /** A finger held on the row: its actions come up as a sheet (src/components/ContextMenu.tsx). */
  onLongPress?(at: { x: number; y: number }): void;
}) {
  const press = useLongPress(onLongPress);
  const body = (
    <>
      {lead && <span className="flex min-w-3 flex-none items-center justify-center">{lead}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="phone-row-title">{title}</span>
        {detail && <span className="phone-row-detail" data-clip>{detail}</span>}
      </span>
      {trail && <span className="flex flex-none items-center gap-1.5 text-[15px]">{trail}</span>}
    </>
  );
  return (
    <div role="listitem" className={cx("phone-row", dimmed && "text-ink3", more && "!py-0 !pr-0", onLongPress && "phone-row-press")} {...press}>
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
    </div>
  );
}

/** A state with its lamp: "● Connected". */
export function PhoneState({ tone, hollow, children }: { tone: "good" | "warn" | "bad" | "off"; hollow?: boolean; children: ReactNode }) {
  return (
    <span className={cx("flex items-center gap-1.5 whitespace-nowrap", tone === "good" ? "text-good" : tone === "warn" ? "text-warn" : tone === "bad" ? "text-bad" : "text-ink3")}>
      <Lamp tone={tone} hollow={hollow} />
      {children}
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
 * A view of the desktop's opened as a page of the phone's Settings (Keys,
 * Known Hosts, Port Forwarding): it draws itself as a list, with Back to
 * Settings, instead of a table with an inspector. Null on the desktop.
 */
export const PhonePageContext = createContext<{ back: string; onBack(): void } | null>(null);

export function usePhonePage(): { back: string; onBack(): void } | null {
  return useContext(PhonePageContext);
}

/**
 * Such a view's page: Back, its name and its +, the search (the list's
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
  page: { back: string; onBack(): void };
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
