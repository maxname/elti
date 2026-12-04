// The sheets of Settings › Vault: exporting the vault to a file with a
// password, importing one, setting the vault's own unlock password (where
// the system has nothing to unlock with), and unlocking with it.

import { open, save } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, FormRow, Hint, Para, Refusal, Sheet, SheetFooter, SheetForm, SheetTitle, TextField } from "../components/ui";
import { type ImportSummary, api, isCancelled } from "../lib/api";
import { errorText } from "../lib/errors";
import { joinPath, tildePath } from "../lib/format";
import { unlock } from "../lib/lock";
import { useStore } from "../lib/store";

/** Fewer characters than this are refused, here as in the core. */
export const MIN_PASSWORD = 8;

const EXTENSION = "eltivault";

/** What is wrong with a new password typed twice, or `null` when it will do. */
export function passwordProblem(password: string, again: string): "short" | "mismatch" | null {
  if ([...password].length < MIN_PASSWORD) return "short";
  if (password !== again) return "mismatch";
  return null;
}

/** "Elti Vault 2026-12-04.eltivault": sorts by date, and says what it is. */
export function exportName(name: (date: string) => string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${name(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`)}.${EXTENSION}`;
}

/** A new password, twice. Refuses a short one or two that differ under the second field. */
function NewPassword({
  password,
  again,
  onPassword,
  onAgain,
  problem,
  hint,
}: {
  password: string;
  again: string;
  onPassword(value: string): void;
  onAgain(value: string): void;
  /** Shown under the fields once the user has tried to go on. */
  problem: string | null;
  hint: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <FormRow label={t("settings.vault.exportSheet.password")} htmlFor="new-password">
        <TextField
          id="new-password"
          type="password"
          data-autofocus
          aria-invalid={problem ? true : undefined}
          value={password}
          onChange={(event) => onPassword(event.target.value)}
        />
      </FormRow>
      <FormRow label={t("settings.vault.exportSheet.again")} htmlFor="new-password-again" top>
        <TextField
          id="new-password-again"
          type="password"
          aria-invalid={problem ? true : undefined}
          value={again}
          onChange={(event) => onAgain(event.target.value)}
        />
        <Refusal>{problem}</Refusal>
        <Hint>{hint}</Hint>
      </FormRow>
    </>
  );
}

/**
 * Export: a password twice, then the save panel, then the file. Cancelling
 * the panel leaves the sheet open with what was typed.
 */
export function ExportSheet({ home, onDone, onClose }: { home: string; onDone(path: string): void; onClose(): void }) {
  const { t } = useTranslation();
  const vault = useStore((s) => s.vault);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy) return;
    const problem = passwordProblem(password, again);
    if (problem) {
      setRefusal(
        problem === "short"
          ? t("errors.backupPasswordShort", { min: MIN_PASSWORD })
          : t("settings.vault.exportSheet.mismatch"),
      );
      return;
    }
    setBusy(true);
    setRefusal(null);
    try {
      const name = exportName((date) => t("settings.vault.exportSheet.fileName", { date }));
      const path = await save({
        title: t("settings.vault.exportSheet.title"),
        defaultPath: home ? joinPath(home, name) : name,
        filters: [{ name: t("settings.vault.exportSheet.filter"), extensions: [EXTENSION] }],
      });
      if (!path) return;
      await api.vaultExport(path, password);
      onDone(tildePath(path, home));
    } catch (error) {
      // The Mac asks who it is before the secrets leave; saying no needs no word.
      if (!isCancelled(error)) setRefusal(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet label={t("settings.vault.exportSheet.title")} width={500} refusal={refusal} onClose={onClose} onSubmit={submit}>
      <SheetTitle>{t("settings.vault.exportSheet.title")}</SheetTitle>
      <SheetForm>
        <Para className="pb-1">
          {t("settings.vault.exportSheet.holds", {
            hosts: t("settings.vault.hosts", { count: vault.hosts.length }),
            keys: t("settings.vault.keys", { count: vault.keys.length }),
            snippets: t("settings.vault.snippets", { count: vault.snippets.length }),
          })}
        </Para>
        <NewPassword
          password={password}
          again={again}
          onPassword={setPassword}
          onAgain={setAgain}
          problem={refusal}
          hint={t("settings.vault.exportSheet.hint", { min: MIN_PASSWORD })}
        />
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={busy || !password}>
          {t("settings.vault.exportSheet.confirm")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** Picks an export to import; `null` when the panel was closed. */
export async function pickExport(home: string, title: string, filter: string): Promise<string | null> {
  const chosen = await open({
    title,
    multiple: false,
    directory: false,
    defaultPath: home || undefined,
    filters: [{ name: filter, extensions: [EXTENSION] }],
  });
  return typeof chosen === "string" ? chosen : null;
}

/** Import: the file is picked already; this asks for its password. A wrong one keeps the sheet open. */
export function ImportSheet({ path, onDone, onClose }: { path: string; onDone(summary: ImportSummary): void; onClose(): void }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = path.split(/[\\/]/).pop() ?? path;
  const title = t("settings.vault.importSheet.title", { name });

  const submit = async () => {
    if (busy || !password) return;
    setBusy(true);
    setRefusal(null);
    try {
      onDone(await api.vaultImport(path, password));
    } catch (error) {
      setRefusal(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet label={title} width={500} refusal={refusal} onClose={onClose} onSubmit={submit}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <FormRow label={t("settings.vault.importSheet.password")} htmlFor="import-password" top>
          <TextField
            id="import-password"
            type="password"
            data-autofocus
            aria-invalid={refusal ? true : undefined}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <Refusal>{refusal}</Refusal>
          <Hint>{t("settings.vault.importSheet.hint")}</Hint>
        </FormRow>
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={busy || !password}>
          {t("settings.vault.importSheet.confirm")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** Sets (or replaces) the vault's own unlock password. */
export function PasswordSheet({ replacing, onClose }: { replacing: boolean; onClose(): void }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = replacing ? t("settings.vault.passwordSheet.changeTitle") : t("settings.vault.passwordSheet.setTitle");

  const submit = async () => {
    if (busy) return;
    const problem = passwordProblem(password, again);
    if (problem) {
      setRefusal(
        problem === "short"
          ? t("errors.unlockPasswordShort", { min: MIN_PASSWORD })
          : t("settings.vault.exportSheet.mismatch"),
      );
      return;
    }
    setBusy(true);
    setRefusal(null);
    try {
      await api.vaultUnlockPassword(password);
      onClose();
    } catch (error) {
      setRefusal(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet label={title} width={500} refusal={refusal} onClose={onClose} onSubmit={submit}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <NewPassword
          password={password}
          again={again}
          onPassword={setPassword}
          onAgain={setAgain}
          problem={refusal}
          hint={t("settings.vault.passwordSheet.hint", { min: MIN_PASSWORD })}
        />
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={busy || !password}>
          {t("settings.vault.passwordSheet.confirm")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** Unlocks with the vault's own password, from the Settings window. */
export function UnlockSheet({ onClose }: { onClose(): void }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = t("settings.vault.unlockSheet.title");

  const submit = async () => {
    if (busy || !password) return;
    setBusy(true);
    const refused = await unlock(password);
    setBusy(false);
    if (refused) setRefusal(refused);
    else onClose();
  };

  return (
    <Sheet label={title} width={440} refusal={refusal} onClose={onClose} onSubmit={submit}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <FormRow label={t("settings.vault.exportSheet.password")} htmlFor="unlock-password" top={!!refusal}>
          <TextField
            id="unlock-password"
            type="password"
            data-autofocus
            aria-invalid={refusal ? true : undefined}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <Refusal>{refusal}</Refusal>
        </FormRow>
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={busy || !password}>
          {t("lock.screen.unlock")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
