import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Checkbox,
  FormRow,
  Hint,
  Popup,
  Sheet,
  SheetFooter,
  SheetForm,
  SheetTitle,
  TextArea,
  TextField,
  Refusal,
} from "../components/ui";
import { Fact } from "../components/panes";
import { api, errorMessage, type SshKey } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { mutate, useStore } from "../lib/store";

/** Only fixed OpenSSH options enter the shell. PIN and passphrase stay in the PTY. */
export function enrollmentCommand(algorithm: "ed25519-sk" | "ecdsa-sk", resident: boolean, verify: boolean) {
  return ["ssh-keygen -t", algorithm, resident && "-O resident", verify && "-O verify-required"].filter(Boolean).join(" ");
}

/** The default profile may be a container on a saved SSH host. Enrol and renew
 * only in a discovered shell on this device. */
function useLocalShell() {
  return useStore((s) => {
    const shells = s.environments?.profiles.filter((p) => p.group === "local" && !p.missing && !p.hidden && p.foundKey);
    return shells?.find((shell) => shell.firstChoice) ?? shells?.[0];
  });
}

export function Enrollment({ close }: { close(): void }) {
  const { t } = useTranslation();
  const [algorithm, setAlgorithm] = useState<"ed25519-sk" | "ecdsa-sk">("ed25519-sk");
  const [resident, setResident] = useState(false);
  const [verify, setVerify] = useState(false);
  const command = enrollmentCommand(algorithm, resident, verify);
  const shell = useLocalShell();
  const run = () => {
    if (!shell) return;
    close();
    useStore.getState().openTerminal(null, command, shell);
  };
  return (
    <Sheet label={t("modernKeys.enrol")} onClose={close} onSubmit={run}>
      <SheetTitle>{t("modernKeys.enrol")}</SheetTitle>
      <SheetForm>
        <FormRow label={t("keys.new.type")} htmlFor="sk-algorithm">
          <Popup
            id="sk-algorithm"
            value={algorithm}
            onChange={(e) => setAlgorithm(e.target.value === "ecdsa-sk" ? "ecdsa-sk" : "ed25519-sk")}
          >
            <option value="ed25519-sk">sk-ed25519</option>
            <option value="ecdsa-sk">sk-ecdsa</option>
          </Popup>
        </FormRow>
        <Checkbox checked={resident} onChange={setResident} label={t("modernKeys.resident")} />
        <Checkbox checked={verify} onChange={setVerify} label={t("modernKeys.verify")} />
        <code>{command}</code>
        <Hint>{t("modernKeys.enrolHint")}</Hint>
      </SheetForm>
      <SheetFooter>
        <Button keys="esc" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" type="submit" keys="↵" disabled={!shell}>
          {t("modernKeys.run")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

export function CertificateDetails({ item }: { item: SshKey }) {
  const { t } = useTranslation();
  const cert = item.certificate;
  if (!cert) return null;
  const date = (n: number) => (n <= 8.64e12 ? formatDateTime(n * 1000) : String(n));
  const now = Date.now() / 1000;
  return (
    <>
      <Fact label={t("modernKeys.from")}>{date(cert.validAfter)}</Fact>
      <Fact label={t("modernKeys.until")}>{cert.validBefore === null ? t("modernKeys.forever") : date(cert.validBefore)}</Fact>
      <Fact label={t("modernKeys.principals")}>
        <span className="break-all">{cert.principals.join(", ") || t("modernKeys.any")}</span>
      </Fact>
      {cert.validBefore !== null && cert.validBefore - now <= 7 * 86400 && (
        <p className="mx-3.5 text-xs text-bad">{t(cert.validBefore <= now ? "modernKeys.expired" : "modernKeys.expiring")}</p>
      )}
    </>
  );
}

export function CertificateSheet({ item, close }: { item: SshKey; close(): void }) {
  const { t } = useTranslation();
  const terminal = useStore((s) => s.info?.capabilities.localTerminal);
  const shell = useLocalShell();
  const [text, setText] = useState("");
  // A command is never taken from a vault, a certificate or a server.
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (value: string | null) => {
    if (busy) return;
    setBusy(true);
    if (await mutate(() => api.keyCertificate(item.id, value), setError)) close();
    setBusy(false);
  };
  const chooseCertificate = async () => {
    try {
      const path = await open({ multiple: false, directory: false });
      if (!path) return;
      setText(await api.readCertificate(path));
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };
  return (
    <Sheet
      label={t("modernKeys.certificate")}
      onClose={close}
      onSubmit={() => {
        if (text.trim()) void save(text.trim());
      }}
    >
      <SheetTitle>{t("modernKeys.certificate")}</SheetTitle>
      <SheetForm>
        <FormRow label={t("modernKeys.certificate")} htmlFor="ssh-cert" top>
          <TextArea id="ssh-cert" data-autofocus rows={4} value={text} maxLength={262144} onChange={(e) => setText(e.target.value)} />
          <Hint>{t("modernKeys.certHint", { key: item.name })}</Hint>
        </FormRow>
        <Button onClick={() => void chooseCertificate()}>{t("keys.import.choose")}</Button>
        {terminal && (
          <FormRow label={t("modernKeys.command")} htmlFor="cert-command" top>
            <TextField mono id="cert-command" value={command} maxLength={4096} onChange={(e) => setCommand(e.target.value)} />
            <Button
              disabled={!shell || !command.trim() || /[\u0000-\u001f\u007f]/.test(command)}
              onClick={() => {
                close();
                useStore.getState().openTerminal(null, command.trim(), shell);
              }}
            >
              {t("modernKeys.issuer")}
            </Button>
          </FormRow>
        )}
        <Refusal>{error}</Refusal>
      </SheetForm>
      <SheetFooter>
        {item.certificate && (
          <Button disabled={busy} onClick={() => void save(null)}>
            {t("modernKeys.detach")}
          </Button>
        )}
        <Button keys="esc" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button keys="↵" kind="primary" type="submit" disabled={!text.trim() || busy}>
          {t("common.save")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
