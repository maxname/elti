// Questions a connection attempt is waiting on: whether to trust a host key,
// a password, a one-time code. They are answered one at a time, each in a sheet.

import { KeyRound, Lock } from "lucide-react";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { type Answer, type AuthPrompt, type HostKeyRequest, type Id, api } from "../lib/api";
import { formatAlgorithm } from "../lib/format";
import { useStore } from "../lib/store";
import { Button, Checkbox, Para, Sheet, SheetFooter, SheetQuestion, TextField } from "./ui";

export function Prompts() {
  const question = useStore((s) => s.questions[0]);
  const answered = useStore((s) => s.answered);
  if (!question) return null;

  const answer = (id: Id, value: Answer) => {
    void api.promptAnswer(id, value);
    answered(id);
  };

  return question.kind === "hostKey" ? (
    <HostKeySheet
      key={question.id}
      request={question.request}
      onAnswer={(accept, remember) => answer(question.id, { kind: "hostKey", accept, remember })}
    />
  ) : (
    <AuthSheet
      key={question.id}
      prompt={question.prompt}
      onAnswer={(reply) => answer(question.id, { kind: "auth", reply })}
    />
  );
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
    <Sheet label={title} width={620} onClose={() => onAnswer(false, false)} onSubmit={() => onAnswer(true, true)}>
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

function AuthSheet({
  prompt,
  onAnswer,
}: {
  prompt: AuthPrompt;
  onAnswer(reply: { values: string[]; remember: boolean } | null): void;
}) {
  const { t } = useTranslation();
  const [values, setValues] = useState(() => prompt.fields.map(() => ""));
  const [remember, setRemember] = useState(false);
  // A password is asked in the interface's words; the server's own questions in the server's.
  const password = prompt.kind === "password" || prompt.kind === "passwordAgain";
  const title = password ? t("prompts.auth.password") : prompt.title || t("prompts.auth.authentication");
  const instructions = prompt.kind === "passwordAgain" ? t("prompts.auth.passwordAgain") : password ? "" : prompt.instructions;

  return (
    <Sheet label={title} width={460} onClose={() => onAnswer(null)} onSubmit={() => onAnswer({ values, remember })}>
      <SheetQuestion icon={<Lock size={28} style={{ strokeWidth: 1.5 }} />} title={title}>
        <p className="selectable font-mono text-[12px] leading-4 text-ink3">{prompt.target}</p>
        {instructions && <Para className="whitespace-pre-wrap">{instructions}</Para>}
        {prompt.fields.map((field, index) => (
          <label key={index} className="mt-1 flex flex-col gap-1 text-[12px] leading-4 text-ink2">
            {password ? t("prompts.auth.password") : field.label || t("prompts.auth.response")}
            <TextField
              type={field.secret ? "password" : "text"}
              value={values[index]}
              onChange={(event) => setValues(values.map((v, i) => (i === index ? event.target.value : v)))}
            />
          </label>
        ))}
        {prompt.canRemember && (
          <Checkbox label={t("prompts.auth.remember")} checked={remember} onChange={setRemember} className="mt-1.5" />
        )}
      </SheetQuestion>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={() => onAnswer(null)}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵">
          {t("common.signIn")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
