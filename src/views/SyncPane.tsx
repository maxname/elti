// Settings › Sync: where sync goes, how it is doing, the devices that share
// it, the recovery phrase, and the journal of conflicts it settled. The core
// keeps the state (`sshterm_core::sync`) and says when it changes
// (`sync-status`); this pane only shows it and asks.

import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { Laptop, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Confirm, Lamp, Refusal, TextField, cx } from "../components/ui";
import { type CloudFolder, type SyncDevice, type SyncStatus, type SyncStorage, api, isCancelled } from "../lib/api";
import { errorText } from "../lib/errors";
import { tildePath } from "../lib/format";
import { isPhone } from "../lib/platform";
import { useStore } from "../lib/store";
import { conflictText, deviceSeen, platformName, syncFailure, syncLamp, syncLine } from "../lib/sync";
import { Note, Row, Rule, Words } from "./SettingsWindow";
import { AddDeviceSheet, JoinSheet, NewPhraseSheet, StartSheet } from "./SyncSheets";

type SyncSheet =
  | { kind: "start"; storage: SyncStorage; place: string }
  | { kind: "join"; storage: SyncStorage; place: string }
  | { kind: "add" }
  | { kind: "remove"; device: SyncDevice }
  | { kind: "phrase" }
  | { kind: "turnOff" };

/** How many journal entries show before Show All. */
const JOURNAL_SHOWN = 5;

/** The state of sync, kept current by `sync-status`. */
function useSyncStatus(): [SyncStatus | null, (status: SyncStatus) => void, string | null] {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    const stop = listen<SyncStatus>("sync-status", (event) => setStatus(event.payload));
    api.syncStatus().then(
      (first) => !stopped && setStatus((now) => now ?? first),
      (error) => !stopped && setFailure(errorText(error)),
    );
    return () => {
      stopped = true;
      void stop.then((unlisten) => unlisten());
    };
  }, []);
  return [status, setStatus, failure];
}

export function SyncPane() {
  const { t } = useTranslation();
  const [status, setStatus, unreadable] = useSyncStatus();
  const [sheet, setSheet] = useState<SyncSheet | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [retry, setRetry] = useState<{ run(): void } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<unknown>) => {
    setFailure(null);
    setRetry(null);
    setDone(null);
    setBusy(true);
    try {
      await action();
    } catch (error) {
      if (!isCancelled(error)) {
        setFailure(errorText(error));
        setRetry({ run: () => void run(action) });
      }
    } finally {
      setBusy(false);
    }
  };

  if (unreadable) {
    return (
      <Row>
        <Refusal>{unreadable}</Refusal>
      </Row>
    );
  }
  if (!status) return null;

  const failed = failure && (
    <Row>
      <Refusal>{failure}</Refusal>
      {retry && (
        <Button size="sm" className="flex-none" onClick={retry.run}>
          {t("common.tryAgain")}
        </Button>
      )}
    </Row>
  );

  const sheets = (
    <>
      {sheet?.kind === "start" && <StartSheet storage={sheet.storage} place={sheet.place} name={status.deviceName} onClose={() => setSheet(null)} />}
      {sheet?.kind === "join" && <JoinSheet storage={sheet.storage} place={sheet.place} name={status.deviceName} onClose={() => setSheet(null)} />}
      {sheet?.kind === "add" && (
        <AddDeviceSheet
          onClose={() => setSheet(null)}
          onDone={(name) => {
            setSheet(null);
            setDone(t("settings.sync.add.done", { name }));
          }}
        />
      )}
      {sheet?.kind === "remove" && (
        <Confirm
          title={t("settings.sync.devices.removeTitle", { name: sheet.device.name })}
          confirm={t("settings.sync.devices.remove")}
          onClose={() => setSheet(null)}
          onConfirm={() => run(async () => setStatus(await api.syncRemoveDevice(sheet.device.id)))}
        >
          {t("settings.sync.devices.removeText")}
        </Confirm>
      )}
      {sheet?.kind === "phrase" && <NewPhraseSheet onClose={() => setSheet(null)} />}
      {sheet?.kind === "turnOff" && (
        <Confirm title={t("settings.sync.turnOff.title")} confirm={t("settings.sync.turnOff.confirm")} onClose={() => setSheet(null)} onConfirm={() => run(async () => setStatus(await api.syncTurnOff()))}>
          {t("settings.sync.turnOff.text")}
        </Confirm>
      )}
    </>
  );

  if (status.phase === "off") {
    return (
      <>
        <SetupRows
          status={status}
          busy={busy}
          onRename={(deviceName) => setStatus({ ...status, deviceName })}
          onTurnOn={(storage) =>
            run(async () => {
              const found = await api.syncInspect(storage);
              setSheet({ kind: found.inUse ? "join" : "start", storage, place: found.place });
            })
          }
        />
        {failed}
        {sheets}
      </>
    );
  }

  if (status.phase === "removed") {
    return (
      <>
        <Row label={t("settings.sync.status")}>
          <Lamp tone="bad" />
          <Words>{syncLine(status)}</Words>
          <Note>{t("settings.sync.removedNote")}</Note>
        </Row>
        <Row>
          <Button disabled={busy} onClick={() => void run(async () => setStatus(await api.syncTurnOff()))}>
            {t("settings.sync.removedReset")}
          </Button>
        </Row>
        {failed}
      </>
    );
  }

  return (
    <>
      <StatusRow status={status} onSync={() => void run(async () => setStatus(await api.syncNow()))} />
      <Row label={t("settings.sync.storage")}>
        <span className="selectable min-w-0 font-mono text-[12px] break-all" title={status.place ?? undefined}>
          {tildePath(status.place ?? "", useStore.getState().info?.home ?? "")}
        </span>
        <Note>{t("settings.sync.storageNote")}</Note>
      </Row>
      <Row label={t("settings.sync.thisDevice")} htmlFor="sync-name">
        <NameField
          value={status.deviceName}
          onCommit={(name) => void run(async () => setStatus(await api.syncRename(name)))}
        />
      </Row>
      <Rule />
      <Row label={t("settings.sync.devices.label")}>
        <DeviceList devices={status.devices} onRemove={(device) => setSheet({ kind: "remove", device })} />
        <Button disabled={status.phase === "locked"} onClick={() => setSheet({ kind: "add" })}>
          {t("settings.sync.add.button")}
        </Button>
        <Note>{t("settings.sync.add.note")}</Note>
        {done && (
          <span role="status" className="selectable basis-full text-[12px] leading-4 break-words text-ink2">
            {done}
          </span>
        )}
      </Row>
      <Row label={t("settings.sync.recovery.label")}>
        <Button onClick={() => setSheet({ kind: "phrase" })}>{t("settings.sync.recovery.button")}</Button>
        <Note>{t("settings.sync.recovery.note")}</Note>
      </Row>
      <Rule />
      <ConflictRows status={status} busy={busy} onClear={() => void run(async () => setStatus(await api.syncClearConflicts()))} />
      <Rule />
      <Row>
        <Button kind="danger" disabled={busy} onClick={() => setSheet({ kind: "turnOff" })}>
          {t("settings.sync.turnOff.button")}
        </Button>
        <Note>{t("settings.sync.turnOff.note")}</Note>
      </Row>
      {failed}
      {sheets}
    </>
  );
}

