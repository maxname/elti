// Who may read, write and run a file on the server: nine boxes, and the same
// as a number for those who think in 640.

import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { Button, Refusal, Sheet, SheetFooter, SheetTitle, TextField } from "../components/ui";
import type { FileEntry } from "../lib/api";
import { errorText } from "../lib/errors";
import { formatMode, parentPath } from "../lib/format";

const WHO = [
  { id: "owner", shift: 6 },
  { id: "group", shift: 3 },
  { id: "others", shift: 0 },
] as const;

const WHAT = [
  { id: "read", bit: 4 },
  { id: "write", bit: 2 },
  { id: "run", bit: 1 },
] as const;

/** Three octal digits, as `chmod` takes them. */
function parseMode(text: string): number | null {
  return /^[0-7]{3}$/.test(text.trim()) ? Number.parseInt(text.trim(), 8) : null;
}

export function PermissionsSheet({
  entry,
  host,
  onApply,
  onClose,
}: {
  entry: FileEntry;
  host: string;
  /** Resolves when the server took the change; a rejection is shown in the sheet. */
  onApply(mode: number): Promise<void>;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const initial = (entry.permissions ?? 0) & 0o777;
  const [mode, setMode] = useState(initial);
  const [number, setNumber] = useState(initial.toString(8).padStart(3, "0"));
  const [refusal, setRefusal] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const folder = entry.kind === "dir";
  const typed = parseMode(number);

  const flip = (shift: number, bit: number) => {
    const next = mode ^ (bit << shift);
    setMode(next);
    setNumber(next.toString(8).padStart(3, "0"));
  };

  const apply = async () => {
    if (typed === null || applying) return;
    if (typed === initial) {
      onClose();
      return;
    }
    setApplying(true);
    setRefusal(null);
    try {
      await onApply(typed);
      onClose();
    } catch (error) {
      setRefusal(errorText(error));
      setApplying(false);
    }
  };

  return (
    <Sheet label={t("permissions.label", { name: entry.name })} width={440} refusal={refusal} onClose={onClose} onSubmit={() => void apply()}>
      <SheetTitle>{t("permissions.title", { name: entry.name })}</SheetTitle>
      <p className="-mt-2 truncate px-6 pb-3 text-[12px] text-ink3">
        <Trans
          i18nKey="permissions.where"
          values={{ path: parentPath(entry.path), host }}
          components={{ path: <span className="selectable font-mono" /> }}
        />
      </p>

      <div className="flex flex-col gap-3 px-6 pb-5">
        <table aria-label={t("permissions.table")} className="w-full border-separate border-spacing-y-1 text-[13px]">
          <thead>
            <tr className="text-[11px] text-ink2">
              <th className="w-[84px]" />
              {WHAT.map((what) => (
                <th key={what.id} className="font-medium">
                  {folder && what.bit === 1 ? t("permissions.what.open") : t(`permissions.what.${what.id}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {WHO.map((who) => (
              <tr key={who.id}>
                <th scope="row" className="text-left font-normal text-ink2">
                  {t(`permissions.who.${who.id}`)}
                </th>
                {WHAT.map((what) => (
                  <td key={what.id} className="text-center">
                    <input
                      type="checkbox"
                      className="check"
                      aria-label={t(`permissions.can.${who.id}`, {
                        what: folder && what.bit === 1 ? t("permissions.verb.open") : t(`permissions.verb.${what.id}`),
                      })}
                      checked={(mode & (what.bit << who.shift)) !== 0}
                      onChange={() => flip(who.shift, what.bit)}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>

        <div className="flex items-center gap-2.5 text-[13px]">
          <label htmlFor="perm-number" className="w-[84px] text-ink2">
            {t("permissions.asNumber")}
          </label>
          <TextField
            id="perm-number"
            mono
            inputMode="numeric"
            className="!w-[64px]"
            value={number}
            aria-invalid={typed === null ? true : undefined}
            onChange={(event) => {
              setNumber(event.target.value);
              const parsed = parseMode(event.target.value);
              if (parsed !== null) setMode(parsed);
            }}
          />
          <span className="selectable font-mono text-[12px] text-ink2">{formatMode(typed ?? mode, entry.kind)}</span>
        </div>
        {folder && <p className="text-[12px] leading-4 text-ink3">{t("permissions.folderNote")}</p>}
        <Refusal className="flex-none !basis-auto">{refusal}</Refusal>
      </div>

      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={typed === null || applying}>
          {t("permissions.apply")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
