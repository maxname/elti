// Import from ~/.ssh/config: what the file holds, ticked or not, before
// anything is copied into the vault.

import { Download } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Button, Checkbox, Popup, Refusal, Sheet, SheetFooter, SheetTitle, Spinner, cx } from "../components/ui";
import { type ImportCandidate, type ImportReport, api, errorMessage } from "../lib/api";
import { useStore } from "../lib/store";

/** Why a row cannot be ticked, or is not ticked to begin with. */
const NOTE: Partial<Record<ImportCandidate["state"], string>> = {
  gitRemote: "Looks like a Git remote",
  exists: "In the vault already",
  pattern: "A pattern, not a single host",
};

const NEW_GROUP = "Imported";

export function ImportConfigSheet({ onImported, onClose }: { onImported(report: ImportReport): void; onClose(): void }) {
  const groups = useStore((s) => s.vault.groups);
  const [candidates, setCandidates] = useState<ImportCandidate[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [copyKeys, setCopyKeys] = useState(true);
  // A group for what comes in, so that it can be looked over and moved in one go.
  const [group, setGroup] = useState<string>(NEW_GROUP);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.sshConfigPreview().then(
      (found) => {
        if (cancelled) return;
        setCandidates(found);
        setTicked(new Set(found.filter((c) => c.state === "ready").map((c) => c.alias)));
      },
      (error) => !cancelled && setFailure(errorMessage(error)),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const chosen = useMemo(() => (candidates ?? []).filter((c) => ticked.has(c.alias)), [candidates, ticked]);
  const keyFiles = useMemo(() => new Set(chosen.map((c) => c.keyFile).filter((file): file is string => !!file)), [chosen]);
  const selectable = (candidates ?? []).filter((c) => c.state === "ready" || c.state === "gitRemote");
  const hasImportedGroup = groups.some((g) => g.name.toLowerCase() === NEW_GROUP.toLowerCase());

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
      setFailure(errorMessage(error));
      setImporting(false);
    }
  };

  const hosts = (count: number) => `${count} ${count === 1 ? "Host" : "Hosts"}`;

  return (
    <Sheet label="Import from the SSH config file" width={720} refusal={candidates ? failure : null} onClose={onClose} onSubmit={() => void submit()}>
      <SheetTitle mark={<Download size={16} className="text-ink2" style={{ strokeWidth: 1.9 }} />}>Import from ~/.ssh/config</SheetTitle>

      <div className="flex min-h-0 flex-col gap-3 px-6 pb-5">
        {!candidates ? (
          failure ? (
            <Refusal className="flex-none !basis-auto">{failure}</Refusal>
          ) : (
            <p className="flex items-center gap-2 text-[13px] leading-[18px] text-ink2">
              <Spinner />
              Reading the file
            </p>
          )
        ) : (
          <>
            <p className="text-[13px] leading-[18px] text-ink2">
              {candidates.length} {candidates.length === 1 ? "entry" : "entries"} found. The ones you tick are copied into the vault. The file
              itself is not changed.
            </p>

            <div
              role="table"
              aria-label="Hosts found in the config file"
              className="flex max-h-[300px] min-h-0 flex-col overflow-y-auto rounded-[5px] bg-well shadow-(--sunk)"
            >
              <div role="row" className="th bar th-sticky">
                <div role="columnheader" style={{ flex: "0 0 34px" }} aria-label="Import" />
                <div role="columnheader" style={{ flex: "1 1 130px" }}>
                  Host
                </div>
                <div role="columnheader" style={{ flex: "1.6 1 190px" }}>
                  Address
                </div>
                <div role="columnheader" style={{ flex: "0 0 110px" }}>
                  Jump host
                </div>
                <div role="columnheader" style={{ flex: "0 0 130px" }}>
                  Key
                </div>
              </div>
              {candidates.map((c, index) => {
                const enabled = c.state === "ready" || c.state === "gitRemote";
                const note = NOTE[c.state];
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
                        aria-label={`Import ${c.alias}`}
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
                    {note && c.state !== "exists" ? (
                      <div role="cell" style={{ flex: "0 0 240px" }} className="text-[12px]">
                        {note}
                      </div>
                    ) : (
                      <>
                        <div role="cell" style={{ flex: "0 0 110px" }} className="text-[12px]">
                          {c.state === "exists" ? note : (c.jump ?? "–")}
                        </div>
                        <div role="cell" style={{ flex: "0 0 130px" }} className="font-mono text-[12px]">
                          {c.state === "exists" ? "" : (c.keyFile ?? "–")}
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
                  label={`Copy the ${keyFiles.size === 1 ? "key" : `${keyFiles.size} keys`} these hosts use into the vault`}
                  checked={copyKeys}
                  onChange={setCopyKeys}
                />
              )}
              <label className="flex items-center gap-2 text-[13px]">
                <span className="text-ink2">Add to group</span>
                <Popup value={group} onChange={(event) => setGroup(event.target.value)} className="w-[170px]">
                  <option value="">None</option>
                  {!hasImportedGroup && <option value={NEW_GROUP}>{NEW_GROUP} (new)</option>}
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
              {chosen.length} of {selectable.length} selected
            </span>
          )
        }
      >
        <Button size="lg" keys="esc" onClick={onClose}>
          Cancel
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={chosen.length === 0 || importing} data-autofocus>
          {chosen.length === 0 ? "Import" : `Import ${hosts(chosen.length)}`}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
