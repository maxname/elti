// The connection being made, step by step: what is done, what is under way,
// what is still to come. When an attempt stops, the step it stopped at is
// marked, the paragraph under the list says why and what to look at, and the
// log of the attempt sits in a well beside its Copy Log button.

import { Check, Copy, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { ConnectStep, CoreError } from "../lib/api";
import {
  type Connecting,
  failedStep,
  failureText,
  logMessage,
  logText,
  logTime,
  positionText,
  stepDetail,
  stepLabel,
} from "../lib/connectProgress";
import { actionLabel, remedies } from "../lib/errors";
import { Button, HostMark, Spinner, cx } from "./ui";

export function ConnectProgress({
  host,
  color,
  target,
  connecting,
  error,
  active,
  onCancel,
  onTryAgain,
  onConnect,
  onEditHost,
  onShowKnownHosts,
  onClose,
}: {
  /** The host's name, for the heading. */
  host: string;
  color: string | null;
  /** `user@address`, with the jump host when there is one. */
  target: string;
  connecting: Connecting;
  /** Why the attempt stopped; null while it is going on. */
  error: CoreError | null;
  /** Whether the tab is in front: only then does ↵ try again. */
  active: boolean;
  /** Stops waiting while connecting; without it there is no Cancel. */
  onCancel?(): void;
  onTryAgain(): void;
  /**
   * The connection has not been started: it waits for Connect (a tab
   * reopened from last time on a host that would ask something).
   */
  onConnect?(): void;
  /** Opens the host's sheet; without it there is no Edit Host…. */
  onEditHost?(): void;
  /** Opens Known Hosts at the host, offered when its key is the reason; without it there is none. */
  onShowKnownHosts?(error: CoreError): void;
  /** Closes the tab; without it there is no Close Tab. */
  onClose?(): void;
}) {
  const { t } = useTranslation();
  const stopped = error !== null;
  const steps = connecting.steps;
  const failed = failedStep(steps);
  const position = positionText(steps, stopped);

  // ↵ presses Try Again, from this view or from nowhere in particular, unless
  // a sheet is open over the tab or the key has a use where it was pressed.
  const root = useRef<HTMLDivElement>(null);
  const held = !stopped && onConnect !== undefined;
  const again = useRef(onTryAgain);
  again.current = (held && onConnect) || onTryAgain;
  useEffect(() => {
    if (!(stopped || held) || !active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      const here = !target || target === document.body || target === document.documentElement || !!root.current?.contains(target);
      if (!here || target?.closest("button, input, select, textarea, a")) return;
      if (document.querySelector("[role=dialog]")) return;
      event.preventDefault();
      again.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stopped, held, active]);

  return (
    <div ref={root} className="flex h-full min-h-0 flex-1 flex-col items-stretch overflow-y-auto px-6 py-[22px]">
      <div className="w-full max-w-[552px]">
        <div className="flex min-w-0 items-center gap-2">
          {color && <HostMark color={color} size={11} />}
          <h2 className="min-w-0 truncate text-[15px] leading-5 font-semibold">
            {stopped ? t("connect.failedTitle", { host }) : held ? t("connect.heldTitle", { host }) : t("connect.title", { host })}
          </h2>
        </div>
        <p className="selectable mt-[3px] truncate font-mono text-[12px] leading-4 text-ink2">{target}</p>

        {steps.length > 0 && (
          <ol aria-label={t("connect.steps")} className="mt-3.5 flex flex-col gap-0.5">
            {steps.map((step, index) => (
              <StepRow key={index} step={step} steps={steps} />
            ))}
          </ol>
        )}

        {held ? (
          <>
            <p className="mt-3.5 text-[13px] leading-[18px] text-ink2">{t("connect.held")}</p>
            <div className="mt-3.5 flex flex-wrap gap-2">
              <Button kind="primary" keys="↵" onClick={onConnect}>
                {t("common.connect")}
              </Button>
              {onEditHost && <Button onClick={onEditHost}>{t("connect.editHost")}</Button>}
              {onClose && <Button onClick={onClose}>{t("terminal.ended.closeTab")}</Button>}
            </div>
          </>
        ) : stopped ? (
          <>
            <p role="alert" className="selectable mt-3.5 text-[13px] leading-[18px] break-words text-ink2">
              {failureText(failed, error)}
            </p>
            <div className="mt-3.5 flex flex-wrap gap-2">
              <Button kind="primary" keys="↵" onClick={onTryAgain}>
                {t("common.tryAgain")}
              </Button>
              {onEditHost && <Button onClick={onEditHost}>{t("connect.editHost")}</Button>}
              {onShowKnownHosts && error && remedies(error).includes("showInKnownHosts") && (
                <Button onClick={() => onShowKnownHosts(error)}>{actionLabel("showInKnownHosts")}</Button>
              )}
              {onClose && <Button onClick={onClose}>{t("terminal.ended.closeTab")}</Button>}
            </div>
            <ConnectLog connecting={connecting} />
          </>
        ) : (
          <>
            {steps.length === 0 && (
              <p className="after-wait mt-3 flex items-center gap-2 text-[13px] leading-[18px] text-ink2">
                <Spinner />
                {t("files.waiting")}
              </p>
            )}
            {onCancel && (
              <Button size="sm" className="mt-3" onClick={onCancel}>
                {t("common.cancel")}
              </Button>
            )}
          </>
        )}
        {/* For screen readers: where the attempt is, said again as it changes. */}
        <p aria-live="polite" className="sr-only">
          {position}
        </p>
      </div>
    </div>
  );
}

function StepRow({ step, steps }: { step: ConnectStep; steps: ConnectStep[] }) {
  const detail = stepDetail(step);
  const failed = step.state === "failed";
  return (
    <li
      className={cx(
        "flex min-h-6 items-center gap-2.5 text-[13px] leading-4",
        step.state === "pending" ? "text-ink3" : failed ? "text-bad" : "text-ink",
        (step.state === "running" || failed) && "font-medium",
      )}
      aria-current={step.state === "running" ? "step" : undefined}
    >
      <StepMark state={step.state} />
      <span className="min-w-0 flex-1 py-1 break-words">{stepLabel(step, steps)}</span>
      {detail && (
        <span className={cx("max-w-[45%] flex-none truncate font-mono text-[11.5px] font-normal", failed ? "text-bad" : "text-ink3")}>{detail}</span>
      )}
    </li>
  );
}

/** Done, under way, still to come or failed: a shape each, so colour is never the only sign. */
function StepMark({ state }: { state: ConnectStep["state"] }) {
  return (
    <span aria-hidden className="flex w-3.5 flex-none items-center justify-center">
      {state === "done" ? (
        <Check size={14} className="text-good" style={{ strokeWidth: 2.6 }} />
      ) : state === "failed" ? (
        <X size={14} className="text-bad" style={{ strokeWidth: 2.8 }} />
      ) : state === "running" ? (
        <Spinner size={14} />
      ) : (
        <span className="block h-[7px] w-[7px] rounded-full shadow-[inset_0_0_0_1.5px_var(--color-ink3)]" />
      )}
    </span>
  );
}

/** The log of the attempt, in a well, newest line last. */
function ConnectLog({ connecting }: { connecting: Connecting }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [notCopied, setNotCopied] = useState(false);
  const well = useRef<HTMLDivElement>(null);
  const lines = connecting.log;

  useEffect(() => {
    const node = well.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [lines.length]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(logText(lines));
      setNotCopied(false);
      setCopied(true);
    } catch {
      setNotCopied(true);
    }
  };

  if (lines.length === 0) return null;
  return (
    <section aria-label={t("connect.logTitle")} className="mt-[22px]">
      <div className="mb-1.5 flex items-center gap-2">
        <h3 className="flex-1 text-[11px] leading-[14px] font-semibold text-ink3">{t("connect.logTitle")}</h3>
        <Button size="sm" icon={<Copy size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => void copy()}>
          {copied ? t("common.copied") : t("connect.copyLog")}
        </Button>
      </div>
      {notCopied && (
        <p role="alert" className="mb-1.5 text-[12px] leading-4 text-bad">
          {t("connect.notCopied")}
        </p>
      )}
      <div
        ref={well}
        tabIndex={0}
        role="log"
        className="selectable max-h-[240px] overflow-y-auto rounded-[5px] bg-well px-2.5 py-[7px] font-mono text-[11.5px] leading-4 whitespace-pre-wrap shadow-(--sunk) outline-none [overflow-wrap:anywhere] focus-visible:shadow-(--focus)"
      >
        {lines.map((line, index) => (
          <div key={index} className={line.code === "failed" ? "text-bad" : "text-ink2"}>
            {logTime(line.at)}  {logMessage(line)}
          </div>
        ))}
      </div>
    </section>
  );
}
