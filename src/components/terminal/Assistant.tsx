import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { type AssistantAction, type AssistantConfig, type AssistantStatus, type Preview, type Provider, assistant, commandFromResponse, dangerousCommand } from "../../lib/assistant";
import { errorText } from "../../lib/errors";
import { Button, Checkbox, Popup, Refusal, Sheet, SheetFooter, SheetForm, SheetTitle, TextField, ToolButton } from "../ui";
import type { ScreenControl } from "./Screen";

function ProviderFields({ initial, hostedAvailable, onSaved }: {
  initial: AssistantConfig;
  hostedAvailable: boolean;
  onSaved(config: AssistantConfig): void;
}) {
  const { t } = useTranslation();
  const [config, setConfig] = useState(initial);
  const [key, setKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const update = (patch: Partial<AssistantConfig>) => setConfig((old) => ({ ...old, ...patch }));
  const providers: Provider[] = hostedAvailable ? ["anthropic", "openai", "local", "hosted"] : ["anthropic", "openai", "local"];

  const save = async () => {
    setSaving(true);
    setFailure(null);
    try {
      const saved = await assistant.settings({
        provider: config.provider, model: config.model, endpoint: config.endpoint, key: key || null, clearKey,
      });
      setKey("");
      setClearKey(false);
      onSaved(saved);
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {failure && <Refusal>{failure}</Refusal>}
      <label className="grid gap-1">
        {t("assistant.provider")}
        <Popup value={config.provider} onChange={(event) => {
          update({ provider: event.target.value as Provider, model: "", endpoint: "", hasKey: false });
          setKey("");
          setClearKey(false);
        }}>
          {providers.map((provider) => <option key={provider} value={provider}>{t(`assistant.providers.${provider}`)}</option>)}
          {!providers.includes(config.provider) && <option value="hosted" disabled>{t("assistant.providers.hosted")}</option>}
        </Popup>
      </label>
      {config.provider === "local" && (
        <label className="grid gap-1">
          {t("assistant.endpoint")}
          <TextField placeholder="http://127.0.0.1:11434/v1" value={config.endpoint} maxLength={512} onChange={(event) => update({ endpoint: event.target.value })} />
        </label>
      )}
      {config.provider !== "hosted" && (
        <>
          <label className="grid gap-1">
            {t("assistant.model")}
            <TextField value={config.model} maxLength={160} onChange={(event) => update({ model: event.target.value })} />
          </label>
          <label className="grid gap-1">
            {config.provider === "local" ? t("assistant.optionalKey") : t("assistant.key")}
            <TextField type="password" autoComplete="new-password" value={key} maxLength={2048}
              placeholder={config.hasKey ? t("assistant.keySaved") : undefined}
              disabled={clearKey} onChange={(event) => setKey(event.target.value)} />
          </label>
          {config.hasKey && <Checkbox label={t("assistant.removeKey")} checked={clearKey} onChange={setClearKey} />}
        </>
      )}
      <div>
        <Button disabled={saving || !providers.includes(config.provider)} onClick={() => void save()}>{t("common.save")}</Button>
      </div>
    </div>
  );
}

function useAssistantStatus(host: string | null) {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void assistant.status(host).then(
      (value) => { if (active) setStatus(value); },
      (error) => { if (active) setFailure(errorText(error)); },
    );
    return () => { active = false; };
  }, [host, attempt]);
  return { status, setStatus, failure, setFailure, retry: () => { setFailure(null); setAttempt((x) => x + 1); } };
}

export function AssistantSettings({ onClose }: { onClose(): void }) {
  const { t } = useTranslation();
  const { status, failure, retry } = useAssistantStatus(null);
  return (
    <Sheet label={t("assistant.settings")} onClose={onClose}>
      <SheetTitle>{t("assistant.settings")}</SheetTitle>
      <SheetForm>
        {failure && <><Refusal>{failure}</Refusal><Button onClick={retry}>{t("common.tryAgain")}</Button></>}
        {status && <ProviderFields initial={status.config} hostedAvailable={status.hostedAvailable} onSaved={onClose} />}
      </SheetForm>
      <SheetFooter><Button onClick={onClose}>{t("common.cancel")}</Button></SheetFooter>
    </Sheet>
  );
}

