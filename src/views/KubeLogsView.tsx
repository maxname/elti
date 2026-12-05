import { Logs, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PaletteButton, Title, TitleTools } from "../components/chrome";
import { StatusBar, StatusItem } from "../components/panes";
import { Checkbox, Lamp, ToolButton } from "../components/ui";
import { Channel, api, isCancelled, type KubeLogEvent } from "../lib/api";
import { errorText } from "../lib/errors";
import type { KubeLogsTab } from "../lib/store";

const MAX_LOG = 256 * 1024;

export function KubeLogsView({ tab }: { tab: KubeLogsTab }) {
  const { t } = useTranslation();
  const [attempt, retry] = useState(0);
  const [previous, setPrevious] = useState(false);
  const [state, setState] = useState<"connecting" | "live" | "ended" | "failed">("connecting");
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const viewport = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    let alive = true;
    let running = true;
    let timer: number | undefined;
    let buffer = "";
    const decoder = new TextDecoder();
    const id = crypto.randomUUID();
    const flush = () => {
      timer = undefined;
      const batch = buffer;
      buffer = "";
      setText((previous) => (previous + batch).slice(-MAX_LOG));
    };
    setText("");
    setState("connecting");
    setError(null);
    const events = new Channel<KubeLogEvent>();
    events.onmessage = (event) => {
      if (!alive) return;
      if (!(event instanceof ArrayBuffer) && !ArrayBuffer.isView(event)) {
        setState("live");
        return;
      }
      buffer = (buffer + decoder.decode(event, { stream: true })).slice(-MAX_LOG);
      if (timer === undefined) timer = window.setTimeout(flush, 75);
    };
    void api.kubeLogs(tab.kubernetes, previous, id, events).then(() => {
      if (alive) setState("ended");
    }, (failure) => {
      if (alive && !isCancelled(failure)) {
        setError(errorText(failure));
        setState("failed");
      }
    }).finally(() => {
      running = false;
      if (!alive) return;
      if (timer !== undefined) window.clearTimeout(timer);
      buffer += decoder.decode();
      flush();
    });
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
      if (running) void api.connectCancel(id).catch(() => undefined);
    };
  }, [tab.kubernetes, previous, attempt]);

  useEffect(() => {
    const node = viewport.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [text]);
  const tone = state === "live" ? "good" : state === "failed" ? "bad" : state === "connecting" ? "warn" : "off";

  return (
    <>
      <Title mark={<Logs size={14} />} detail={tab.target} mono={false}>{t("kubernetes.logs.tab", { name: tab.title })}</Title>
      <TitleTools>
        <Checkbox label={t("kubernetes.logs.previous")} checked={previous} onChange={setPrevious} />
        <ToolButton label={t("kubernetes.logs.restart")} onClick={() => retry((n) => n + 1)}><RotateCw size={16} /></ToolButton>
        <PaletteButton />
      </TitleTools>
      <div
        ref={viewport}
        tabIndex={0}
        aria-label={t("kubernetes.logs.output")}
        className="min-h-0 flex-1 overflow-auto bg-well px-4 py-3"
        onScroll={(event) => {
          const node = event.currentTarget;
          follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 32;
        }}
      >
        <pre className="selectable whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[12px] leading-[18px]">{text}</pre>
      </div>
      <StatusBar left={[
        <StatusItem><Lamp tone={tone} hollow={tone === "warn"} /><span>{t(previous && state === "live" ? "kubernetes.logs.readingPrevious" : `kubernetes.logs.${state}`)}</span></StatusItem>,
        error && <StatusItem className="text-bad"><span role="alert" className="truncate" title={error}>{error}</span></StatusItem>,
      ]} />
    </>
  );
}
