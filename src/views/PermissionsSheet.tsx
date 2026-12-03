// Who may read, write and run a file on the server: nine boxes, and the same
// as a number for those who think in 640.

import { useState } from "react";

import { Button, Refusal, Sheet, SheetFooter, SheetTitle, TextField } from "../components/ui";
import { type FileEntry, errorMessage } from "../lib/api";
import { formatMode, parentPath } from "../lib/format";

const WHO = [
  { label: "Owner", shift: 6 },
  { label: "Group", shift: 3 },
  { label: "Others", shift: 0 },
] as const;

const WHAT = [
  { label: "Read", bit: 4 },
  { label: "Write", bit: 2 },
  { label: "Run", bit: 1 },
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
      setRefusal(errorMessage(error));
      setApplying(false);
    }
  };

  return (
    <Sheet label={`Permissions for ${entry.name}`} width={440} refusal={refusal} onClose={onClose} onSubmit={() => void apply()}>
      <SheetTitle>Permissions for “{entry.name}”</SheetTitle>
      <p className="-mt-2 truncate px-6 pb-3 text-[12px] text-ink3">
        <span className="selectable font-mono">{parentPath(entry.path)}</span> on {host}
      </p>

      <div className="flex flex-col gap-3 px-6 pb-5">
        <table aria-label="Who can do what" className="w-full border-separate border-spacing-y-1 text-[13px]">
          <thead>
            <tr className="text-[11px] text-ink2">
              <th className="w-[84px]" />
              {WHAT.map((what) => (
                <th key={what.label} className="font-medium">
                  {folder && what.bit === 1 ? "Open" : what.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {WHO.map((who) => (
              <tr key={who.label}>
                <th scope="row" className="text-left font-normal text-ink2">
                  {who.label}
                </th>
                {WHAT.map((what) => (
                  <td key={what.label} className="text-center">
                    <input
                      type="checkbox"
                      className="check"
                      aria-label={`${who.label} can ${folder && what.bit === 1 ? "open" : what.label.toLowerCase()}`}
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
            As a number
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
        {folder && <p className="text-[12px] leading-4 text-ink3">For a folder, Open lets one list it and reach what is inside.</p>}
        <Refusal className="flex-none !basis-auto">{refusal}</Refusal>
      </div>

      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          Cancel
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={typed === null || applying}>
          Apply
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
