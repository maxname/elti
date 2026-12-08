import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClipboardPaste } from "lucide-react";
import { type MouseEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { type KeyId, type Modifier, type Modifiers, type RowKey, KEY_GAP, KEY_WIDTH, isArrow, keyPages } from "./keys";

const ICONS = { left: ArrowLeft, down: ArrowDown, up: ArrowUp, right: ArrowRight, paste: ClipboardPaste };

export function useKeyLabel() {
  const { t } = useTranslation();
  return (key: KeyId) => {
    switch (key) {
      case "esc":
      case "tab":
      case "ctrl":
      case "alt":
      case "left":
      case "down":
      case "up":
      case "right":
      case "paste":
        return t(`phone.keys.${key}`);
      default:
        return key;
    }
  };
}

export function KeyRow({ keys, modifiers, enabled, onKey, onModifier, onPaste }: {
  keys: readonly KeyId[];
  modifiers: Modifiers;
  enabled: boolean;
  onKey(key: RowKey): void;
  onModifier(which: Modifier): void;
  onPaste(): void;
}) {
  const { t } = useTranslation();
  const scrollport = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(8 * (KEY_WIDTH + KEY_GAP) - KEY_GAP);
  const [page, setPage] = useState(0);
  const pages = keyPages(keys, width);

  useEffect(() => {
    const element = scrollport.current;
    if (!element) return;
    const measure = () => {
      if (element.clientWidth) setWidth(element.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div role="toolbar" aria-label={t("phone.keys.label")} className="phone-keys">
      <div
        ref={scrollport}
        className="phone-keys-scroll"
        data-key-pages={pages.length}
        onScroll={(event) => {
          const element = event.currentTarget;
          if (element.clientWidth) setPage(Math.max(0, Math.round(element.scrollLeft / element.clientWidth)));
        }}
      >
        {pages.map((items, index) => (
          <div
            className="phone-key-page"
            key={index}
            onFocus={() => { if (scrollport.current) scrollport.current.scrollLeft = index * scrollport.current.clientWidth; }}
          >
            {items.map((key) => {
              const modifier = key === "ctrl" || key === "alt" ? modifiers[key] : undefined;
              return (
                <KeyButton
                  key={key}
                  keyId={key}
                  enabled={enabled}
                  modifier={modifier}
                  onPress={() => {
                    if (key === "ctrl" || key === "alt") onModifier(key);
                    else if (key === "paste") onPaste();
                    else onKey(key);
                  }}
                />
              );
            })}
          </div>
        ))}
      </div>
      {pages.length > 1 && (
        <div className="phone-key-pages">
          <div className="sr-only" aria-live="polite">
            {t("phone.keys.page", { number: Math.min(page + 1, pages.length), total: pages.length })}
          </div>
          {pages.map((_, index) => <span key={index} aria-hidden data-current={index === Math.min(page, pages.length - 1)} />)}
        </div>
      )}
    </div>
  );
}

function KeyButton({ keyId, modifier, enabled, onPress }: {
  keyId: KeyId;
  modifier?: Modifiers[Modifier];
  enabled: boolean;
  onPress(): void;
}) {
  const { t } = useTranslation();
  const label = useKeyLabel()(keyId);
  const Icon = isArrow(keyId) || keyId === "paste" ? ICONS[keyId] : null;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeated = useRef(false);
  const pointer = useRef<number | null>(null);
  const press = useRef(onPress);
  press.current = onPress;

  function stopRepeat() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    pointer.current = null;
  }
  useEffect(() => stopRepeat, [enabled]);

  function down(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    // Keep xterm's textarea focused, while leaving native horizontal panning available.
    event.preventDefault();
    repeated.current = false;
    if (!isArrow(keyId)) return;
    pointer.current = event.pointerId;
    function repeat() {
      repeated.current = true;
      press.current();
      timer.current = setTimeout(repeat, 70);
    }
    // A flick starting on an arrow should scroll the row without sending a key.
    timer.current = setTimeout(repeat, 400);
  }

  function up(event: PointerEvent<HTMLButtonElement>) {
    if (pointer.current === event.pointerId) stopRepeat();
  }

  function click(event: MouseEvent<HTMLButtonElement>) {
    if (!repeated.current || event.detail === 0) onPress();
  }

  return (
    <button
      type="button"
      className="phone-key"
      aria-label={modifier === "locked" ? t("phone.keys.locked", { key: label }) : label}
      aria-pressed={modifier === undefined ? undefined : modifier !== "off"}
      data-locked={modifier === "locked" || undefined}
      disabled={!enabled}
      onPointerDown={down}
      onMouseDown={(event) => event.preventDefault()}
      onPointerUp={up}
      onPointerCancel={up}
      onPointerLeave={up}
      onLostPointerCapture={up}
      onContextMenu={(event) => event.preventDefault()}
      onClick={click}
    >
      {Icon ? <Icon size={19} aria-hidden /> : label}
    </button>
  );
}
