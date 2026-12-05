import { Download } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Checkbox, Popup, Refusal, Sheet, SheetFooter, SheetTitle, Spinner, TextField, cx } from "../components/ui";
import { api, asCoreError, type ClientImportLocation, type ClientImportPreview, type ClientImportReport, type ClientImportSource } from "../lib/api";
import { errorText } from "../lib/errors";
import { useStore } from "../lib/store";

const SOURCES = ["termius", "putty", "mobaXterm", "secureCrt", "royalTsx", "iTerm2"] as const satisfies readonly ClientImportSource[];
const EXTENSIONS: Record<ClientImportSource, string[]> = {
  termius: ["csv", "json"],
  putty: ["reg"],
  mobaXterm: ["ini", "mxtsessions", "moba"],
  secureCrt: ["xml", "ini"],
  royalTsx: ["rtsz", "rtsx", "rjson", "json"],
  iTerm2: ["json", "plist"],
};
const PAGE_SIZE = 100;

export function ClientImportSheet({ onConfig, onImported, onClose, onDiscovery }: {
  onDiscovery?():void;
  onConfig(): void;
  onImported(report: ClientImportReport): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const windows = useStore((s) => s.info?.capabilities.os === "windows");
  const [source, setSource] = useState<ClientImportSource | "sshConfig">("sshConfig");
  const [method, setMethod] = useState<"file" | "folder" | "registry">("file");
  const [preview, setPreview] = useState<{ location: ClientImportLocation; data: ClientImportPreview } | null>(null);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [copyKeys, setCopyKeys] = useState(false);
  const [page, setPage] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [keyPrompt, setKeyPrompt] = useState<{ index: string; label: string } | null>(null);
  const [passphrases, setPassphrases] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"reading" | "saving" | null>(null);
  const cancelled = useRef(false);

  const close = () => {
    if (busy === "saving") return;
    cancelled.current = true;
    onClose();
  };

  const read = async (location?: ClientImportLocation) => {
    if (busy) return;
    if (source === "sshConfig") {
      onConfig();
      return;
    }
    setFailure(null);
    setBusy("reading");
    try {
      if (!location) {
        const path = method === "registry" ? null : await open({
          title: t("clientImport.choose"),
          multiple: false,
          directory: method === "folder",
          filters: method === "folder" ? undefined : [{ name: t(`clientImport.sources.${source}`), extensions: EXTENSIONS[source] }],
        });
        if (cancelled.current || (method !== "registry" && typeof path !== "string")) return;
        location = { source, path };
      }
      const data = await api.clientImportPreview(location);
      if (cancelled.current) return;
      setPreview({ location, data });
      const selected = new Set<number>();
      data.hosts.forEach((item, index) => { if (!item.duplicate) selected.add(index); });
      data.snippets.forEach((item, index) => { if (!item.duplicate) selected.add(data.hosts.length + index); });
      setChosen(selected);
      setPage(0);
      setKeyPrompt(null);
      setPassphrases({});
      setCopyKeys(false);
      setStale(false);
    } catch (error) {
      if (!cancelled.current) setFailure(errorText(error));
    } finally {
      if (!cancelled.current) setBusy(null);
    }
  };

  const save = async () => {
    if (!preview || !chosen.size || busy || blocked) return;
    setFailure(null);
    setBusy("saving");
    try {
      const boundary = preview.data.hosts.length;
      const indexes = [...chosen];
      const report = await api.clientImportApply(preview.location, {
        revision: preview.data.revision,
        hosts: indexes.filter((i) => i < boundary),
        snippets: indexes.filter((i) => i >= boundary).map((i) => i - boundary),
        copyKeys,
        passphrases: copyKeys ? passphrases : {},
      });
      onClose();
      onImported(report);
    } catch (error) {
      const described = asCoreError(error);
      setKeyPrompt(described.code === "clientImportPhrase" ? { index: described.args.keyIndex, label: described.args.key } : null);
      setStale(described.code === "clientImportChanged");
      setFailure(errorText(error));
      setBusy(null);
    }
  };

  const back = () => {
    setPreview(null);
    setFailure(null);
    setPassphrases({});
    setKeyPrompt(null);
    setStale(false);
  };

  const data = preview?.data;
  const rows = data ? [
    ...data.hosts.map((host) => ({
      ...host,
      target: `${host.user}@${host.address.includes(":") ? `[${host.address}]` : host.address}:${host.port}`,
    })),
    ...data.snippets.map((item) => ({ ...item, target: t("clientImport.snippet"), group: "", jump: "", key: null, forwards: 0 })),
  ] : [];
  const pageCount = Math.ceil(rows.length / PAGE_SIZE);
  const blocked = data?.hosts.find((row, i) => row.jumpIndex !== null && chosen.has(i) && !chosen.has(row.jumpIndex));
  const keyCount = data?.hosts.filter((row, i) => row.key !== null && chosen.has(i)).length ?? 0;

  return (
    <Sheet key={preview ? "preview" : "source"} label={t("clientImport.title")} width={preview ? 810 : 540} refusal={failure} onClose={close}
      onSubmit={() => void (preview ? stale ? read(preview.location) : save() : read())}>
      <SheetTitle mark={<Download size={16} className="text-ink2" />}>
        {preview ? t("clientImport.preview", { source: t(`clientImport.sources.${preview.location.source}`) }) : t("clientImport.title")}
      </SheetTitle>
      <div className="flex min-h-0 flex-col gap-3 px-6 pb-5 text-[13px]">
        {!data ? (
          <>
            {onDiscovery && <Button onClick={onDiscovery}>{t("clientImport.discovery.title")}</Button>}
            <label className="flex items-center justify-between gap-3">
              {t("clientImport.source")}
              <Popup className="w-56" disabled={!!busy} value={source} onChange={(event) => {
                const value = event.target.value as typeof source;
                setSource(value);
                setMethod(value === "putty" && windows ? "registry" : "file");
                setFailure(null);
              }}>
                <option value="sshConfig">{t("clientImport.sources.sshConfig")}</option>
                {SOURCES.map((name) => <option key={name} value={name}>{t(`clientImport.sources.${name}`)}</option>)}
              </Popup>
            </label>
            {(source === "secureCrt" || (source === "putty" && windows)) && (
              <label className="flex items-center justify-between gap-3">
                {t("clientImport.location")}
                <Popup className="w-56" disabled={!!busy} value={method} onChange={(event) => setMethod(event.target.value as typeof method)}>
                  <option value="file">{t("clientImport.file")}</option>
                  {source === "secureCrt" && <option value="folder">{t("clientImport.folder")}</option>}
                  {source === "putty" && <option value="registry">{t("clientImport.registry")}</option>}
                </Popup>
              </label>
            )}
            {source === "termius" && <p className="text-ink2">{t("clientImport.termiusHelp")}</p>}
          </>
        ) : rows.length === 0 ? (
          <p className="text-ink2">{t("clientImport.empty")}</p>
        ) : (
          <>
            <p className="text-ink2">{t("clientImport.review")}</p>
            <div className="min-h-0 overflow-auto rounded-[5px] bg-well shadow-(--sunk)">
              <div role="table" aria-label={t("clientImport.title")} className="min-w-[670px] max-h-[290px]">
                <div role="row" className="th bar th-sticky">
                  <div role="columnheader" className="w-[66px] flex-none">{t("importConfig.columns.import")}</div>
                  <div role="columnheader" className="flex-[2]">{t("clientImport.name")}</div>
                  <div role="columnheader" className="flex-[3]">{t("importConfig.columns.address")}</div>
                  <div role="columnheader" className="flex-[2]">{t("clientImport.group")}</div>
                  <div role="columnheader" className="flex-[2]">{t("importConfig.columns.jump")}</div>
                  <div role="columnheader" className="flex-[2]">{t("importConfig.columns.key")}</div>
                </div>
                {rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((row, offset) => {
                  const index = page * PAGE_SIZE + offset;
                  return (
                    <div role="row" key={index} className={cx("tr text-[12px]", index % 2 !== 0 && "tr-alt", row.duplicate && "text-ink3")}>
                      <div role="cell" className="flex w-[66px] flex-none items-center">
                        <input type="checkbox" className="check" aria-label={t("importConfig.importAlias", { alias: row.name })}
                          disabled={row.duplicate || !!busy} checked={chosen.has(index)} onChange={() => setChosen((previous) => {
                            const next = new Set(previous);
                            if (!next.delete(index)) next.add(index);
                            return next;
                          })} />
                      </div>
                      <div role="cell" data-clip className="flex-[2] font-medium" title={row.name}>{row.name}</div>
                      <div role="cell" data-clip className="flex-[3]" title={row.target}>{row.target}</div>
                      {row.duplicate ? (
                        <div role="cell" className="flex-[6]">{t("importConfig.notes.exists")}</div>
                      ) : (
                        <>
                          <div role="cell" data-clip className="flex-[2]" title={row.group}>{row.group || "–"}</div>
                          <div role="cell" data-clip className="flex-[2]" title={row.jump}>{row.jump || "–"}</div>
                          <div role="cell" data-clip className="flex-[2] font-mono" title={row.key ?? undefined}>{row.key ?? "–"}</div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            {pageCount > 1 && (
              <div className="flex items-center gap-2">
                <Button size="sm" disabled={page === 0 || !!busy} onClick={() => setPage(page - 1)}>{t("clientImport.previous")}</Button>
                <span className="text-ink2">{t("clientImport.page", { page: page + 1, total: pageCount })}</span>
                <Button size="sm" disabled={page + 1 === pageCount || !!busy} onClick={() => setPage(page + 1)}>{t("clientImport.next")}</Button>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              {keyCount > 0 && <Checkbox label={t("clientImport.copyKeys")} checked={copyKeys} onChange={setCopyKeys} disabled={!!busy} />}
              <span className="text-ink2">{t("clientImport.forwards", { count: data.hosts.reduce((sum, host, i) => sum + (chosen.has(i) ? host.forwards : 0), 0) })}</span>
            </div>
            {copyKeys && keyPrompt && (
              <label className="flex flex-col gap-1">
                <span className="break-all">{t("clientImport.passphrase", { key: keyPrompt.label })}</span>
                <TextField type="password" autoFocus autoComplete="off" disabled={!!busy} value={passphrases[keyPrompt.index] ?? ""}
                  onChange={(event) => setPassphrases({ ...passphrases, [keyPrompt.index]: event.target.value })} />
              </label>
            )}
          </>
        )}
        {!!data?.skipped && <p className="text-ink2">{t("clientImport.skipped", { count: data.skipped })}</p>}
        {busy && <p role="status" className="flex items-center gap-2 text-ink2"><Spinner />{t(busy === "reading" ? "importConfig.reading" : "clientImport.saving")}</p>}
        <Refusal className="flex-none !basis-auto">{failure ?? (blocked ? t("errors.clientImportJump", { host: blocked.name }) : null)}</Refusal>
      </div>
      <SheetFooter danger={data && <span className="text-[12px] text-ink2">{t("clientImport.selected", { count: chosen.size })}</span>}>
        {data && <Button size="lg" disabled={!!busy} onClick={back}>{t("clientImport.back")}</Button>}
        <Button size="lg" keys="esc" onClick={close} disabled={busy === "saving"}>{t("common.cancel")}</Button>
        <Button size="lg" kind="primary" type="submit" keys="↵" disabled={!!busy || (!!preview && !stale && (chosen.size === 0 || !!blocked))} data-autofocus={preview ? true : undefined}>
          {preview ? t(stale ? "common.tryAgain" : "importConfig.import") : t(method === "registry" || source === "sshConfig" ? "clientImport.continue" : "clientImport.choose")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
