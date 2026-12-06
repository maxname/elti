// The sheets of Settings › Sync: starting a sync (and the recovery phrase,
// shown once), joining one from a new device (by a code the other device
// approves, or by the recovery phrase), adding a device from one that syncs,
// and a new recovery phrase.

import { KeyRound, MonitorSmartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Button,
  Checkbox,
  FormRow,
  Hint,
  Lamp,
  Para,
  Refusal,
  Segmented,
  Sheet,
  SheetFooter,
  SheetForm,
  SheetQuestion,
  SheetTitle,
  Spinner,
  TextArea,
  TextField,
} from "../components/ui";
import { type SyncPairingAsk, type SyncPairingStart, type SyncStorage, type SyncWrites, api, isCancelled } from "../lib/api";
import { errorText } from "../lib/errors";
import { formatClock } from "../lib/format";
import { useStore } from "../lib/store";
import { CODE_LENGTH, PHRASE_LENGTH, codeComplete, formatCode, phraseWords, platformName } from "../lib/sync";

/** The 24 words, numbered, in four columns read down. */
export function PhraseWords({ words }: { words: string[] }) {
  const { t } = useTranslation();
  return (
    <ol aria-label={t("settings.sync.phrase.label")} className="sync-phrase selectable grid grid-flow-col grid-cols-4 grid-rows-6 gap-x-3 gap-y-1 rounded-md px-3 py-2.5 font-mono text-[12px] leading-[18px]">
      {words.map((word, index) => (
        <li key={index} className="flex min-w-0 gap-1.5">
          <span aria-hidden className="w-[18px] flex-none text-right text-ink3 tnum">
            {index + 1}
          </span>
          <span className="min-w-0 truncate">{word}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The phrase and what it is for. Done waits for the tick that says it is
 * written down: the phrase is not kept anywhere and is not shown again.
 */
function PhraseStep({ words, onDone }: { words: string[]; onDone(): void }) {
  const { t } = useTranslation();
  const [written, setWritten] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <Sheet label={t("settings.sync.phrase.title")} width={560} onClose={() => written && onDone()} onSubmit={() => written && onDone()}>
      <SheetTitle mark={<KeyRound size={16} className="text-ink2" />}>{t("settings.sync.phrase.title")}</SheetTitle>
      <SheetForm>
        <Para>{t("settings.sync.phrase.text")}</Para>
        <PhraseWords words={words} />
        <Para className="!text-warn">{t("settings.sync.phrase.warning")}</Para>
        <Checkbox label={t("settings.sync.phrase.written")} checked={written} onChange={setWritten} />
      </SheetForm>
      <SheetFooter
        danger={
          <Button
            size="lg"
            onClick={() =>
              void navigator.clipboard.writeText(words.join(" ")).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            {copied ? t("settings.sync.phrase.copied") : t("settings.sync.phrase.copy")}
          </Button>
        }
      >
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!written}>
          {t("common.done")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** Starts a new sync from this device, then shows the recovery phrase. */
export function StartSheet({ storage, place, writes, name, onClose }: { storage: SyncStorage; place: string; writes?: SyncWrites | null; name: string; onClose(): void }) {
  const { t } = useTranslation();
  const vault = useStore((s) => s.vault);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [words, setWords] = useState<string[] | null>(null);

  if (words) return <PhraseStep words={words} onDone={onClose} />;

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      setWords(await api.syncStart(storage, name));
    } catch (error) {
      setRefusal(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet label={t("settings.sync.start.title")} width={500} refusal={refusal} onClose={() => !busy && onClose()} onSubmit={submit}>
      <SheetTitle>{t("settings.sync.start.title")}</SheetTitle>
      <SheetForm>
        <Para>
          {t("settings.sync.start.text", {
            place,
            hosts: t("settings.vault.hosts", { count: vault.hosts.length }),
            keys: t("settings.vault.keys", { count: vault.keys.length }),
            snippets: t("settings.vault.snippets", { count: vault.snippets.length }),
          })}
        </Para>
        <Para>{t("settings.sync.start.phraseNext")}</Para>
        <Unchecked writes={writes} />
        <Refusal>{refusal}</Refusal>
      </SheetForm>
      <SheetFooter>
        {busy && <Spinner />}
        <Button size="lg" keys="esc" disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={busy}>
          {t("settings.sync.start.confirm")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/**
 * A storage that does not check a write over a version says so before it is
 * used: sync works, but two devices changing the sync itself at once could
 * undo each other.
 */
function Unchecked({ writes }: { writes?: SyncWrites | null }) {
  const { t } = useTranslation();
  if (writes !== "unchecked") return null;
  return (
    <p role="note" className="sync-unchecked rounded-md px-2.5 py-1.5 text-[12px] leading-4 text-ink2">
      {t("settings.sync.unchecked")}
    </p>
  );
}

/** The code as a QR code, dark on white whatever the theme: scanners want it so. */
export function QrCode({ modules, label }: { modules: boolean[][]; label: string }) {
  const size = modules.length;
  if (size === 0) return null;
  const quiet = 2;
  const cells: string[] = [];
  modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) cells.push(`M${x + quiet} ${y + quiet}h1v1h-1z`);
    }),
  );
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size + quiet * 2} ${size + quiet * 2}`} className="sync-qr size-[132px] flex-none rounded-[4px]" shapeRendering="crispEdges">
      <rect width="100%" height="100%" fill="var(--color-qr-light)" />
      <path d={cells.join("")} fill="var(--color-qr-dark)" />
    </svg>
  );
}

type JoinStep = "choose" | "code" | "phrase";

/**
 * A new device joins a sync that is there already: with a code that a device
 * which syncs approves, or with the recovery phrase.
 */
export function JoinSheet({ storage, place, writes, name, onClose }: { storage: SyncStorage; place: string; writes?: SyncWrites | null; name: string; onClose(): void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState<JoinStep>("choose");
  const [method, setMethod] = useState<"code" | "phrase">("code");
  const [pairing, setPairing] = useState<SyncPairingStart | null>(null);
  const [phrase, setPhrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const waitForApproval = async () => {
    setRefusal(null);
    setPairing(null);
    try {
      const started = await api.syncPairBegin(storage, name);
      if (!alive.current) return void api.syncPairCancel();
      setPairing(started);
      await api.syncPairWait();
      if (alive.current) onClose();
    } catch (error) {
      if (alive.current && !isCancelled(error)) setRefusal(errorText(error));
    }
  };

  const cancel = () => {
    if (step === "code") void api.syncPairCancel();
    onClose();
  };

  const submit = async () => {
    if (busy) return;
    if (step === "choose") {
      setStep(method);
      if (method === "code") void waitForApproval();
      return;
    }
    if (step === "phrase") {
      if (phraseWords(phrase) !== PHRASE_LENGTH) {
        setRefusal(errorText({ code: "syncPhraseLength", args: { count: phraseWords(phrase) }, message: "" }));
        return;
      }
      setBusy(true);
      setRefusal(null);
      try {
        await api.syncJoinPhrase(storage, name, phrase);
        onClose();
      } catch (error) {
        setRefusal(errorText(error));
      } finally {
        setBusy(false);
      }
    }
  };

  const title = step === "code" ? t("settings.sync.code.title") : t("settings.sync.join.title");
  return (
    <Sheet label={title} width={step === "code" ? 520 : 500} refusal={refusal} onClose={cancel} onSubmit={submit}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        {step === "choose" && (
          <>
            <Para>{t("settings.sync.join.text", { place })}</Para>
            <Unchecked writes={writes} />
            <FormRow label={t("settings.sync.join.how")}>
              <Segmented<"code" | "phrase">
                label={t("settings.sync.join.how")}
                value={method}
                onChange={setMethod}
                options={[
                  { value: "code", label: t("settings.sync.join.withDevice") },
                  { value: "phrase", label: t("settings.sync.join.withPhrase") },
                ]}
              />
              <Hint>{method === "code" ? t("settings.sync.join.withDeviceHint") : t("settings.sync.join.withPhraseHint")}</Hint>
            </FormRow>
          </>
        )}
        {step === "code" && (
          <>
            <Para>{t("settings.sync.code.text")}</Para>
            <div className="flex items-center gap-4">
              {pairing ? <QrCode modules={pairing.qr} label={t("settings.sync.code.qr")} /> : <div className="size-[132px] flex-none" />}
              <div className="flex min-w-0 flex-col gap-2">
                <span aria-label={t("settings.sync.code.code")} className="sync-code selectable font-mono text-[13px] leading-[19px] break-all tnum">
                  {pairing?.code ?? "····-····-····-····-····"}
                </span>
                {pairing && <span className="text-[11px] leading-[14px] text-ink3">{t("settings.sync.code.expires", { time: formatClock(pairing.expiresAt) })}</span>}
                {!refusal && (
                  <span role="status" className="flex items-center gap-2 text-[12px] leading-4 text-ink2">
                    <Lamp tone="warn" hollow />
                    {t("settings.sync.code.waiting")}
                  </span>
                )}
              </div>
            </div>
            <Refusal>{refusal}</Refusal>
          </>
        )}
        {step === "phrase" && (
          <FormRow label={t("settings.sync.phraseEntry.label")} htmlFor="sync-phrase" top>
            <TextArea
              id="sync-phrase"
              data-autofocus
              rows={4}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              placeholder={t("settings.sync.phraseEntry.placeholder")}
              aria-invalid={refusal ? true : undefined}
              className="font-mono"
              value={phrase}
              onChange={(event) => setPhrase(event.target.value)}
            />
            <Refusal>{refusal}</Refusal>
            <Hint>{t("settings.sync.phraseEntry.count", { count: phraseWords(phrase), total: PHRASE_LENGTH })}</Hint>
          </FormRow>
        )}
      </SheetForm>
      <SheetFooter>
        {busy && <Spinner />}
        <Button size="lg" keys="esc" onClick={cancel}>
          {t("common.cancel")}
        </Button>
        {step === "code" ? (
          refusal && (
            <Button kind="primary" size="lg" onClick={() => void waitForApproval()}>
              {t("common.tryAgain")}
            </Button>
          )
        ) : (
          <Button kind="primary" size="lg" type="submit" keys="↵" disabled={busy}>
            {step === "phrase" ? t("settings.sync.phraseEntry.join") : t("settings.sync.join.continue")}
          </Button>
        )}
      </SheetFooter>
    </Sheet>
  );
}

/**
 * From a device that syncs: the code a new device shows, then a question
 * with its name. Saying yes sends it the key, sealed for it alone.
 */
export function AddDeviceSheet({ onDone, onClose }: { onDone(name: string): void; onClose(): void }) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const [ask, setAsk] = useState<SyncPairingAsk | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const cancel = () => {
    if (busy || ask) void api.syncPairCancel();
    onClose();
  };

  const submit = async () => {
    if (busy) return;
    setRefusal(null);
    if (!ask) {
      if (!codeComplete(code)) {
        setRefusal(errorText({ code: "syncCodeInvalid", args: {}, message: "" }));
        return;
      }
      setBusy(true);
      try {
        setAsk(await api.syncPairLookup(code));
      } catch (error) {
        if (!isCancelled(error)) setRefusal(errorText(error));
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    try {
      await api.syncPairApprove();
      onDone(ask.name);
    } catch (error) {
      // Saying no to Touch ID or the passcode needs no word.
      if (!isCancelled(error)) setRefusal(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  if (ask) {
    return (
      <Sheet label={t("settings.sync.add.askTitle", { name: ask.name })} width={480} refusal={refusal} onClose={cancel} onSubmit={submit}>
        <SheetQuestion icon={<MonitorSmartphone size={28} style={{ strokeWidth: 1.5 }} />} title={t("settings.sync.add.askTitle", { name: ask.name })}>
          <Para>{t("settings.sync.add.askText", { platform: platformName(ask.platform) })}</Para>
          <Refusal>{refusal}</Refusal>
        </SheetQuestion>
        <SheetFooter>
          {busy && <Spinner />}
          <Button size="lg" keys="esc" disabled={busy} onClick={cancel}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" size="lg" type="submit" keys="↵" disabled={busy} data-autofocus>
            {t("settings.sync.add.confirm")}
          </Button>
        </SheetFooter>
      </Sheet>
    );
  }

  return (
    <Sheet label={t("settings.sync.add.title")} width={500} refusal={refusal} onClose={cancel} onSubmit={submit}>
      <SheetTitle>{t("settings.sync.add.title")}</SheetTitle>
      <SheetForm>
        <Para>{t("settings.sync.add.text")}</Para>
        <FormRow label={t("settings.sync.add.code")} htmlFor="sync-code" top={!!refusal || busy}>
          <TextField
            id="sync-code"
            data-autofocus
            spellCheck={false}
            autoCapitalize="characters"
            autoComplete="off"
            maxLength={CODE_LENGTH + 4}
            placeholder="XXXX-XXXX-XXXX-XXXX-XXXX"
            aria-invalid={refusal ? true : undefined}
            className="font-mono tnum"
            value={code}
            disabled={busy}
            onChange={(event) => setCode(formatCode(event.target.value))}
          />
          <Refusal>{refusal}</Refusal>
          {busy && (
            <Hint>
              <span role="status">{t("settings.sync.add.looking")}</span>
            </Hint>
          )}
        </FormRow>
      </SheetForm>
      <SheetFooter>
        {busy && <Spinner />}
        <Button size="lg" keys="esc" onClick={cancel}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={busy}>
          {t("settings.sync.add.continue")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** A new recovery phrase, asked first: the old one stops working. */
export function NewPhraseSheet({ onClose }: { onClose(): void }) {
  const { t } = useTranslation();
  const [words, setWords] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  if (words) return <PhraseStep words={words} onDone={onClose} />;
  const make = async () => {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      setWords(await api.syncNewPhrase());
    } catch (error) {
      if (!isCancelled(error)) setRefusal(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet label={t("settings.sync.recovery.confirmTitle")} width={480} refusal={refusal} onClose={onClose} onSubmit={onClose}>
      <SheetQuestion icon={<KeyRound size={28} style={{ strokeWidth: 1.5 }} />} title={t("settings.sync.recovery.confirmTitle")}>
        <Para>{t("settings.sync.recovery.confirmText")}</Para>
        <Refusal>{refusal}</Refusal>
      </SheetQuestion>
      <SheetFooter
        danger={
          <Button kind="danger" size="lg" disabled={busy} onClick={() => void make()}>
            {t("settings.sync.recovery.confirm")}
          </Button>
        }
      >
        {busy && <Spinner />}
        <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
          {t("common.cancel")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
