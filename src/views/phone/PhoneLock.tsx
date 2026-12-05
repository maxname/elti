// The vault locked, on a phone: why, and the way back in with Face ID on an
// iPhone, a fingerprint on Android, or the phone's passcode where neither is
// set up (the system asks; src-tauri/src/mobile). A vault with a password of
// its own asks for that instead.

import { Fingerprint, Lock, ScanFace } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Refusal, TextField } from "../../components/ui";
import type { VaultLock } from "../../lib/api";
import { biometryOf, lockReason, unlock, useLock } from "../../lib/lock";
import { useStore } from "../../lib/store";

const WAYS = {
  faceId: { key: "phone.lock.unlockFaceId", Icon: ScanFace },
  face: { key: "phone.lock.unlockFace", Icon: ScanFace },
  touchId: { key: "lock.screen.unlockTouchId", Icon: Fingerprint },
  fingerprint: { key: "phone.lock.unlockFingerprint", Icon: Fingerprint },
} as const;

/**
 * The words and icon of the unlock button: Face ID, Touch ID, a fingerprint
 * or face unlock as the phone has it; the passcode where none is set up or
 * the setting (`enabled`, Settings › Vault) is off; the vault's password.
 */
export function unlockWay(os: string | undefined, lock: Pick<VaultLock, "unlockWith" | "touchId" | "biometry">, enabled: boolean) {
  if (lock.unlockWith === "password") return { key: "lock.screen.unlock", Icon: Lock } as const;
  if (!lock.touchId || !enabled) return { key: "phone.lock.unlockPasscode", Icon: Lock } as const;
  return WAYS[biometryOf(lock, os ?? "")];
}

export function PhoneLock() {
  const lock = useLock((s) => s.lock);
  const settings = useStore((s) => s.settings.vault);
  const os = useStore((s) => s.info?.capabilities.os);
  const [password, setPassword] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const { t } = useTranslation();

  // A refusal makes the form flinch, as a sheet does.
  useEffect(() => {
    const node = form.current;
    if (!refusal || !node) return;
    node.classList.remove("sheet-refused");
    void node.offsetWidth;
    node.classList.add("sheet-refused");
  }, [refusal]);

  if (!lock) return null;
  const withPassword = lock.unlockWith === "password";
  const way = unlockWay(os, lock, settings.touchId);

  const submit = async () => {
    if (busy || (withPassword && !password)) return;
    setBusy(true);
    setRefusal(null);
    const refused = await unlock(withPassword ? password : null);
    setBusy(false);
    setRefusal(refused);
    if (refused) setPassword("");
  };

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center px-8 pt-(--safe-top) pb-[calc(48px+var(--safe-bottom))] text-center" data-lock>
      <way.Icon aria-hidden size={44} className="text-ink2" style={{ strokeWidth: 1.4 }} />
      <h1 className="mt-4 text-[22px] leading-7 font-semibold">{t("lock.screen.title")}</h1>
      <p className="mt-2 max-w-[340px] text-[15px] leading-5 text-ink2">
        {lockReason(lock, settings.idleMinutes, os ?? "")} {settings.keepSessions ? t("lock.screen.keep") : t("lock.screen.closed")}
      </p>
      <form
        ref={form}
        className="mt-6 flex w-full max-w-[320px] flex-col items-stretch gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {withPassword && (
          <TextField
            type="password"
            autoFocus
            aria-label={t("lock.screen.password")}
            placeholder={t("lock.screen.password")}
            aria-invalid={refusal ? true : undefined}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        )}
        <Button kind="primary" size="lg" type="submit" className="!h-11 !text-[17px]" disabled={busy || (withPassword && !password)}>
          {t(way.key)}
        </Button>
        <Refusal className="text-center">{refusal}</Refusal>
      </form>
    </div>
  );
}
