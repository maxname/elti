import { Info, RotateCw, TriangleAlert } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import type { EnvironmentGroup } from "../lib/api";
import { ProfileMark } from "./ProfileMenu";
import { Sheet, SheetTitle, cx } from "./ui";

export function EnvironmentSheet({ group, children, ...props }: ComponentProps<typeof Sheet> & { group: EnvironmentGroup }) {
  return (
    <Sheet {...props}>
      <SheetTitle mark={<ProfileMark group={group} size={16} />}>{props.label}</SheetTitle>
      {children}
    </Sheet>
  );
}

/** A line in the table that says something instead of listing: a look still going. */
export function EngineNote({ tone, title, text, actions }: { tone: "wait" | "warn" | "bad" | "info"; title: string; text?: ReactNode; actions?: ReactNode }) {
  return (
    <div role="row" className="flex min-h-[46px] items-center gap-3 border-b border-edge py-1.5 pr-2.5 pl-[30px]">
      <span className="flex w-4 flex-none justify-center">
        {tone === "wait" ? (
          <RotateCw size={13} className="animate-spin text-ink3" />
        ) : tone === "info" ? (
          <Info size={14} className="text-ink3" />
        ) : (
          <TriangleAlert size={14} className={tone === "bad" ? "text-bad" : "text-warn"} />
        )}
      </span>
      <div role="cell" className="min-w-0 flex-1">
        <p className={cx("text-[13px] leading-[18px]", tone === "bad" && "text-bad")}>{title}</p>
        {text && <p className="selectable text-[11px] leading-[15px] text-ink2">{text}</p>}
      </div>
      {actions && <div className="flex flex-none items-center gap-1.5">{actions}</div>}
    </div>
  );
}
