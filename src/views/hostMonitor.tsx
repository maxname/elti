import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Fact, InspectorSection } from "../components/panes";
import { useLayerActive } from "../components/ui";
import { api, type HostSample, type Id } from "../lib/api";
import { locale, t } from "../lib/i18n";

/** Each visible host has its own clock: filtering another host or changing the
 * selection never triggers extra remote commands. Late replies after hiding a
 * layer or disconnecting cannot restore a previous session's measurements. */
export function useHostMonitor(ids: Id[]) {
  const active = useLayerActive();
  const [visible, setVisible] = useState(!document.hidden);
  const [samples, setSamples] = useState<Record<Id, HostSample | null>>({});
  const jobs = useRef(new Map<Id, () => void>());
  useEffect(() => {
    const change = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  const key = JSON.stringify(active && visible ? [...new Set(ids)].sort() : []);
  useEffect(() => {
    const wanted = new Set<Id>(JSON.parse(key));
    const running = jobs.current;
    for (const [id, cancel] of running) {
      if (!wanted.has(id)) {
        cancel();
        running.delete(id);
      }
    }
    setSamples((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => wanted.has(id))));
    for (const id of wanted) {
      if (running.has(id)) continue;
      let stopped = false;
      let busy = false;
      const poll = async () => {
        if (busy || document.hidden) return;
        busy = true;
        const value = await api.hostMonitor(id).catch(() => null);
        busy = false;
        if (!stopped) setSamples((previous) => ({ ...previous, [id]: value }));
      };
      const timer = window.setInterval(() => void poll(), 30_000);
      running.set(id, () => {
        stopped = true;
        window.clearInterval(timer);
      });
      void poll();
    }
  }, [key]);
  useEffect(() => {
    const running = jobs.current;
    return () => {
      for (const cancel of running.values()) cancel();
      running.clear();
    };
  }, []);
  return samples;
}

function values(sample: HostSample) {
  const na = t("hosts.monitor.unknown");
  const percent = (n: number | null) => (n === null ? na : new Intl.NumberFormat(locale(), { style: "percent" }).format(n / 100));
  const seconds = sample.uptimeSeconds;
  const unit = seconds === null || seconds < 3600 ? "minute" : seconds < 86400 ? "hour" : "day";
  return {
    load: sample.load === null ? na : sample.load.toLocaleString(locale(), { maximumFractionDigits: 2 }),
    memory: percent(sample.memoryPercent),
    disk: percent(sample.disk?.percent ?? null),
    uptime:
      seconds === null
        ? na
        : new Intl.NumberFormat(locale(), { style: "unit", unit, unitDisplay: "short" }).format(
            Math.floor(seconds / { minute: 60, hour: 3600, day: 86400 }[unit]),
          ),
  };
}

export function MonitorLine({ sample }: { sample: HostSample }) {
  const { t } = useTranslation();
  const warning = (sample.disk?.percent ?? 0) > 90;
  return (
    <span
      className={`block text-[11px] leading-4 ${warning ? "text-warn" : "text-ink2"}`}
      title={t("hosts.monitor.summary", values(sample))}
    >
      {warning && <span aria-label={t("hosts.monitor.warning")}>⚠ </span>}
      {t("hosts.monitor.summary", values(sample))}
    </span>
  );
}

export function MonitorDetails({ sample }: { sample: HostSample | null | undefined }) {
  const { t } = useTranslation();
  const v = sample && values(sample);
  return (
    <InspectorSection title={t("hosts.monitor.title")}>
      {sample && v ? (
        <>
          <Fact label={t("hosts.monitor.load")}>{v.load}</Fact>
          <Fact label={t("hosts.monitor.memory")}>{v.memory}</Fact>
          <Fact label={t("hosts.monitor.disk")}>
            <span className="break-all">
              {v.disk} {sample.disk?.mount}
            </span>
          </Fact>
          <Fact label={t("hosts.monitor.uptime")}>{v.uptime}</Fact>
          {(sample.disk?.percent ?? 0) > 90 && <p className="px-3.5 text-xs text-warn">{t("hosts.monitor.warning")}</p>}
        </>
      ) : (
        <p className="px-3.5 text-xs text-ink3">{t(sample === null ? "hosts.monitor.unavailable" : "hosts.monitor.waiting")}</p>
      )}
    </InspectorSection>
  );
}
