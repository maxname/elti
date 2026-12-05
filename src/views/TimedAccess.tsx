import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Checkbox, Hint, Refusal, Sheet, SheetFooter, SheetForm, SheetTitle, TextField } from "../components/ui";
import { type Host, type TimedAgentAccess, api } from "../lib/api";
import { errorText } from "../lib/errors";
import { mutate } from "../lib/store";

export function TimedAccess({ host, onGrant, onClose }: { host: Host; onGrant(): void; onClose(): void }) {
  const { t, i18n } = useTranslation();
  const [access, setAccess] = useState<TimedAgentAccess | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [minutes, setMinutes] = useState("60");
  const [record, setRecord] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const grant = access?.grant;
  const format = (at: number) => new Date(at).toLocaleString(i18n.resolvedLanguage);
  const duration = Number(minutes);
  const valid = Number.isInteger(duration) && duration >= 1 && duration <= 1440;

  useEffect(() => {
    let current = true;
    void api.agentAccessGet(host.id).then(
      (result) => { if (current) setAccess(result); },
      (error) => { if (current) setFailure(errorText(error)); },
    );
    return () => { current = false; };
  }, [host.id, attempt]);

  useEffect(() => {
    if (!grant) return;
    const wake = window.setTimeout(() => {
      setAccess(null);
      setAttempt((current) => current + 1);
    }, Math.max(0, grant.expiresAt - Date.now()));
    return () => window.clearTimeout(wake);
  }, [grant]);

  const choose = async () => {
    setFailure(null);
    try {
      const result = await open({ directory: true });
      if (typeof result === "string") setFolder(result);
    } catch (error) {
      setFailure(errorText(error));
    }
  };

  const change = async (revoke: boolean) => {
    setBusy(true);
    setFailure(null);
    try {
      const result = await mutate(
        () => revoke ? api.agentAccessRevoke(host.id) : api.agentAccessGrant(host.id, duration, record ? folder : null),
        setFailure,
      );
      if (!result) return;
      setAccess(result);
      if (!revoke) onGrant();
    } finally {
      setBusy(false);
    }
  };

  const title = t("timedAccess.title");
  return (
    <Sheet label={title} onClose={onClose}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <p className="font-semibold break-words">{host.label}</p>
        {failure && <Refusal>{failure}</Refusal>}
        {!access && (failure
          ? <div><Button onClick={() => { setFailure(null); setAttempt((current) => current + 1); }}>{t("common.tryAgain")}</Button></div>
          : <p role="status">{t("timedAccess.loading")}</p>)}
        {grant && (
          <div className="flex flex-col gap-1">
            <span role="status">{t("timedAccess.ends", { time: format(grant.expiresAt) })}</span>
            {grant.recordingFolder && <Hint>{t("timedAccess.required")}</Hint>}
          </div>
        )}
        {access && !grant && (
          <>
            <label className="grid gap-1">
              {t("timedAccess.minutes")}
              <TextField type="number" min={1} max={1440} inputMode="numeric" value={minutes}
                onChange={(event) => setMinutes(event.target.value)} />
            </label>
            <Checkbox checked={record} onChange={setRecord} label={t("timedAccess.record")} />
            {record && (
              <>
                <Hint>{t("timedAccess.recordHint")}</Hint>
                <div><Button size="sm" onClick={() => void choose()}>{t("timedAccess.folder")}</Button></div>
                {folder && <span className="max-w-full break-all">{folder}</span>}
              </>
            )}
          </>
        )}
        {access && access.events.length > 0 && (
          <ul aria-label={t("timedAccess.audit")} tabIndex={0} className="grid max-h-40 gap-1 overflow-auto text-ink2">
            {access.events.map((event) => <li key={event.grantId + event.action}>
              {t(`timedAccess.event.${event.action}`, { time: format(event.at) })}
            </li>)}
          </ul>
        )}
      </SheetForm>
      <SheetFooter>
        <Button onClick={onClose}>{t("timedAccess.back")}</Button>
        {grant && <Button disabled={busy} onClick={() => void change(true)}>{t("timedAccess.revoke")}</Button>}
        {access && !grant && (
          <Button kind="primary" disabled={busy || !valid || (record && !folder)} onClick={() => void change(false)}>
            {t("timedAccess.grant")}
          </Button>
        )}
      </SheetFooter>
    </Sheet>
  );
}