/** Sync is off: where it would go, and the name this device would have there. */
function SetupRows({ status, busy, onRename, onTurnOn }: { status: SyncStatus; busy: boolean; onRename(name: string): void; onTurnOn(storage: SyncStorage): void }) {
  const { t } = useTranslation();
  const os = useStore((s) => s.info?.capabilities.os);
  const home = useStore((s) => s.info?.home ?? "");
  const [path, setPath] = useState(status.storage?.kind === "folder" ? status.storage.path : "");
  const [clouds, setClouds] = useState<CloudFolder[]>([]);
  useEffect(() => {
    api.syncCloudFolders().then(setClouds, () => setClouds([]));
  }, []);
  const phone = isPhone(os);
  const typed = path.trim();

  const choose = async () => {
    const chosen = await open({ directory: true, multiple: false, title: t("settings.sync.chooseTitle"), defaultPath: typed || home || undefined });
    if (typeof chosen === "string") setPath(chosen);
  };

  return (
    <>
      <Row label={t("settings.sync.status")}>
        <Lamp {...syncLamp("off")} />
        <Words>{syncLine(status)}</Words>
        <Note>{t("settings.sync.offNote")}</Note>
      </Row>
      <Rule />
      <Row label={t("settings.sync.folder")} htmlFor="sync-folder">
        <TextField
          id="sync-folder"
          mono
          className="min-w-0 flex-[1_1_240px]"
          placeholder={phone ? t("settings.sync.folderPlaceholderPhone") : t("settings.sync.folderPlaceholder")}
          value={path}
          onChange={(event) => setPath(event.target.value)}
        />
        {!phone && (
          <Button size="sm" onClick={() => void choose().catch(() => undefined)}>
            {t("settings.sync.choose")}
          </Button>
        )}
        {clouds.length > 0 && (
          <span className="flex basis-full flex-wrap items-center gap-1.5">
            <span className="text-[11px] leading-[15px] text-ink3">{t("settings.sync.found")}</span>
            {clouds.map((cloud) => (
              <Button key={cloud.path} size="sm" aria-pressed={cloud.path === typed} onClick={() => setPath(cloud.path)}>
                {cloud.name}
              </Button>
            ))}
          </span>
        )}
        <Note>{t("settings.sync.folderNote")}</Note>
      </Row>
      <Row label={t("settings.sync.thisDevice")} htmlFor="sync-name">
        <NameField value={status.deviceName} onCommit={onRename} />
        <Note>{t("settings.sync.nameNote")}</Note>
      </Row>
      <Rule />
      <Row>
        <Button kind="primary" disabled={busy || typed === "" || status.deviceName.trim() === ""} onClick={() => onTurnOn({ kind: "folder", path: typed })}>
          {t("settings.sync.turnOn")}
        </Button>
        <Note>{t("settings.sync.turnOnNote")}</Note>
      </Row>
    </>
  );
}

