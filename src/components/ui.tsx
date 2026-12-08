// Controls and sheets. Their looks live in styles.css as component classes;
// this file gives them names, labels and keyboard manners.

import { ChevronsUpDown, TriangleAlert } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type RefObject,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { useBack } from "../lib/back";
import { leaveAsGhost, replay } from "../lib/motion";
import { useOs } from "../lib/platform";
import { ariaShortcutText } from "../lib/shortcuts";
import { NoticeSlot } from "./Notice";

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

// ---- buttons -----------------------------------------------------------------

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  kind?: "secondary" | "primary" | "danger";
  size?: "xs" | "sm" | "md" | "lg";
  icon?: ReactNode;
  /** An icon after the label: an arrow that says which way things go. */
  iconAfter?: ReactNode;
  /** The key that presses this button, written on it. */
  keys?: string;
};

/** A push button with a bezel. Labels are Title Case verbs: Connect, Save, Try Again. */
export function Button({ kind = "secondary", size = "md", icon, iconAfter, keys, className, children, type = "button", ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        "btn",
        size !== "md" && `btn-${size}`,
        kind === "primary" && "btn-primary",
        kind === "danger" && "btn-danger",
        className,
      )}
      {...rest}
    >
      {icon}
      <span>{children}</span>
      {iconAfter}
      {keys && <kbd className="kbd">{keys}</kbd>}
    </button>
  );
}

/** An icon button. It has no caption, so it always has a name. */
export function ToolButton({
  label,
  pressed,
  className,
  children,
  title = label,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; pressed?: boolean }) {
  const mac = useOs() === "macos";
  const { t } = useTranslation();
  const shortcut = rest["aria-keyshortcuts"]?.trim();
  const tooltip = shortcut ? t("common.shortcutTooltip", { title, shortcut: ariaShortcutText(shortcut, mac) }) : title;
  return (
    <button type="button" aria-label={label} title={tooltip} aria-pressed={pressed} className={cx("tool", className)} {...rest}>
      {children}
    </button>
  );
}

// ---- fields ------------------------------------------------------------------

/** A sunk text field. `mono` for what is typed or compared character by character. */
export function TextField({
  mono,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { mono?: boolean; ref?: Ref<HTMLInputElement> }) {
  return (
    <input
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      autoComplete="off"
      className={cx("field", mono && "field-mono", className)}
      {...rest}
    />
  );
}

export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      className={cx("field field-mono selectable", className)}
      {...rest}
    />
  );
}

/** A pop-up button: for more than four choices, or choices that come from data. */
export function Popup({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={cx("popup", className)}>
      <select {...rest}>{children}</select>
      <span aria-hidden>
        <ChevronsUpDown size={13} style={{ strokeWidth: 2.2 }} />
      </span>
    </div>
  );
}

