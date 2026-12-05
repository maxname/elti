// The menu under the + of the tab strip: the profiles a new tab can open, by
// where they come from, and the way to Environments. A profile opens in a new
// tab, or with ⌥ (Alt) held in a split beside the terminal in front.

import { Box, Hammer, Layers, LayoutList, SquarePen, SquareTerminal } from "lucide-react";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import type { EnvironmentGroup, EnvironmentProfile } from "../lib/api";
import { type ProfileGroup, groupProfiles, homeShort, newTabKeys, offered, showEnvironmentsKeys } from "../lib/environments";
import { useStore } from "../lib/store";
import { cx } from "./ui";

/** The icon of a profile, by where it comes from. */
export function ProfileMark({ group, size = 14, className }: { group: EnvironmentGroup; size?: number; className?: string }) {
  const props = { size, className: cx("flex-none", className ?? "text-ink2"), style: { strokeWidth: 1.8 } };
  if (group === "wsl") return <Layers {...props} />;
  if (group === "visualStudio") return <Hammer {...props} />;
  if (group === "custom") return <SquarePen {...props} />;
  if (group === "container") return <Box {...props} />;
  return <SquareTerminal {...props} />;
}

type Entry = { kind: "profile"; profile: EnvironmentProfile } | { kind: "environments" };

/** How long the window may be away before the menu takes it as Elti going to the back. */
export const BLUR_GRACE_MS = 250;

export function ProfileMenu({ anchor, onClose }: { anchor: RefObject<HTMLElement | null>; onClose(): void }) {
  const list = useStore((s) => s.environments);
  const info = useStore((s) => s.info);
  const openEnvironment = useStore((s) => s.openEnvironment);
  const setSection = useStore((s) => s.setSection);
  const { t } = useTranslation();
  const mac = info?.capabilities.os === "macos";
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; right: number } | null>(null);
  const [at, setAt] = useState(0);
  const [alt, setAlt] = useState(false);

  const shown = offered(list);
  // Running containers, all engines together, each with its engine's name.
  const boxes = shown.filter((p) => p.group === "container");
  const groups: ProfileGroup[] = [
    ...groupProfiles(shown, info?.capabilities.os),
    ...(boxes.length > 0 ? [{ key: "container", group: "container" as const, label: t("containers.heading"), profiles: boxes }] : []),
  ];
  const entries: Entry[] = [...groups.flatMap((g) => g.profiles.map((profile) => ({ kind: "profile" as const, profile }))), { kind: "environments" }];

  // Under the +, its right edge on the window's.
  useLayoutEffect(() => {
    const box = anchor.current?.getBoundingClientRect();
    if (box) setPlace({ top: box.bottom + 2, right: Math.max(4, window.innerWidth - box.right) });
    menu.current?.focus();
  }, [anchor]);

  // A click anywhere else closes it, and so does Elti going to the back; ⌥
  // held shows where a profile will open.
  useEffect(() => {
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !anchor.current?.contains(target)) onClose();
    };
    const modifier = (event: KeyboardEvent) => setAlt(event.altKey);
    // Not at once: an assistive tool pressing an item (UI Automation's Invoke,
    // as Narrator and Voice Access press) moves the focus to it first, which in
    // WebView2 can blur the window for a moment, and the click comes after.
    // Closed on that blur, the menu was gone before the click reached it.
    let leaving: ReturnType<typeof setTimeout> | undefined;
    const blur = () => {
      clearTimeout(leaving);
      leaving = setTimeout(() => {
        if (!document.hasFocus()) onClose();
      }, BLUR_GRACE_MS);
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", modifier, true);
    window.addEventListener("keyup", modifier, true);
    window.addEventListener("blur", blur);
    return () => {
      clearTimeout(leaving);
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", modifier, true);
      window.removeEventListener("keyup", modifier, true);
      window.removeEventListener("blur", blur);
    };
  }, [anchor, onClose]);

  const run = (entry: Entry, split: boolean) => {
    onClose();
    if (entry.kind === "environments") setSection("environments");
    else openEnvironment(entry.profile.id, split ? "split" : "tab");
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") onClose();
    else if (event.key === "ArrowDown") setAt((at + 1) % entries.length);
    else if (event.key === "ArrowUp") setAt((at - 1 + entries.length) % entries.length);
    else if (event.key === "Home") setAt(0);
    else if (event.key === "End") setAt(entries.length - 1);
    else if (event.key === "Enter" || event.key === " ") run(entries[at], event.altKey);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const defaultId = list?.defaultProfile ?? null;
  const hint = mac ? t("environments.menu.opensInSplitMac") : t("environments.menu.opensInSplit");
  let index = 0;
  const row = (entry: Entry, content: React.ReactNode) => {
    const mine = index++;
    return (
      <div
        key={entry.kind === "profile" ? entry.profile.id : "environments"}
        role="menuitem"
        tabIndex={-1}
        aria-current={mine === at || undefined}
        className={cx("palette-row !mx-1 !h-6 !gap-2 !px-2", mine === at && "palette-row-on")}
        onPointerMove={() => setAt(mine)}
        onClick={(event) => run(entry, event.altKey)}
      >
        {content}
      </div>
    );
  };

  if (!place) return null;
  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label={t("environments.menu.label")}
      tabIndex={-1}
      className="fixed z-40 flex max-h-[70vh] w-[320px] max-w-[calc(100vw-8px)] flex-col overflow-y-auto rounded-[8px] bg-float py-1 text-[13px] text-ink shadow-[var(--float-bezel-small)] outline-0"
      style={{ top: place.top, right: place.right }}
      onKeyDown={onKeyDown}
    >
      {groups.map((group) => (
        <div key={group.key} role="group" aria-label={group.label} className="flex flex-col">
          <div className="px-3 pt-1.5 pb-0.5 text-[11px] font-semibold text-ink3">{group.label}</div>
          {group.profiles.map((profile) => {
            const on = index === at;
            return row(
              { kind: "profile", profile },
              <>
                <ProfileMark group={profile.group} size={13} />
                <span className="min-w-0 flex-1 truncate">{profile.name}</span>
                {profile.id === defaultId && !(on && alt) ? (
                  <kbd className="kbd flex-none">{newTabKeys(mac)}</kbd>
                ) : on ? (
                  <span className={cx("flex-none text-[11.5px]", alt ? "text-ink" : "text-ink2")}>{hint}</span>
                ) : profile.group === "container" ? (
                  <span className="min-w-0 truncate text-[11.5px] text-ink3">{profile.groupLabel}</span>
                ) : profile.group === "custom" && profile.cwd ? (
                  <span className="min-w-0 truncate text-[11.5px] text-ink3">{homeShort(profile.cwd, info?.home)}</span>
                ) : null}
              </>,
            );
          })}
        </div>
      ))}
      {groups.length > 0 && <div role="separator" className="mx-3 my-1 border-t border-edge" />}
      {row(
        { kind: "environments" },
        <>
          <LayoutList size={13} className="flex-none text-ink2" />
          <span className="min-w-0 flex-1 truncate">{t("environments.menu.showEnvironments")}</span>
          <kbd className="kbd flex-none">{showEnvironmentsKeys(mac)}</kbd>
        </>,
      )}
    </div>,
    document.body,
  );
}
