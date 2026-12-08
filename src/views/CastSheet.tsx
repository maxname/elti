import { open, save } from "@tauri-apps/plugin-dialog";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, Hint, Popup, Refusal, Sheet, SheetFooter, SheetForm, SheetTitle } from "../components/ui";
import { api, asCoreError, type CastData, type CastMoment } from "../lib/api";
import { errorText } from "../lib/errors";
import { useStore, type TerminalPane } from "../lib/store";

/** A recording to play; `start`, the seconds into it it opens at (a moment of the journal). */
export function CastPlayer({ cast, start = 0 }: { cast: CastData; start?: number }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const cursor = useRef(0);
  const end = cast.events.at(-1)?.[0] ?? 0;
  const [time, setTime] = useState(() => Math.max(0, Math.min(start, end)));
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  useEffect(() => {
    if (!box.current) return;
    const screen = new Terminal({
      cols: cast.header.width,
      rows: cast.header.height,
      disableStdin: true,
      scrollback: 1000,
      fontSize: 12,
      allowProposedApi: false,
    });
    screen.open(box.current);
    term.current = screen;
    cursor.current = 0;
    return () => {
      screen.dispose();
      term.current = null;
    };
  }, [cast]);
  useEffect(() => {
    if (!playing) return;
    let prev = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = ((now - prev) * speed) / 1000;
      prev = now;
      setTime((old) => Math.min(end, old + dt));
    }, 50);
    return () => clearInterval(timer);
  }, [playing, speed, end]);
  useEffect(() => {
    const screen = term.current;
    if (!screen) return;
    if (cursor.current > 0 && cast.events[cursor.current - 1][0] > time) {
      screen.reset();
      screen.resize(cast.header.width, cast.header.height);
      cursor.current = 0;
    }
    while (cursor.current < cast.events.length && cast.events[cursor.current][0] <= time) {
      const [, kind, data] = cast.events[cursor.current++];
      if (kind === "o") screen.write(data);
      else if (kind === "r") {
        const size = /^(\d+)x(\d+)$/.exec(data);
        if (size && +size[1] > 0 && +size[1] <= 1000 && +size[2] > 0 && +size[2] <= 500) screen.resize(+size[1], +size[2]);
      }
    }
    if (time >= end) setPlaying(false);
  }, [cast, time, end]);
  return (
    <>
      <div className="h-60 overflow-auto bg-well" ref={box} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={!end}
          onClick={() => {
            if (time >= end) setTime(0);
            setPlaying(!playing);
          }}
        >
          {t(playing ? "terminal.cast.pause" : "terminal.cast.play")}
        </Button>
        <input
          aria-label={t("terminal.cast.seek")}
          className="min-w-0 flex-1"
          type="range"
          min={0}
          max={end}
          step="any"
          value={time}
          onChange={(e) => setTime(Number(e.target.value))}
        />
        <span>{t("terminal.cast.position", { now: Math.floor(time), end: Math.ceil(end) })}</span>
        <Popup aria-label={t("terminal.cast.speed")} value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
          {[0.5, 1, 2, 4].map((n) => (
            <option key={n} value={n}>
              {n}×
            </option>
          ))}
        </Popup>
      </div>
    </>
  );
}

/** Recording for pane `pane`, and playing a recording: the one at `moment` when one is given (from the journal). */
export function CastSheet({
  pane,
  size,
  moment = null,
  close,
}: {
  pane: TerminalPane;
  size: { cols: number; rows: number } | null;
  moment?: CastMoment | null;
  close(): void;
}) {
  const { t } = useTranslation();
  const os = useStore((s) => s.info?.capabilities.os);
  const local = !pane.hostId && !pane.quickTarget && (os === "linux" || os === "macos" || os === "android");
  const [input, setInput] = useState(false);
  const [file, setFile] = useState<{ path: string; cast: CastData; start?: number } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  // Opened at a moment of the journal: that recording, there. A part of it rotated away (only the newest few are
  // kept) says so.
  useEffect(() => {
    if (!moment) return;
    let gone = false;
    setError("");
    api.castRead(moment.path).then(
      (cast) => !gone && setFile({ path: moment.path, cast, start: moment.at }),
      (e) => !gone && setError(asCoreError(e).code === "io.notFound" ? t("terminal.journal.recordingGone") : errorText(e)),
    );
    return () => {
      gone = true;
    };
  }, [moment, t]);
  const toggle = async () => {
    if (!pane.sessionId) return;
    const id = pane.sessionId;
    if (pane.recording) await api.castStop(id);
    else {
      const folder = await open({ directory: true });
      if (!folder) return;
      await api.castStart(id, folder, size?.cols ?? 80, size?.rows ?? 24, local && input);
    }
    useStore.getState().updateTerminal(pane.id, { recording: !pane.recording });
    close();
  };
  return (
    <Sheet label={t("terminal.cast.title")} width={660} onClose={close}>
      <SheetTitle>{t("terminal.cast.title")}</SheetTitle>
      <SheetForm>
        <Hint>{t("terminal.cast.hint")}</Hint>
        {local && !pane.recording && <Checkbox label={t("terminal.cast.input")} checked={input} onChange={setInput} />}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || pane.status !== "open" || !pane.sessionId} onClick={() => void act(toggle)}>
            {t(pane.recording ? "terminal.cast.stop" : "terminal.cast.start")}
          </Button>
          <Button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const path = await open({ filters: [{ name: "asciinema", extensions: ["cast"] }] });
                if (path) setFile({ path, cast: await api.castRead(path) });
              })
            }
          >
            {t("terminal.cast.open")}
          </Button>
          {file && (
            <Button
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const dest = await save({ defaultPath: "session.cast" });
                  if (dest) await api.castExport(file.path, dest);
                })
              }
            >
              {t("terminal.cast.export")}
            </Button>
          )}
        </div>
        {file && <CastPlayer key={`${file.path}:${file.start ?? 0}`} cast={file.cast} start={file.start} />}
        <Refusal>{error}</Refusal>
      </SheetForm>
      <SheetFooter>
        <Button onClick={close} keys="esc">
          {t("common.done")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