function StatusRow({ status, onSync }: { status: SyncStatus; onSync(): void }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  // "Synced 3 min ago" moves on by itself.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const lamp = syncLamp(status.phase);
  const why = syncFailure(status);
  return (
    <Row label={t("settings.sync.status")}>
      <Lamp tone={lamp.tone} hollow={lamp.hollow} />
      <Words>
        <span role="status">{syncLine(status, now)}</span>
      </Words>
      <div className="min-w-0 flex-[1_1_0]" />
      <Button disabled={status.phase === "syncing" || status.phase === "locked"} onClick={onSync}>
        {status.phase === "failed" ? t("common.tryAgain") : t("settings.sync.syncNow")}
      </Button>
      {why && <Refusal>{why}</Refusal>}
    </Row>
  );
}

/** The device's name, kept when the field is left or Return pressed; an empty name is put back. */
function NameField({ value, onCommit }: { value: string; onCommit(name: string): void }) {
  const { t } = useTranslation();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const name = text.trim();
    if (name !== "" && name !== value) onCommit(name);
    else setText(value);
  };
  return (
    <TextField
      id="sync-name"
      aria-label={t("settings.sync.thisDevice")}
      maxLength={64}
      className="min-w-0 flex-[0_1_260px]"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        if (event.key === "Escape") setText(value);
      }}
    />
  );
}

function DeviceList({ devices, onRemove }: { devices: SyncDevice[]; onRemove(device: SyncDevice): void }) {
  const { t } = useTranslation();
  return (
    <ul aria-label={t("settings.sync.devices.label")} className="sync-devices mb-1 flex basis-full flex-col overflow-hidden rounded-md">
      {devices.map((device) => {
        const Icon = device.platform === "ios" || device.platform === "android" ? Smartphone : Laptop;
        return (
          <li key={device.id} className="flex min-h-[34px] items-center gap-2.5 px-2.5 py-1">
            <Icon size={15} className="flex-none text-ink2" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13px] leading-4">
                {device.name}
                {device.thisDevice && <span className="text-ink3"> · {t("settings.sync.devices.thisOne")}</span>}
              </span>
              <span className="truncate text-[11px] leading-[14px] text-ink3">
                {platformName(device.platform)} · {deviceSeen(device.lastSyncAt)}
              </span>
            </span>
            {!device.thisDevice && (
              <Button size="sm" aria-label={t("settings.sync.devices.removeNamed", { name: device.name })} onClick={() => onRemove(device)}>
                {t("settings.sync.devices.removeShort")}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ConflictRows({ status, busy, onClear }: { status: SyncStatus; busy: boolean; onClear(): void }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const entries = status.conflicts;
  if (entries.length === 0) {
    return (
      <Row label={t("settings.sync.conflicts.label")}>
        <Words quiet>{t("settings.sync.conflicts.none")}</Words>
        <Note>{t("settings.sync.conflicts.note")}</Note>
      </Row>
    );
  }
  const shown = all ? entries : entries.slice(0, JOURNAL_SHOWN);
  return (
    <Row label={t("settings.sync.conflicts.label")}>
      <Words>{t("settings.sync.conflicts.count", { count: entries.length })}</Words>
      <div className="min-w-0 flex-[1_1_0]" />
      <Button size="sm" disabled={busy || status.phase === "locked"} onClick={onClear}>
        {t("settings.sync.conflicts.clear")}
      </Button>
      <ul aria-label={t("settings.sync.conflicts.label")} className="sync-journal flex basis-full flex-col gap-1.5 pt-1">
        {shown.map((entry) => {
          const text = conflictText(entry);
          return (
            <li key={entry.id} className="flex min-w-0 flex-col">
              <span className="text-[12px] leading-4 break-words">{text.title}</span>
              <span className="selectable text-[11px] leading-[15px] break-words text-ink3">{text.detail}</span>
            </li>
          );
        })}
      </ul>
      {entries.length > JOURNAL_SHOWN && (
        <button type="button" className={cx("link text-[12px] leading-4")} onClick={() => setAll(!all)}>
          {all ? t("settings.sync.conflicts.fewer") : t("settings.sync.conflicts.all", { count: entries.length })}
        </button>
      )}
      <Note>{t("settings.sync.conflicts.note")}</Note>
    </Row>
  );
}