export function TerminalAssistant({ host, selected, lastError, canInsert, insert, onClose }: {
  host: string | null;
  selected: string;
  lastError: string;
  canInsert: boolean;
  insert(command: string): boolean;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const { status, setStatus, failure, setFailure, retry } = useAssistantStatus(host);
  const [configuring, configure] = useState(false);
  const [action, setAction] = useState<AssistantAction>("explain");
  const [input, setInput] = useState(selected || lastError);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [acceptedRisk, setAcceptedRisk] = useState(false);
  const [copied, setCopied] = useState(false);
  const pending = useRef<string | null>(null);
  const alive = useRef(true);
  const generation = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (pending.current) void assistant.cancel(pending.current).catch(() => undefined);
      pending.current = null;
    };
  }, []);

  const reset = () => {
    generation.current++;
    const id = pending.current;
    pending.current = null;
    if (id) void assistant.cancel(id).catch(() => undefined);
    setPreview(null);
    setBusy(false);
    setDone(false);
    setAnswer("");
    setAcceptedRisk(false);
    setCopied(false);
  };

  const prepare = async () => {
    const revision = ++generation.current;
    setFailure(null);
    setBusy(true);
    try {
      const draft = await assistant.prepare(host, action, input);
      if (!alive.current || revision !== generation.current) {
        void assistant.cancel(draft.id).catch(() => undefined);
        return;
      }
      pending.current = draft.id;
      setPreview(draft);
    } catch (error) {
      if (alive.current && revision === generation.current) setFailure(errorText(error));
    } finally {
      if (alive.current && revision === generation.current) setBusy(false);
    }
  };
  const send = async (draft: Preview) => {
    if (busy || pending.current !== draft.id) return;
    setBusy(true);
    setFailure(null);
    try {
      await assistant.send(draft.id, (chunk) => {
        if (pending.current === draft.id) setAnswer((old) => old + chunk);
      });
      if (pending.current === draft.id) setDone(true);
    } catch (error) {
      if (pending.current === draft.id) setFailure(errorText(error));
    } finally {
      if (pending.current === draft.id) {
        pending.current = null;
        setBusy(false);
      }
    }
  };
  const toggleHost = async (allowed: boolean) => {
    if (!host || !status) return;
    try {
      await assistant.host(host, allowed);
      if (!allowed) reset();
      setStatus({ ...status, allowed });
    } catch (error) {
      setFailure(errorText(error));
    }
  };
  const command = action === "command" && done ? commandFromResponse(answer) : null;
  const danger = command !== null && dangerousCommand(command);
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setFailure(errorText({ code: "aiCopy", args: {}, message: "" }));
    }
  };
  const sent = preview && pending.current !== preview.id;
  const maySend = status?.allowed && preview && !sent && !done && !busy;
  return (
    <Sheet label={t("assistant.title")} width={640} onClose={onClose}>
      <SheetTitle>{t("assistant.title")}</SheetTitle>
      <SheetForm>
        {failure && <Refusal>{failure}</Refusal>}
        {!status && failure && <Button onClick={retry}>{t("common.tryAgain")}</Button>}
        {status && host && <Checkbox label={t("assistant.allowHost")} checked={status.allowed} onChange={(enabled) => void toggleHost(enabled)} />}
        {status && (
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => { reset(); configure(!configuring); }}>
              {t(configuring ? "assistant.back" : "assistant.settings")}
            </Button>
          </div>
        )}
        {status && configuring && (
          <ProviderFields initial={status.config} hostedAvailable={status.hostedAvailable} onSaved={(config) => {
            setStatus({ ...status, config });
            configure(false);
          }} />
        )}
        {status?.allowed && !configuring && !preview && (
          <>
            <label className="grid gap-1">
              {t("assistant.action")}
              <Popup value={action} disabled={busy} onChange={(event) => {
                const next = event.target.value as AssistantAction;
                setAction(next);
                setInput(next === "explain" ? selected || lastError : "");
              }}>
                <option value="explain">{t("assistant.explain")}</option>
                <option value="command">{t("assistant.command")}</option>
              </Popup>
            </label>
            {action === "explain" && selected && lastError && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={busy} onClick={() => setInput(selected)}>{t("assistant.selection")}</Button>
                <Button size="sm" disabled={busy} onClick={() => setInput(lastError)}>{t("assistant.lastError")}</Button>
              </div>
            )}
            <label className="grid gap-1">
              {t(action === "command" ? "assistant.description" : "assistant.output")}
              <textarea rows={4} maxLength={32768} disabled={busy} value={input} onChange={(event) => setInput(event.target.value)}
                className="input min-w-0 resize-y p-2 font-mono" />
            </label>
          </>
        )}
        {preview && (
          <>
            <p className="min-w-0 break-all text-ink2">{t("assistant.destination", { endpoint: preview.destination, model: preview.model })}</p>
            <p className="text-ink2">{t("assistant.exact")}</p>
            <pre className="selectable max-h-40 overflow-auto rounded bg-well p-2 text-xs break-all whitespace-pre-wrap">{preview.text}</pre>
            {busy && <p role="status">{t("assistant.streaming")}</p>}
            {answer && <pre aria-label={t("assistant.answer")} className="selectable max-h-48 overflow-auto rounded bg-well p-2 text-xs break-all whitespace-pre-wrap">{answer}</pre>}
            {command && <p className="text-ink2">{t(canInsert ? "assistant.insertNote" : "assistant.bracketedOnly")}</p>}
            {danger && (
              <>
                <Refusal>{t("assistant.danger")}</Refusal>
                <Checkbox label={t("assistant.understand")} checked={acceptedRisk} onChange={setAcceptedRisk} />
              </>
            )}
            {copied && <p role="status">{t("assistant.copied")}</p>}
          </>
        )}
      </SheetForm>
      <SheetFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        {preview && !busy && <Button onClick={reset}>{t("assistant.edit")}</Button>}
        {preview && busy && <Button onClick={reset}>{t("assistant.stop")}</Button>}
        {status?.allowed && !configuring && !preview &&
          <Button kind="primary" disabled={busy || !input.trim()} onClick={() => void prepare()}>{t("assistant.review")}</Button>}
        {maySend && <Button kind="primary" onClick={() => void send(preview)}>{t("assistant.approve")}</Button>}
        {command && <Button disabled={danger && !acceptedRisk} onClick={() => void copy(command)}>{t("assistant.copy")}</Button>}
        {command && canInsert && <Button kind="primary" disabled={danger && !acceptedRisk} onClick={() => {
          if (insert(command)) onClose();
        }}>{t("assistant.insert")}</Button>}
      </SheetFooter>
    </Sheet>
  );
}

export function AssistantButton({ screen, host, note, open, active, phone }: {
  screen: () => ScreenControl | null | undefined;
  host: string | null;
  note: string | null;
  open: boolean;
  active: boolean;
  phone?: boolean;
}) {
  const { t } = useTranslation();
  const [context, setContext] = useState<{ selection: string; lastError: string } | null>(null);
  useEffect(() => { if (!active) setContext(null); }, [active]);
  return (
    <>
      <ToolButton label={t("assistant.title")} aria-haspopup="dialog" className={phone ? "!size-11" : undefined}
        onClick={() => {
          const existing = screen()?.assistantContext?.();
          setContext({ selection: existing?.selection ?? "", lastError: existing?.lastError || note || "" });
        }}>
        <Sparkles size={phone ? 20 : 16} />
      </ToolButton>
      {active && context && (
        <TerminalAssistant host={host} selected={context.selection} lastError={context.lastError}
          canInsert={open && Boolean(screen()?.bracketed)}
          onClose={() => setContext(null)} insert={(command) => {
            const target = screen();
            if (!target?.open || !target.bracketed) return false;
            target.paste(command);
            target.focus();
            return true;
          }} />
      )}
    </>
  );
}