/**
 * Two to four modes of one thing, all visible at once. The raised segment is a
 * thumb of its own that slides to the choice; the labels never move.
 */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: T;
  onChange(value: T): void;
  options: { value: T; label: string }[];
  label: string;
  className?: string;
}) {
  const group = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);
  const labels = options.map((option) => option.label).join("\n");

  // The thumb goes under the chosen segment: at once the first time, sliding after that.
  const place = useRef((slide: boolean) => {
    const node = thumb.current;
    const chosen = group.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!node) return;
    if (!chosen) {
      node.style.visibility = "hidden";
      return;
    }
    if (!slide) node.style.transition = "none";
    node.style.visibility = "";
    node.style.width = `${chosen.offsetWidth}px`;
    node.style.transform = `translateX(${chosen.offsetLeft}px)`;
    if (!slide) {
      void node.offsetWidth;
      node.style.transition = "";
    }
  });

  useLayoutEffect(() => {
    place.current(placed.current);
    placed.current = true;
  }, [value, labels]);

  // A segment changes width when the font arrives or the window's language changes: the thumb follows without sliding.
  useEffect(() => {
    const node = group.current;
    if (typeof ResizeObserver !== "function" || !node) return;
    let first = true;
    const watch = new ResizeObserver(() => {
      if (first) first = false;
      else place.current(false);
    });
    watch.observe(node);
    return () => watch.disconnect();
  }, []);

  return (
    <div ref={group} role="radiogroup" aria-label={label} className={cx("seg", className)}>
      <span ref={thumb} aria-hidden className="seg-thumb" />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** A setting that is saved. Its label is a plain sentence without a full stop. */
export function Checkbox({
  label,
  checked,
  onChange,
  disabled,
  className,
}: {
  label: ReactNode;
  checked: boolean;
  onChange(checked: boolean): void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <label className={cx("flex items-center gap-[7px] text-[13px]", disabled && "text-ink3", className)}>
      <input
        type="checkbox"
        className="check"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

/** For what runs right now and can be stopped: a tunnel. */
export function Switch({
  label,
  on,
  onChange,
  disabled,
  mobile,
  ...rest
}: {
  label: string;
  on: boolean;
  onChange(on: boolean): void;
  disabled?: boolean;
  mobile?: "ios" | "android";
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onChange" | "role" | "type" | "className">) {
  return (
    <button
      {...rest}
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      disabled={disabled}
      data-mobile={mobile}
      className="switch"
      onClick={() => onChange(!on)}
    />
  );
}

// ---- small marks -------------------------------------------------------------

const LAMP = { good: "var(--color-lamp-good)", warn: "var(--color-lamp-warn)", bad: "var(--color-lamp-bad)", off: "var(--color-ink3)" };

/**
 * A status lamp. It never stands alone: a word says the same thing next to it.
 * A change of colour is good news and just fades over. For trouble nobody
 * asked for, give `pulse` a new value (a count of drops, say): the lamp pulses
 * once and holds still. The value it is first drawn with does not pulse.
 */
export function Lamp({ tone, hollow, pulse }: { tone: keyof typeof LAMP; hollow?: boolean; pulse?: string | number | null }) {
  const node = useRef<HTMLSpanElement>(null);
  const seen = useRef(pulse);
  useEffect(() => {
    if (pulse === seen.current) return;
    seen.current = pulse;
    if (pulse == null || pulse === "" || pulse === 0 || !node.current) return;
    replay(node.current, "lamp-pulse");
  }, [pulse]);

  return (
    <span
      ref={node}
      aria-hidden
      className={cx("lamp", (hollow || tone === "off") && "lamp-hollow")}
      style={{ "--lamp": LAMP[tone] } as CSSProperties}
    />
  );
}

/** A host's colour label. */
export function HostMark({ color, size = 9, hollow }: { color: string; size?: number; hollow?: boolean }) {
  return (
    <span
      aria-hidden
      className="mark"
      style={
        hollow
          ? { width: size, height: size, boxShadow: `inset 0 0 0 1.5px ${color}` }
          : { width: size, height: size, background: color }
      }
    />
  );
}

export function Tag({ children }: { children: ReactNode }) {
  return <span className="tag">{children}</span>;
}

/** The app's mark: the icon's two interlocking corners. */
export function AppMark({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={cx("flex-none", className)}>
      <path d="M7.8 1H21a2 2 0 0 1 2 2v9.7a2 2 0 0 1-2 2h-2.6a2 2 0 0 1-2-2V8.8a1.2 1.2 0 0 0-1.2-1.2H7.8a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2Z" />
      <path d="M3 9.6h2.6a2 2 0 0 1 2 2v3.6a1.2 1.2 0 0 0 1.2 1.2h7.8a2 2 0 0 1 2 2V21a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-9.4a2 2 0 0 1 2-2Z" />
    </svg>
  );
}

/** A progress ring. With `late` it stays out of sight for the first 300 ms. */
export function Spinner({ size = 14, late }: { size?: number; late?: boolean }) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeLinecap="round"
      className={cx("flex-none", late && "after-wait")}
    >
      <circle cx="12" cy="12" r="8.5" stroke="var(--color-track)" strokeWidth="3" />
      <path className="spin" style={{ transformOrigin: "12px 12px" }} d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5" stroke="var(--color-accent)" strokeWidth="3" />
    </svg>
  );
}

/**
 * A progress bar. With a `value` from 0 to 1 it follows the bytes at a steady
 * pace and turns grey when done; without one it is a wait with no end in
 * sight, and a short bar sweeps across it.
 */
export function Meter({
  value,
  state = "running",
  label,
  className,
}: {
  value?: number | null;
  state?: "running" | "done" | "failed";
  label: string;
  className?: string;
}) {
  const known = value != null && Number.isFinite(value);
  const percent = known ? Math.round(Math.min(1, Math.max(0, value)) * 100) : undefined;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className={cx("meter", !known && "meter-sweep", state === "done" && "meter-done", state === "failed" && "meter-failed", className)}
    >
      <span style={known ? { width: `${percent}%` } : undefined} />
    </div>
  );
}

// ---- layers ------------------------------------------------------------------

/**
 * Every tab keeps its view mounted; only one is in front. A view's sheets and
 * title-bar tools are drawn outside of it, so they ask whether it is in front.
 */
const LayerContext = createContext(true);
export const LayerProvider = LayerContext.Provider;
export function useLayerActive(): boolean {
  return useContext(LayerContext);
}

// ---- sheets ------------------------------------------------------------------

/**
 * When the layer `ref` points at is taken away, an inert copy of it plays the
 * way out for `ms` (see leaveAsGhost). The real one is already gone: the
 * keyboard is back where it was and nothing typed is lost.
 */
export function useLeaveAsGhost(ref: RefObject<HTMLElement | null>, ms: number) {
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (node) leaveAsGhost(node, ms);
    };
  }, [ref, ms]);
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

