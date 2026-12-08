import { List, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { locale } from "../lib/i18n";
import { type MessageEntry, messageAction, unreadMessageErrors, useStore } from "../lib/store";
import { Button, LayerProvider, Sheet, SheetFooter, SheetTitle } from "./ui";

export function MessageHistoryButton() {
  const { t } = useTranslation();
  const count = useStore(unreadMessageErrors);
  const open = useStore((state) => state.openMessageHistory);
  const label = count ? t("messageHistory.unread", { count }) : t("messageHistory.title");
  return (
    <button
      type="button"
      className="relative flex h-6 w-6 flex-none items-center justify-center rounded text-ink2 hover:text-ink"
      aria-haspopup="dialog"
      aria-label={label}
      title={label}
      onClick={open}
    >
      <List size={14} aria-hidden />
      {count > 0 && <span aria-hidden className="absolute top-0.5 right-0.5 size-[7px] rounded-full bg-bad" />}
    </button>
  );
}

export function MessageHistory({ locked }: { locked: boolean }) {
  const open = useStore((state) => state.messageHistoryOpen);
  const close = useStore((state) => state.closeMessageHistory);
  useEffect(() => {
    if (locked && open) close();
  }, [locked, open, close]);
  return open ? (
    <LayerProvider value={!locked}>
      <HistorySheet onClose={close} />
    </LayerProvider>
  ) : null;
}

function HistorySheet({ onClose }: { onClose(): void }) {
  const { t } = useTranslation();
  const entries = useStore((state) => state.messageHistory);
  const clear = useStore((state) => state.clearMessageHistory);
  const done = useRef<HTMLButtonElement>(null);
  const format = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "medium" });
  const title = t("messageHistory.title");
  return (
    <Sheet label={title} width={600} onClose={onClose} showNotice={false}>
      <SheetTitle>{title}</SheetTitle>
      {entries.length === 0 ? (
        <p className="px-6 pb-5 text-ink3">{t("messageHistory.empty")}</p>
      ) : (
        <ol className="selectable min-h-0 flex-1 divide-y divide-sep overflow-y-auto" aria-label={title} role="list">
          {[...entries].reverse().map((entry) => <MessageRow key={entry.id} entry={entry} format={format} />)}
        </ol>
      )}
      <SheetFooter
        danger={
          <Button
            kind="danger"
            disabled={entries.length === 0}
            className="message-history-button"
            onClick={() => {
              clear();
              done.current?.focus();
            }}
          >
            {t("messageHistory.clear")}
          </Button>
        }
      >
        <Button ref={done} data-autofocus keys="esc" className="message-history-button" onClick={onClose}>{t("common.done")}</Button>
      </SheetFooter>
    </Sheet>
  );
}

function MessageRow({ entry, format }: { entry: MessageEntry; format: Intl.DateTimeFormat }) {
  const { t } = useTranslation();
  const action = useStore((state) => messageAction(state, entry.id));
  const run = useStore((state) => state.runMessageAction);
  const words = useRef<HTMLParagraphElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(entry.text);
      setCopied(true);
    } catch {
      if (words.current) window.getSelection()?.selectAllChildren(words.current);
    }
  };
  return (
    <li className="space-y-1 px-6 py-3">
      <div className="tnum flex items-center gap-2 text-[11px] leading-[14px] text-ink3">
        {entry.tone === "error" && (
          <>
            <TriangleAlert size={14} className="text-bad" aria-hidden />
            <span className="sr-only">{t("messageHistory.error")}</span>
          </>
        )}
        <time dateTime={new Date(entry.receivedAt).toISOString()}>{format.format(entry.receivedAt)}</time>
      </div>
      <p ref={words} className="text-[13px] leading-[18px] wrap-anywhere whitespace-pre-wrap">{entry.text}</p>
      <div className="flex flex-wrap gap-2 pt-1">
        {action && <Button size="sm" className="message-history-button" onClick={() => run(entry.id)}>{action.label}</Button>}
        <Button size="sm" className="message-history-button" onClick={() => void copy()}>{copied ? t("common.copied") : t("common.copy")}</Button>
      </div>
    </li>
  );
}
