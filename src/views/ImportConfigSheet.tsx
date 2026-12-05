// Import from ~/.ssh/config: what the file holds, ticked or not, before
// anything is copied into the vault.

import { Download } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Checkbox, Popup, Refusal, Sheet, SheetFooter, SheetTitle, Spinner, cx } from "../components/ui";
import { type ImportCandidate, type ImportReport, api } from "../lib/api";
import { errorText, remedies } from "../lib/errors";
import { useStore } from "../lib/store";

/** Why a row cannot be ticked, or is not ticked to begin with. */
const NOTE = {
  gitRemote: "importConfig.notes.gitRemote",
  exists: "importConfig.notes.exists",
  pattern: "importConfig.notes.pattern",
} as const satisfies Partial<Record<ImportCandidate["state"], string>>;

export function ImportConfigSheet({ onImported, onClose }: { onImported(report: ImportReport): void; onClose(): void }) {
  const groups = useStore((s) => s.vault.groups);
  const { t } = useTranslation();
  // The group made for what comes in, named in the language spoken when the sheet opened.
  const [newGroupName] = useState(() => t("importConfig.newGroup"));
  const [candidates, setCandidates] = useState<ImportCandidate[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Reading the file again, after it failed for a reason that may pass.
  const [reading, setReading] = useState<{ attempt: number; again: boolean }>({ attempt: 0, again: false });
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [copyKeys, setCopyKeys] = useState(true);
  // A group for what comes in, so that it can be looked over and moved in one go.
  const [group, setGroup] = useState<string>(newGroupName);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.sshConfigPreview().then(
      (found) => {
        if (cancelled) return;
        setCandidates(found);
        setTicked(new Set(found.filter((c) => c.state === "ready").map((c) => c.alias)));
      },
      (error) => {
        if (cancelled) return;
        setFailure(errorText(error));
        setReading((last) => ({ ...last, again: remedies(error).includes("tryAgain") }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [reading.attempt]);

  const chosen = useMemo(() => (candidates ?? []).filter((c) => ticked.has(c.alias)), [candidates, ticked]);
  const keyFiles = useMemo(() => new Set(chosen.map((c) => c.keyFile).filter((file): file is string => !!file)), [chosen]);
  const selectable = (candidates ?? []).filter((c) => c.state === "ready" || c.state === "gitRemote");
  const hasImportedGroup = groups.some((g) => g.name.toLowerCase() === newGroupName.toLowerCase());

  const toggle = (alias: string) =>
    setTicked((previous) => {
      const next = new Set(previous);
      if (!next.delete(alias)) next.add(alias);
      return next;
    });

  const submit = async () => {
    if (chosen.length === 0 || importing) return;
    setImporting(true);
    try {
      const report = await api.sshConfigImport({
        aliases: chosen.map((c) => c.alias),
        copyKeys: copyKeys && keyFiles.size > 0,
        group: group || null,
      });
      onClose();
      onImported(report);
    } catch (error) {
      setFailure(errorText(error));
      setImporting(false);
    }
  };

  return (
    <Sheet label={t("importConfig.label")} width={720} refusal={candidates ? failure : null} onClose={onClose} onSubmit={() => void submit()}>
      <SheetTitle mark={<Download size={16} className="text-ink2" style={{ strokeWidth: 1.9 }} />}>{t("importConfig.title")}</SheetTitle>

      <div className="flex min-h-0 flex-col gap-3 px-6 pb-5">
        {!candidates ? (
          failure ? (
            <div className="flex flex-col items-start gap-2.5">
              <Refusal className="flex-none !basis-auto">{failure}</Refusal>
              {reading.again && (
                <Button
                  size="sm"
                  onClick={() => {
                    setFailure(null);
                    setReading((last) => ({ attempt: last.attempt + 1, again: false }));
                  }}
                >
                  {t("common.tryAgain")}
                </Button>
              )}
            </div>
          ) : (
            <p className="flex items-center gap-2 text-[13px] leading-[18px] text-ink2">
              <Spinner />
              {t("importConfig.reading")}
            </p>
          )
        ) : (
          <>
            <p className="text-[13px] leading-[18px] text-ink2">
              {t("importConfig.found", { count: candidates.length })}
            </p>

            <div
              role="table"
              aria-label={t("importConfig.tableLabel")}
              className="flex max-h-[300px] min-h-0 flex-col overflow-y-auto rounded-[5px] bg-well shadow-(--sunk)"
            >
              <div role="row" className="th bar th-sticky">
                <div role="columnheader" style={{ flex: "0 0 34px" }} aria-label={t("importConfig.columns.import")} />
                <div role="columnheader" style={{ flex: "1 1 130px" }}>
                  {t("importConfig.columns.host")}
                </div>
                <div role="columnheader" style={{ flex: "1.6 1 190px" }}>
                  {t("importConfig.columns.address")}
                </div>
                <div role="columnheader" style={{ flex: "0 0 110px" }}>
                  {t("importConfig.columns.jump")}
                </div>
                <div role="columnheader" style={{ flex: "0 0 130px" }}>
                  {t("importConfig.columns.key")}
                </div>
              </div>
              {candidates.map((c, index) => {
                const enabled = c.state === "ready" || c.state === "gitRemote";
                const note = c.state === "ready" ? undefined : t(NOTE[c.state]);
                return (
                  <div
                    key={c.alias}
                    role="row"
                    className={cx("tr", index % 2 === 1 && "tr-alt", !enabled && "text-ink3")}
                    onMouseDown={(event) => {
                      if (!enabled || (event.target as Element).closest("input")) return;
                      event.preventDefault();
                      toggle(c.alias);
                    }}
                  >
                    <div role="cell" style={{ flex: "0 0 34px" }} className="flex items-center">
                      <input
                        type="checkbox"
                        className="check"
                        aria-label={t("importConfig.importAlias", { alias: c.alias })}
                        checked={ticked.has(c.alias)}
                        disabled={!enabled}
                        onChange={() => toggle(c.alias)}
                      />
                    </div>
                    <div role="cell" style={{ flex: "1 1 130px" }} className={cx("font-medium", !enabled && "font-normal")}>
                      {c.alias}
                    </div>
                    <div role="cell" style={{ flex: "1.6 1 190px" }} className="font-mono text-[12px]">
                      {c.target || "–"}
                    </div>
                    {note ? (
                      // Across the jump and key columns, on two lines where it is long (Russian), not cut off.
                      <div role="cell" style={{ flex: "0 0 240px" }} className="line-clamp-2 !whitespace-normal text-[12px] leading-[13px]">
                        {note}
                      </div>
                    ) : (
                      <>
                        <div role="cell" data-clip style={{ flex: "0 0 110px" }} className="text-[12px]">
                          {c.jump ?? "–"}
                        </div>
                        <div role="cell" data-clip style={{ flex: "0 0 130px" }} className="font-mono text-[12px]">
                          {c.keyFile ?? "–"}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              {keyFiles.size > 0 && (
                <Checkbox
                  label={t("importConfig.copyKeys", { count: keyFiles.size })}
                  checked={copyKeys}
                  onChange={setCopyKeys}
                />
              )}
              <label className="flex items-center gap-2 text-[13px]">
                <span className="text-ink2">{t("importConfig.addToGroup")}</span>
                <Popup value={group} onChange={(event) => setGroup(event.target.value)} className="w-[170px]">
                  <option value="">{t("common.none")}</option>
                  {!hasImportedGroup && <option value={newGroupName}>{t("importConfig.newGroupOption", { name: newGroupName })}</option>}
                  {groups.map((g) => (
                    <option key={g.id} value={g.name}>
                      {g.name}
                    </option>
                  ))}
                </Popup>
              </label>
            </div>
            <Refusal className="flex-none !basis-auto">{failure}</Refusal>
          </>
        )}
      </div>

      <SheetFooter
        danger={
          candidates && (
            <span className="text-[12px] text-ink2 tnum">
              {t("importConfig.selected", { chosen: chosen.length, count: selectable.length })}
            </span>
          )
        }
      >
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={chosen.length === 0 || importing} data-autofocus>
          {chosen.length === 0 ? t("importConfig.import") : t("importConfig.importHosts", { count: chosen.length })}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