/** The fields of a form whose values count as edits: not a search, nor one marked `data-no-edit`. */
const EDITED_FIELDS = 'input:not([type=search]):not([type=button]):not([type=submit]):not([data-no-edit]), textarea:not([data-no-edit]), select:not([data-no-edit])';

/** What `form`'s fields hold, to tell whether any has changed since. */
function fieldValues(form: HTMLFormElement | null): string {
  if (!form) return "";
  return JSON.stringify(
    [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(EDITED_FIELDS)].map((field) =>
      field instanceof HTMLInputElement && (field.type === "checkbox" || field.type === "radio") ? field.checked : field.value,
    ),
  );
}

/**
 * A sheet comes out from under the title bar and the window behind it dims.
 * One sheet is open at a time. Enter presses its default button (the one of
 * type "submit"), Escape closes it.
 *
 * Escape, a click beside it and a phone's Back close it only if nothing in
 * it was changed; otherwise they ask first (Discard changes?, with Keep
 * editing the default). What was changed: `dirty` when the form says, else
 * whether a field the person typed or chose in holds something other than
 * it did when the sheet opened. `discardFreely` sheets ask nothing (a
 * question, a password asked for once). Its own Cancel, and saving, are
 * the owner's `onClose` and close at once.
 */
export function Sheet({
  label,
  width = 540,
  refusal,
  onClose,
  onSubmit,
  dirty,
  discardFreely = false,
  initialFocus = "field",
  showNotice = true,
  children,
}: {
  label: string;
  width?: number;
  /** Why the sheet's action was refused; a new refusal makes the sheet flinch. */
  refusal?: string | null;
  onClose(): void;
  onSubmit?(): void;
  /** Whether the form holds changes not saved, where its fields alone cannot tell (swatches, chips). */
  dirty?: boolean;
  /** Closes without asking, whatever was typed: a question, not a form. */
  discardFreely?: boolean;
  /** Focus the dialog itself when opening a form should leave the soft keyboard closed. */
  initialFocus?: "field" | "dialog";
  showNotice?: boolean;
  children: ReactNode;
}) {
  const active = useLayerActive();
  const layer = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLFormElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [asking, setAsking] = useState(false);
  const askingNow = useRef(false);
  askingNow.current = asking;
  // What the fields held when it opened, and whether the person has typed or chosen in one since.
  const initial = useRef("");
  const touched = useRef(false);
  useLayoutEffect(() => {
    initial.current = fieldValues(panel.current);
  }, []);
  const edited = useRef((): boolean => false);
  edited.current = () => dirty ?? (!discardFreely && touched.current && fieldValues(panel.current) !== initial.current);
  /** Escape, a click beside it, Back: closes, or first asks whether to drop the changes. */
  const leave = useRef(() => undefined as void);
  leave.current = () => {
    if (askingNow.current) return;
    if (edited.current()) setAsking(true);
    else close.current();
  };
  const noteEdit = (event: { target: EventTarget }) => {
    if (event.target instanceof Element && event.target.matches(EDITED_FIELDS)) touched.current = true;
  };
  // A phone's Back is Escape.
  useBack(layer, () => leave.current(), !asking);

  // The keyboard moves into the sheet, and goes back where it was afterwards.
  useEffect(() => {
    if (!active) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = panel.current;
    const target = initialFocus === "dialog" ? node : (
      node?.querySelector<HTMLElement>("[data-autofocus]") ??
      node?.querySelector<HTMLElement>("input:not([type=checkbox]):not(:disabled), textarea, select") ??
      node?.querySelector<HTMLElement>('button[type="submit"]')
    );
    target?.focus();
    if (target instanceof HTMLInputElement && target.dataset.autofocus === "select") target.select();
    return () => previous?.focus();
  }, [active, initialFocus]);

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      // While it asks, the question takes Escape (Keep editing).
      if (event.key !== "Escape" || event.defaultPrevented || askingNow.current) return;
      const sheets = layer.current?.parentElement?.querySelectorAll(".sheet-layer:not(.hidden):not([inert])");
      if (sheets && sheets[sheets.length - 1] !== layer.current) return;
      event.preventDefault();
      event.stopPropagation();
      leave.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active]);

  useEffect(() => {
    const node = panel.current;
    if (!refusal || !node) return;
    replay(node, "sheet-refused");
  }, [refusal]);

  // It leaves in 130 ms (with a little to spare), faster than it came.
  useLeaveAsGhost(layer, 170);

  const root = document.getElementById("overlay");
  if (!root) return null;

  const sheet = createPortal(
    <div
      ref={layer}
      className={cx("sheet-layer pointer-events-auto absolute inset-0 z-50", !active && "hidden")}
      onKeyDown={(event) => {
        // Enter presses the default button from anywhere that has no use of its own for the key.
        if (
          event.key === "Enter" &&
          !event.defaultPrevented &&
          event.target instanceof HTMLElement &&
          !event.target.closest("button, input, select, textarea, a")
        ) {
          event.preventDefault();
          panel.current?.requestSubmit();
          return;
        }
        if (event.key !== "Tab") return;
        // The keyboard stays in the sheet while it is open.
        const stops = [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
        if (stops.length === 0) return;
        const first = stops[0];
        const last = stops[stops.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }}
    >
      <div className="scrim" onMouseDown={() => leave.current()} />
      {/* The window can still be moved by its title bar. */}
      <div data-tauri-drag-region className="absolute inset-x-0 top-0 h-10" />
      <div className="sheet-pos" style={{ width: `min(${width}px, calc(100% - 32px))` }}>
        <form
          ref={panel}
          role="dialog"
          aria-modal
          aria-label={label}
          tabIndex={initialFocus === "dialog" ? -1 : undefined}
          className="sheet"
          onInput={noteEdit}
          onChange={noteEdit}
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit?.();
          }}
        >
          <div className="sand" />
          {children}
          {/* On a phone the sheet is the page in front: what is said meanwhile is said here, over its buttons. */}
          {showNotice && <NoticeSlot />}
        </form>
      </div>
    </div>,
    root,
  );
  return (
    <>
      {sheet}
      {asking && (
        <DiscardQuestion
          onKeep={() => setAsking(false)}
          onDiscard={() => {
            setAsking(false);
            close.current();
          }}
        />
      )}
    </>
  );
}

