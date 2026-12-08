// How the last action went, in words: the line in the desktop's status bar,
// and on a phone, which has no status bar, a strip at the bottom of the page
// in front, over the bar of sections or the row of keys. Both read the same
// `notice` of the store.
//
// An error stays until it is closed or its action is taken. Words that do
// not fit open in full when pressed, and can be copied from there. Errors
// said earlier and not closed are counted beside it; each comes back when
// what is over it goes.

import { ChevronDown, ChevronUp, TriangleAlert, X } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { type Notice, useStore } from "../lib/store";
import { Button, cx, useLayerActive } from "./ui";

/** The notice on show, or nothing: a line for the status bar, or the phone's strip. */
export function NoticeLine({ phone = false, edge = false }: { phone?: boolean; /** On a phone: nothing is under it but the screen's edge. */ edge?: boolean }) {
  const notice = useStore((s) => s.notice);
  const waiting = useStore((s) => s.noticesWaiting.length);
  if (!notice) return null;
  // A new notice starts folded, and is said anew by a screen reader.
  return <NoticeBody key={notice.id} notice={notice} waiting={waiting} phone={phone} edge={edge} />;
}

function NoticeBody({ notice, waiting, phone, edge }: { notice: Notice; waiting: number; phone: boolean; edge: boolean }) {
  const { t } = useTranslation();
  const dismiss = useStore((s) => s.dismissNotice);
  const words = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const [copied, setCopied] = useState(false);
  const error = notice.tone === "error";

  // Whether the words fit, now and as the window changes its width.
  useLayoutEffect(() => {
    const node = words.current;
    if (!node || expanded) return;
    const measure = () => setClipped(node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(notice.text);
      setCopied(true);
    } catch {
      // The clipboard said no: the words are selected, for the system's own Copy.
      if (words.current) window.getSelection()?.selectAllChildren(words.current);
    }
  };
  const act = () => {
    dismiss(notice.id);
    notice.action?.run();
  };

  const role = error ? "alert" : "status";
  const open = clipped && !expanded ? () => setExpanded(true) : undefined;
  const more = waiting > 0 && (
    <span className="flex-none text-ink3" title={t("notice.moreErrors", { count: waiting })}>
      <span aria-hidden>{t("notice.more", { count: waiting })}</span>
      <span className="sr-only">{t("notice.moreErrors", { count: waiting })}</span>
    </span>
  );
  const Fold = expanded ? ChevronDown : ChevronUp;
  const fold = (clipped || expanded) && (
    <button
      type="button"
      aria-expanded={expanded}
      aria-label={t(expanded ? "notice.showLess" : "notice.showAll")}
      title={t(expanded ? "notice.showLess" : "notice.showAll")}
      className={phone ? "flex size-11 flex-none items-center justify-center text-ink2" : "flex-none text-ink3 hover:text-ink"}
      onClick={() => setExpanded(!expanded)}
    >
      <Fold size={phone ? 19 : 12} style={{ strokeWidth: 2 }} />
    </button>
  );
  const copyButton = expanded && (
    <Button size="xs" className="flex-none" onClick={() => void copy()}>
      {copied ? t("common.copied") : t("common.copy")}
    </Button>
  );
  const action = notice.action && (
    <Button size="xs" className="flex-none" onClick={act}>
      {notice.action.label}
    </Button>
  );

  if (phone) {
    return (
      <div role={role} className={cx("phone-notice", edge && "phone-notice-edge")} data-tone={notice.tone}>
        <div className="flex items-start">
          {error && <TriangleAlert size={17} className="mt-[13px] mr-2 flex-none text-bad" style={{ strokeWidth: 2 }} />}
          <span
            ref={words}
            data-clip={!expanded || undefined}
            className={cx("selectable min-w-0 flex-1 py-3 break-words", expanded ? "max-h-[40vh] overflow-y-auto whitespace-pre-wrap" : "line-clamp-2")}
            onClick={open}
          >
            {notice.text}
          </span>
          {fold}
          <button type="button" aria-label={t("common.dismiss")} className="flex size-11 flex-none items-center justify-center text-ink2" onClick={() => dismiss(notice.id)}>
            <X size={19} style={{ strokeWidth: 2 }} />
          </button>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 pr-3 pb-2 text-[13px] leading-[18px]">
          {more}
          <span className="flex-1" />
          {copyButton}
          {action}
          <Button size="xs" className="message-history-button flex-none" aria-haspopup="dialog" onClick={useStore.getState().openMessageHistory}>
            {t("messageHistory.all")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <span role={role} className={cx("flex min-w-0 gap-1.5", expanded ? "items-start py-1" : "items-center", error ? "text-bad" : "text-ink")}>
      {error && <TriangleAlert size={12} className={cx("flex-none", expanded && "mt-px")} style={{ strokeWidth: 2 }} />}
      <span
        ref={words}
        data-clip={!expanded || undefined}
        className={cx("selectable min-w-0", expanded ? "max-h-28 overflow-y-auto break-words whitespace-pre-wrap" : "truncate", open && "cursor-pointer")}
        onClick={open}
      >
        {notice.text}
      </span>
      {more}
      {action}
      {copyButton}
      {fold}
      <button type="button" aria-label={t("common.dismiss")} className="flex-none text-ink3 hover:text-ink" onClick={() => dismiss(notice.id)}>
        <X size={11} style={{ strokeWidth: 2 }} />
      </button>
    </span>
  );
}

// ---- where the phone shows it ----------------------------------------------------

// A phone's pages cover one another whole (a session over the sections, the
// journal over the session, a sheet over them all), so each page that can be
// in front has a place for the strip, and the one in front shows it: the one
// that came last among those on the screen.

const PhoneNotices = createContext(false);
/** Under it (the phone shell), the places for the strip are live; on the desktop they are nothing. */
export const PhoneNoticeProvider = PhoneNotices.Provider;

let places: symbol[] = [];
const watchers = new Set<() => void>();
function changed() {
  for (const watcher of watchers) watcher();
}
function watch(watcher: () => void) {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}

/**
 * A place for the phone's strip at the bottom of a page, over what the page
 * keeps there (the bar of sections, the row of keys, a sheet's buttons).
 * `active` is whether the page is on the screen; `edge`, that nothing but
 * the screen's edge is under the strip.
 */
export function NoticeSlot({ active = true, edge = false }: { active?: boolean; edge?: boolean }) {
  const phone = useContext(PhoneNotices);
  const layer = useLayerActive();
  const on = phone && active && layer;
  const [me] = useState(() => Symbol("notice"));
  useLayoutEffect(() => {
    if (!on) return;
    places = [...places, me];
    changed();
    return () => {
      places = places.filter((place) => place !== me);
      changed();
    };
  }, [on, me]);
  const front = useSyncExternalStore(watch, () => places.at(-1) === me);
  return on && front ? <NoticeLine phone edge={edge} /> : null;
}
