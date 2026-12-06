// Questions a connection attempt is waiting on: whether to trust a host key,
// what to do about one that changed, a password, the server's own question,
// the passphrase of a locked key. They are answered one at a time, each in a sheet.
//
// A password or the server's question stays open after it is answered, while
// the server checks: a refused password comes back to the same sheet, which
// flinches and says how many tries are left; the core closes it once it is over.
// A passphrase is checked on this computer the same way, as often as it takes.

import { Key, KeyRound, Lock, ShieldCheck, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { type Answer, type AuthPrompt, type AuthReply, type HostKeyChangedRequest, type HostKeyRequest, type Id, api } from "../lib/api";
import { formatAlgorithm, formatDate, tildePath } from "../lib/format";
import { replay } from "../lib/motion";
import { onThisMachine, useOs } from "../lib/platform";
import { useStore } from "../lib/store";
import { Button, Checkbox, Para, Popup, Sheet, SheetFooter, SheetQuestion, Spinner, TextField } from "./ui";

export function Prompts() {
  const question = useStore((s) => s.questions[0]);
  const answered = useStore((s) => s.answered);
  const decline = useStore((s) => s.decline);
  const setSection = useStore((s) => s.setSection);
  const setQuery = useStore((s) => s.setQuery);
  const refreshVault = useStore((s) => s.refreshVault);
  if (!question) return null;

  const answer = (id: Id, value: Answer) => {
    void api.promptAnswer(id, value);
    answered(id);
  };

  switch (question.kind) {
    case "hostKey":
      return (
        <HostKeySheet
          key={question.id}
          request={question.request}
          onAnswer={(accept, remember) => answer(question.id, { kind: "hostKey", accept, remember })}
        />
      );
    case "hostKeyChanged":
      return (
        <HostKeyChangedSheet
          key={question.id}
          request={question.request}
          onAnswer={(replace) => answer(question.id, { kind: "hostKeyChanged", replace })}
          onShowKnownHosts={() => {
            answer(question.id, { kind: "hostKeyChanged", replace: false });
            // The list narrowed to the host's address, as the other ways there do.
            setSection("knownHosts");
            setQuery(question.request.host);
            void refreshVault();
          }}
        />
      );
    case "auth":
      return (
        <AuthSheet
          key={question.id}
          prompt={question.prompt}
          onAnswer={(reply) => {
            void api.promptAnswer(question.id, { kind: "auth", reply });
            // An answer keeps the sheet open until the server has had its say; Cancel closes it.
            if (!reply) answered(question.id);
          }}
          onWalkAway={() => decline(question.id)}
        />
      );
  }
}

/** Where a server keeps the public half of its host key of this type, to check the fingerprint there. */
function hostKeyFile(algorithm: string): string | null {
  if (algorithm.includes("ed25519")) return "/etc/ssh/ssh_host_ed25519_key.pub";
  if (algorithm.includes("ecdsa")) return "/etc/ssh/ssh_host_ecdsa_key.pub";
  if (algorithm.includes("rsa")) return "/etc/ssh/ssh_host_rsa_key.pub";
  return null;
}

/** "Connect Once" goes in without adding the key to the known hosts, so the next connection asks again. */
function HostKeySheet({
  request,
  onAnswer,
}: {
  request: HostKeyRequest;
  onAnswer(accept: boolean, remember: boolean): void;
}) {
  const notify = useStore((s) => s.notify);
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const address = request.port === 22 ? request.host : `${request.host}:${request.port}`;
  const title = request.knownWithOtherKey
    ? t("prompts.hostKey.anotherKey", { host: request.host })
    : t("prompts.hostKey.firstConnection", { host: request.host });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(request.fingerprint);
      setCopied(true);
    } catch {
      notify(t("prompts.hostKey.notCopied"), "error");
    }
  };

  return (
    <Sheet discardFreely label={title} width={620} onClose={() => onAnswer(false, false)} onSubmit={() => onAnswer(true, true)}>
      <SheetQuestion icon={<KeyRound size={28} style={{ strokeWidth: 1.5 }} />} title={title}>
        <Para>
          {request.knownWithOtherKey ? t("prompts.hostKey.anotherKeyText") : t("prompts.hostKey.firstConnectionText")}
        </Para>
        <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1 text-[12px] leading-[18px]">
          <dt className="text-right text-ink3">{t("prompts.hostKey.host")}</dt>
          <dd className="selectable font-mono text-[11.5px] break-all">{address}</dd>
          <dt className="text-right text-ink3">{t("prompts.hostKey.keyType")}</dt>
          <dd>{formatAlgorithm(request.algorithm)}</dd>
          <dt className="text-right text-ink3">{t("prompts.hostKey.fingerprint")}</dt>
          <dd className="selectable font-mono text-[11.5px] break-all">{request.fingerprint}</dd>
        </dl>
        {hostKeyFile(request.algorithm) && (
          <Para className="mt-1 text-[12px] leading-4">
            <Trans
              i18nKey="prompts.hostKey.checkOnServer"
              values={{ command: `ssh-keygen -lf ${hostKeyFile(request.algorithm)}` }}
              components={{ code: <code className="selectable font-mono text-[11.5px] whitespace-nowrap text-ink" /> }}
            />
          </Para>
        )}
      </SheetQuestion>
      <SheetFooter
        danger={
          <>
            <Button size="lg" onClick={copy}>
              {copied ? t("common.copied") : t("prompts.hostKey.copyFingerprint")}
            </Button>
            <Button size="lg" onClick={() => onAnswer(true, false)}>
              {t("prompts.hostKey.connectOnce")}
            </Button>
          </>
        }
      >
        <Button size="lg" keys="esc" onClick={() => onAnswer(false, false)}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵">
          {t("prompts.hostKey.trustAndConnect")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** A fingerprint with the type of its key, the way OpenSSH prints it: "ED25519 SHA256:…". */
function keyLine(algorithm: string, fingerprint: string): string {
  return `${formatAlgorithm(algorithm)} ${fingerprint}`;
}

/**
 * The saved key and the one presented now, side by side. Disconnect is the
 * default; replacing the saved key asks once more, in the same sheet.
 */
function HostKeyChangedSheet({
  request,
  onAnswer,
  onShowKnownHosts,
}: {
  request: HostKeyChangedRequest;
  onAnswer(replace: boolean): void;
  onShowKnownHosts(): void;
}) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const stepped = useRef(false);
  const host = request.label || request.host;

  // The keyboard follows into the confirmation and back: onto its safe default each time.
  useEffect(() => {
    if (!stepped.current) {
      stepped.current = true;
      return;
    }
    document.querySelector<HTMLElement>('[role="dialog"] [data-autofocus]')?.focus();
  }, [confirming]);
  const date = formatDate(request.savedAt);
  const title = confirming ? t("prompts.hostKeyChanged.confirmTitle", { host }) : t("prompts.hostKeyChanged.title", { host });

  return (
    <Sheet discardFreely
      label={title}
      width={640}
      // Escape and the dimmed window step back from the confirmation, and otherwise disconnect.
      onClose={() => (confirming ? setConfirming(false) : onAnswer(false))}
      onSubmit={() => (confirming ? setConfirming(false) : onAnswer(false))}
    >
      {/* Red around the edge: this is the one question that may mean an attack. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 z-10 rounded-[10px] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-lamp-bad)_60%,transparent)]" />
      {confirming ? (
        <>
          <SheetQuestion icon={<TriangleAlert size={30} className="text-bad" style={{ strokeWidth: 1.6 }} />} title={title}>
            <Para>{t("prompts.hostKeyChanged.confirmText", { date })}</Para>
          </SheetQuestion>
          <SheetFooter
            danger={
              <Button kind="danger" size="lg" onClick={() => onAnswer(true)}>
                {t("prompts.hostKeyChanged.confirm")}
              </Button>
            }
          >
            <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
              {t("common.cancel")}
            </Button>
          </SheetFooter>
        </>
      ) : (
        <>
          <SheetQuestion icon={<TriangleAlert size={30} className="text-bad" style={{ strokeWidth: 1.6 }} />} title={title}>
            <Para>{t("prompts.hostKeyChanged.text", { date })}</Para>
            <Para className="font-semibold text-ink">{t("prompts.hostKeyChanged.nothingSent")}</Para>
          </SheetQuestion>
          <div className="flex flex-none flex-wrap items-start gap-x-6 gap-y-4 pr-6 pb-5 pl-[68px]">
            <div className="flex min-w-0 flex-[1_1_230px] flex-col items-start gap-2">
              <span className="text-[11px] leading-[14px] font-semibold text-ink2">
                {t("prompts.hostKeyChanged.savedOn", { date })}
              </span>
              <span className="selectable font-mono text-[12px] leading-[18px] break-all text-ink">
                {keyLine(request.algorithm, request.savedFingerprint)}
              </span>
            </div>
            <div className="flex min-w-0 flex-[1_1_230px] flex-col items-start gap-2">
              <span className="text-[11px] leading-[14px] font-semibold text-bad">{t("prompts.hostKeyChanged.presentedNow")}</span>
              <span className="selectable font-mono text-[12px] leading-[18px] break-all text-bad">
                {keyLine(request.algorithm, request.offeredFingerprint)}
              </span>
            </div>
          </div>
          <SheetFooter
            danger={
              <Button kind="danger" size="lg" onClick={() => setConfirming(true)}>
                {t("prompts.hostKeyChanged.replace")}
              </Button>
            }
          >
            <Button size="lg" onClick={onShowKnownHosts}>
              {t("prompts.hostKeyChanged.showInKnownHosts")}
            </Button>
            <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
              {t("prompts.hostKeyChanged.disconnect")}
            </Button>
          </SheetFooter>
        </>
      )}
    </Sheet>
  );
}

type Reply = AuthReply | null;

/** How long a key unlocked with a passphrase stays so: until Elti quits (or the vault locks), or for this sign-in only. */
type KeepFor = "quit" | "once";

/**
 * A password, or the server's own question. After an answer the sheet waits
 * for the server: the same question coming again means it was refused.
 */
function AuthSheet({ prompt, onAnswer, onWalkAway }: { prompt: AuthPrompt; onAnswer(reply: Reply): void; onWalkAway(): void }) {
  const { t } = useTranslation();
  const [values, setValues] = useState(() => prompt.fields.map(() => ""));
  const [remember, setRemember] = useState(false);
  const [keepFor, setKeepFor] = useState<KeepFor>("quit");
  const [waiting, setWaiting] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const shown = useRef(prompt);
  const home = useStore((s) => s.info?.home);
  const os = useOs();

  // The question again: refused, or the server's next round. Its fields start empty.
  useEffect(() => {
    if (shown.current === prompt) return;
    shown.current = prompt;
    setValues(prompt.fields.map(() => ""));
    setWaiting(false);
    first.current?.focus();
    // A passphrase is refused in the same words every time: the sheet flinches each time all the same.
    const sheet = first.current?.closest("form");
    if (prompt.kind === "passphraseAgain" && sheet) replay(sheet, "sheet-refused");
  }, [prompt]);

  const passphrase = prompt.kind === "passphrase" || prompt.kind === "passphraseAgain";
  const password = prompt.kind === "password" || prompt.kind === "passwordAgain";
  const refusal =
    prompt.kind === "passwordAgain" && prompt.triesLeft !== null
      ? t("prompts.auth.refused", { count: prompt.triesLeft })
      : prompt.kind === "serverAgain" && prompt.triesLeft !== null
        ? t("prompts.auth.answerRefused", { count: prompt.triesLeft })
        : null;
  const submit = () => {
    if (waiting || ((password || passphrase) && !values[0])) return;
    setWaiting(true);
    onAnswer(passphrase ? { values, remember, keep: !remember && keepFor === "quit" } : { values, remember });
  };
  // Walking away while the server checks an answer: the sheet goes, and the question is declined if it comes back.
  const cancel = () => (waiting ? onWalkAway() : onAnswer(null));
  const setValue = (index: number, value: string) => setValues(values.map((v, i) => (i === index ? value : v)));

  if (prompt.kind === "touch") {
    const title = t("modernKeys.touch");
    return <Sheet discardFreely label={title} width={480} onClose={cancel}>
      <SheetQuestion icon={<Key size={30} />} title={title}>
        <Para>{t("modernKeys.touchDetail", { host: prompt.target })}</Para>
      </SheetQuestion>
      <SheetFooter><Button size="lg" keys="esc" onClick={cancel}>{t("common.cancel")}</Button></SheetFooter>
    </Sheet>;
  }
  if (passphrase) {
    const name = prompt.keyName ?? "";
    const title = t("prompts.passphrase.title", { key: name });
    const file = prompt.keyFile ? tildePath(prompt.keyFile, home) : null;
    const text = file
      ? t(onThisMachine(os, { mac: "prompts.passphrase.fileTextMac", windows: "prompts.passphrase.fileTextWindows", other: "prompts.passphrase.fileText" } as const), {
          file,
          host: prompt.host,
        })
      : t(onThisMachine(os, { mac: "prompts.passphrase.vaultTextMac", windows: "prompts.passphrase.vaultTextWindows", other: "prompts.passphrase.vaultText" } as const), {
          host: prompt.host,
        });
    const wrong = prompt.kind === "passphraseAgain" ? t("prompts.passphrase.wrong") : null;
    return (
      <Sheet discardFreely label={title} width={500} onClose={cancel} onSubmit={submit}>
        <SheetQuestion icon={<Key size={30} style={{ strokeWidth: 1.5 }} />} title={title}>
          <Para className="[overflow-wrap:anywhere]">{text}</Para>
        </SheetQuestion>
        <div className="flex flex-none flex-col items-stretch gap-2.5 pr-6 pb-5 pl-[68px]">
          <TextField
            ref={first}
            type="password"
            autoComplete="off"
            value={values[0] ?? ""}
            placeholder={t("prompts.passphrase.passphrase")}
            aria-label={title}
            aria-invalid={wrong ? true : undefined}
            aria-describedby={wrong ? "passphrase-wrong" : undefined}
            readOnly={waiting}
            onChange={(event) => setValue(0, event.target.value)}
          />
          {wrong && (
            <p id="passphrase-wrong" role="alert" className="-mt-1 text-[12px] leading-4 break-words text-bad">
              {wrong}
            </p>
          )}
          <div className="flex min-h-6 flex-wrap items-center gap-x-2.5 gap-y-1">
            <label htmlFor="passphrase-keep" className={remember ? "text-[13px] text-ink3" : "text-[13px] text-ink2"}>
              {t("prompts.passphrase.keepUnlocked")}
            </label>
            <Popup
              id="passphrase-keep"
              className="w-[190px] flex-none"
              value={keepFor}
              disabled={remember || waiting}
              onChange={(event) => setKeepFor(event.target.value as KeepFor)}
            >
              <option value="quit">{t("prompts.passphrase.untilQuit")}</option>
              <option value="once">{t("prompts.passphrase.once")}</option>
            </Popup>
          </div>
          {prompt.canRemember && (
            <Checkbox label={t("prompts.passphrase.save")} checked={remember} disabled={waiting} onChange={setRemember} />
          )}
        </div>
        <SheetFooter>
          <Button size="lg" keys="esc" onClick={cancel}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" size="lg" type="submit" keys="↵" disabled={waiting || !values[0]} icon={waiting ? <Spinner late /> : undefined}>
            {t("prompts.passphrase.unlock")}
          </Button>
        </SheetFooter>
      </Sheet>
    );
  }

  if (password) {
    const title = t("prompts.auth.passwordTitle", { user: prompt.user, host: prompt.host });
    return (
      <Sheet discardFreely label={title} width={480} refusal={refusal} onClose={cancel} onSubmit={submit}>
        <SheetQuestion icon={<Lock size={30} style={{ strokeWidth: 1.5 }} />} title={title}>
          <Para>{t("prompts.auth.passwordText", { host: prompt.host })}</Para>
        </SheetQuestion>
        <div className="flex flex-none flex-col items-start gap-2.5 pr-6 pb-5 pl-[68px]">
          <TextField
            ref={first}
            type="password"
            value={values[0] ?? ""}
            placeholder={t("prompts.auth.password")}
            aria-label={title}
            aria-describedby={refusal ? "auth-refusal" : undefined}
            readOnly={waiting}
            onChange={(event) => setValue(0, event.target.value)}
          />
          {refusal && (
            <p id="auth-refusal" role="alert" className="text-[12px] leading-4 break-words text-bad">
              {refusal}
            </p>
          )}
          {prompt.canRemember && <Checkbox label={t("prompts.auth.remember")} checked={remember} onChange={setRemember} />}
        </div>
        <SheetFooter>
          <Button size="lg" keys="esc" onClick={cancel}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" size="lg" type="submit" keys="↵" disabled={waiting || !values[0]} icon={waiting ? <Spinner late /> : undefined}>
            {t("common.signIn")}
          </Button>
        </SheetFooter>
      </Sheet>
    );
  }

  // The server's words are shown as they came, in a box of their own, apart from the app's.
  const afterKey = prompt.afterKey !== null;
  const title = afterKey ? t("prompts.auth.questionAfterKey", { host: prompt.host }) : t("prompts.auth.question", { host: prompt.host });
  const single = prompt.fields.length === 1;
  const said = [prompt.title, prompt.instructions, single ? prompt.fields[0].label : ""].filter(Boolean).join("\n");
  return (
    <Sheet discardFreely label={t("prompts.auth.questionLabel", { host: prompt.host })} width={500} refusal={refusal} onClose={cancel} onSubmit={submit}>
      <SheetQuestion icon={<ShieldCheck size={30} style={{ strokeWidth: 1.5 }} />} title={title}>
        <Para>{afterKey ? t("prompts.auth.questionTextAfterKey") : t("prompts.auth.questionText")}</Para>
      </SheetQuestion>
      <div className="flex min-h-0 flex-col items-start gap-2.5 overflow-y-auto pr-6 pb-5 pl-[68px]">
        {said && <ServerWords label={t("prompts.auth.serverText")}>{said}</ServerWords>}
        {prompt.fields.map((field, index) => (
          <div key={index} className="flex flex-col items-start gap-1.5 self-stretch">
            {!single && field.label && <ServerWords label={t("prompts.auth.serverText")}>{field.label}</ServerWords>}
            <TextField
              ref={index === 0 ? first : undefined}
              mono
              type={field.secret ? "password" : "text"}
              value={values[index] ?? ""}
              placeholder={t("prompts.auth.answer")}
              aria-label={t("prompts.auth.answerLabel", { host: prompt.host })}
              aria-describedby={refusal ? "auth-refusal" : undefined}
              readOnly={waiting}
              className="w-[160px]"
              onChange={(event) => setValue(index, event.target.value)}
            />
          </div>
        ))}
        {refusal && (
          <p id="auth-refusal" role="alert" className="text-[12px] leading-4 break-words text-bad">
            {refusal}
          </p>
        )}
        <p className="text-[11px] leading-[15px] text-ink3">{t("prompts.auth.serverWords", { host: prompt.host })}</p>
      </div>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={cancel}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={waiting} icon={waiting ? <Spinner late /> : undefined}>
          {t("prompts.auth.sendAnswer")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** Text the server sent, in its own words: kept apart in a well, and never longer than the sheet. */
function ServerWords({ label, children }: { label: string; children: string }) {
  return (
    <div
      role="note"
      aria-label={label}
      className="selectable max-h-[180px] self-stretch overflow-y-auto rounded-[5px] bg-well px-2.5 py-[7px] font-mono text-[12px] leading-[18px] whitespace-pre-wrap text-ink shadow-(--sunk) [overflow-wrap:anywhere]"
    >
      {children}
    </div>
  );
}