/** Asked before a sheet with changes in it closes by Escape, a click beside it or Back. */
function DiscardQuestion({ onKeep, onDiscard }: { onKeep(): void; onDiscard(): void }) {
  const { t } = useTranslation();
  return (
    <Sheet label={t("common.discardTitle")} width={480} discardFreely onClose={onKeep} onSubmit={onKeep}>
      <SheetQuestion icon={<TriangleAlert size={28} style={{ strokeWidth: 1.5 }} />} title={t("common.discardTitle")}>
        <Para>{t("common.discardText")}</Para>
      </SheetQuestion>
      <SheetFooter
        danger={
          <Button kind="danger" size="lg" onClick={onDiscard}>
            {t("common.discard")}
          </Button>
        }
      >
        <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
          {t("common.keepEditing")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** The opening of a form sheet. */
export function SheetTitle({ mark, children }: { mark?: ReactNode; children: ReactNode }) {
  return (
    <div className="sheet-title flex flex-none items-center gap-[9px] px-6 pt-[18px] pb-[14px]">
      {mark}
      <h2 className="min-w-0 truncate text-[15px] leading-5 font-semibold">{children}</h2>
    </div>
  );
}

/** The rows of a form sheet. */
export function SheetForm({ children }: { children: ReactNode }) {
  return <div className="sheet-form flex min-h-0 flex-col gap-2.5 overflow-y-auto px-6 pt-1 pb-[18px]">{children}</div>;
}

/** "Label — field". Labels are sentence case and sit right-aligned in one column. */
export function FormRow({
  label,
  htmlFor,
  top,
  children,
}: {
  label: string;
  htmlFor?: string;
  /** Align the label with the first line of a tall control. */
  top?: boolean;
  children: ReactNode;
}) {
  return (
    // Never squeezed below its content when the sheet scrolls: a hint would run into the next row.
    <div className={cx("form-row flex min-h-6 shrink-0 gap-2.5", top ? "items-start" : "items-center")}>
      {/* One line, in a column as wide as the language needs (--form-label in styles.css); on a phone, above the field. */}
      <label htmlFor={htmlFor} className="form-label w-(--form-label) flex-none text-right text-[13px] leading-6 whitespace-nowrap text-ink2">
        {label}
      </label>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

export function SheetRule() {
  return <div aria-hidden className="sheet-rule flex-none" />;
}

/** A line under a field that says what it is for. */
export function Hint({ children }: { children: ReactNode }) {
  return <p className="basis-full text-[11px] leading-[14px] text-ink3">{children}</p>;
}

/** What went wrong and what to do about it, next to what broke. */
export function Refusal({ children, className }: { children: ReactNode; className?: string }) {
  if (!children) return null;
  return (
    <p role="alert" className={cx("selectable basis-full text-[12px] leading-4 break-words text-bad", className)}>
      {children}
    </p>
  );
}

/** The opening of a question sheet: a mark, what is being asked, and the explanation. */
export function SheetQuestion({ icon, title, children }: { icon: ReactNode; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-0 items-start gap-3.5 overflow-y-auto px-6 pt-5 pb-4">
      <span className="flex-none text-ink2">{icon}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h2 className="text-[15px] leading-5 font-semibold break-words">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function Para({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx("text-[13px] leading-[18px] text-ink2", className)}>{children}</p>;
}

/** The dark strip at the bottom: the destructive button on the left, Cancel and the default on the right. */
export function SheetFooter({ danger, children }: { danger?: ReactNode; children: ReactNode }) {
  return (
    <div className="sheet-foot">
      {danger}
      <div className="min-w-0 flex-1" />
      {children}
    </div>
  );
}

/**
 * Asks before something that cannot be undone. The destructive button stands
 * apart on the left in red ink; the default is the safe way out.
 */
export function Confirm({
  title,
  confirm,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  confirm: string;
  onConfirm(): void | Promise<unknown>;
  onClose(): void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      onClose();
    }
  };

  return (
    <Sheet label={title} width={480} onClose={onClose} onSubmit={onClose}>
      <SheetQuestion icon={<TriangleAlert size={28} style={{ strokeWidth: 1.5 }} />} title={title}>
        {children && <Para>{children}</Para>}
      </SheetQuestion>
      <SheetFooter
        danger={
          <Button kind="danger" size="lg" disabled={busy} onClick={run}>
            {confirm}
          </Button>
        }
      >
        <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
          {t("common.cancel")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** A sheet that asks for one line of text: a name. */
export function TextPrompt({
  title,
  label,
  initial = "",
  placeholder,
  confirm,
  hint,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  initial?: string;
  placeholder?: string;
  confirm: string;
  hint?: ReactNode;
  /** Call `refuse` with the reason to keep the sheet open. */
  onSubmit(value: string, refuse: (reason: string) => void): void | Promise<unknown>;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const text = value.trim();

  const submit = async () => {
    if (!text || busy) return;
    setBusy(true);
    setRefusal(null);
    let refused = false;
    await onSubmit(text, (reason) => {
      refused = true;
      setRefusal(reason);
    });
    setBusy(false);
    if (!refused) onClose();
  };

  return (
    <Sheet label={title} width={440} refusal={refusal} onClose={onClose} onSubmit={submit}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <FormRow label={label} htmlFor="prompt-value" top={!!hint || !!refusal}>
          <TextField
            id="prompt-value"
            data-autofocus="select"
            value={value}
            placeholder={placeholder}
            aria-invalid={refusal ? true : undefined}
            onChange={(event) => setValue(event.target.value)}
          />
          <Refusal>{refusal}</Refusal>
          {hint && <Hint>{hint}</Hint>}
        </FormRow>
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!text || busy}>
          {confirm}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
