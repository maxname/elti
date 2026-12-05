// Where the new pane of a split connects: the same host as the pane it is
// split from, chosen already, or another one.

import { Columns2, Rows2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Host, Id } from "../../lib/api";
import { hostTarget } from "../../lib/format";
import { onThisMachine, useOs } from "../../lib/platform";
import type { SplitDirection } from "../../lib/store";
import { useStore } from "../../lib/store";
import { Button, FormRow, Hint, Popup, Sheet, SheetFooter, SheetForm, SheetTitle } from "../ui";

/** The choice that stands for a shell on this computer. */
const LOCAL = "";

export function SplitSheet({
  direction,
  hostId,
  onSplit,
  onClose,
}: {
  direction: SplitDirection;
  /** The host of the pane it is split from; `null` for this computer. */
  hostId: Id | null;
  onSplit(host: Host | null): void;
  onClose(): void;
}) {
  const hosts = useStore((s) => s.vault.hosts);
  const local = useStore((s) => s.info?.capabilities.localTerminal ?? false);
  const os = useOs();
  const { t } = useTranslation();
  const sorted = useMemo(() => [...hosts].sort((a, b) => a.label.localeCompare(b.label)), [hosts]);
  // The host it is split from, while it is still in the vault; otherwise the first there is.
  const [choice, setChoice] = useState<string>(() => {
    if (hostId !== null && sorted.some((h) => h.id === hostId)) return hostId;
    if (hostId === null && local) return LOCAL;
    return sorted[0]?.id ?? LOCAL;
  });
  const host = sorted.find((h) => h.id === choice) ?? null;
  const possible = host !== null || (choice === LOCAL && local);
  const title = direction === "right" ? t("terminal.split.rightTitle") : t("terminal.split.downTitle");

  const submit = () => {
    if (!possible) return;
    onClose();
    onSplit(host);
  };

  return (
    <Sheet label={title} onClose={onClose} onSubmit={submit}>
      <SheetTitle
        mark={
          direction === "right" ? (
            <Columns2 size={16} className="text-ink2" style={{ strokeWidth: 1.9 }} />
          ) : (
            <Rows2 size={16} className="text-ink2" style={{ strokeWidth: 1.9 }} />
          )
        }
      >
        {title}
      </SheetTitle>
      <SheetForm>
        <FormRow label={t("terminal.split.sessionOn")} htmlFor="split-host">
          <Popup id="split-host" value={choice} onChange={(event) => setChoice(event.target.value)}>
            {local && <option value={LOCAL}>{onThisMachine(os, { mac: t("terminal.split.thisMac"), windows: t("terminal.split.thisPc"), other: t("terminal.split.thisComputer") })}</option>}
            {sorted.map((h) => (
              <option key={h.id} value={h.id}>
                {h.label}
              </option>
            ))}
          </Popup>
          {host && <Hint>{hostTarget(host)}</Hint>}
        </FormRow>
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!possible} data-autofocus>
          {t("terminal.split.open")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
