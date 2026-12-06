import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Refusal, TextField } from "../components/ui";
import { type AccountStatus, type Capability, type Challenge, type Provider, accountApi } from "../lib/account";
import { asCoreError } from "../lib/api";
import { ACCOUNT } from "../lib/features";
import { teamApi } from "../lib/team";
import { errorText } from "../lib/errors";

const providers: readonly Provider[] = ["apple", "google", "github"];
const features: readonly Capability[] = ["sync", "ai_proxy", "team"];

type CodeRequest = { info: Challenge; expiresAt: number; resendAt: number };

export function AccountPane() {
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [workspace, setWorkspace] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [request, setRequest] = useState<CodeRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [clock, setClock] = useState(Date.now);
  const operation = useRef(0);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailure(null);
    const attempt = ++operation.current;
    try {
      await work();
    } catch (error) {
      if (operation.current === attempt) setFailure(errorText(error));
    } finally {
      if (operation.current === attempt) setBusy(false);
    }
  };

  useEffect(() => {
    let watching = true;
    const generation = operation.current;
    const refresh = () => {
      void accountApi.status().then(
        (result) => { if (watching && generation === operation.current) setStatus(result); },
        (error) => { if (watching && generation === operation.current) setFailure(errorText(error)); },
      );
    };
    refresh();
    return () => { watching = false; operation.current++; };
  }, []);

  useEffect(() => {
    if (!request) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [request]);

  useEffect(() => {
    if (!pending) return;
    let active = true;
    let timer: number | undefined;
    const expires = Date.now() + 600_000;
    const poll = async () => {
      if (Date.now() >= expires) {
        setFailure(t("errors.accountAttemptExpired"));
        setPending(false);
        void accountApi.cancel().catch(() => undefined);
        return;
      }
      try {
        const response = await accountApi.exchange();
        if (!active) return;
        if (response) {
          setStatus(response);
          setRequest(null);
          setPending(false);
          setFailure(null);
        } else {
          timer = window.setTimeout(() => void poll(), 3000);
        }
      } catch (error) {
        if (!active) return;
        setFailure(errorText(error));
        if (asCoreError(error)?.code === "accountOffline") {
          timer = window.setTimeout(() => void poll(), 5000);
        } else {
          setPending(false);
        }
      }
    };
    timer = window.setTimeout(() => void poll(), 1500);
    return () => {
      active = false;
      window.clearTimeout(timer);
      // A completed exchange also clears the native attempt.
      void accountApi.cancel().catch(() => undefined);
    };
  }, [pending, t]);

  const emailSubmit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const info = await accountApi.email(email.trim(), i18n.language, request?.info.challenge_id ?? null);
      const sent = Date.now();
      setClock(sent);
      setCode("");
      setRequest({ info, expiresAt: sent + 1000 * info.expires_in, resendAt: sent + 1000 * info.resend_after });
    });
  };

  const verifySubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!request || !/^[0-9]{8}$/.test(code) || clock >= request.expiresAt) return;
    void run(async () => {
      setStatus(await accountApi.verify(request.info.challenge_id, code));
      setRequest(null);
      setCode("");
    });
  };

  const browser = (provider: Provider) => {
    void run(async () => {
      await accountApi.oauth(provider, status?.signed_in === true);
      setPending(true);
    });
  };
  const resendSeconds = request ? Math.max(0, Math.ceil((request.resendAt - clock) / 1000)) : 0;
  const disabled = busy || pending;
  const signedIn = status?.signed_in === true;

  return (
    <section aria-label={t("settings.panes.account")} className="selectable flex min-w-0 flex-col gap-3">
      {failure && <Refusal className="!basis-auto">{failure}</Refusal>}
      {!status && failure && <Button disabled={busy} onClick={() => void run(async () => setStatus(await accountApi.status()))}>{t("common.tryAgain")}</Button>}
      {!status && !failure && <p role="status" className="text-sm text-ink2">{t("account.loading")}</p>}
      {status?.connection !== undefined && status.connection !== "online" && (
        <p role="status" className="text-sm text-ink2">{t(`account.connection.${status.connection}`)}</p>
      )}
      {status?.refresh_due && status.grants.length > 0 && <p className="text-sm text-ink2">{t("account.cached")}</p>}
      {signedIn ? (
        <div className="flex flex-col gap-2">
          {status.profile && (
            <>
              <p className="break-all text-sm" title={status.profile.email}>{status.profile.email}</p>
              <p className="text-sm text-ink2">{t(`account.billing.${status.profile.billing_status}`)}</p>
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button disabled={disabled} onClick={() => void run(async () => setStatus(await accountApi.status()))}>{t("account.refresh")}</Button>
            {status.profile && ["active", "suspended"].includes(status.profile.billing_status) && (
              <Button disabled={disabled} onClick={() => void run(accountApi.portal)}>{t("account.portal")}</Button>
            )}
            <Button disabled={disabled} onClick={() => void run(async () => {
              await accountApi.logout();
              setStatus(await accountApi.status());
            })}>{t("account.signOut")}</Button>
          </div>
        </div>
      ) : (
        <>
          {!request ? (
            <form onSubmit={emailSubmit} className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-0 flex-col gap-1 text-sm">
                {t("account.email")}
                <TextField type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} required disabled={disabled} />
              </label>
              <Button type="submit" disabled={disabled || email.trim() === ""}>{t("account.sendCode")}</Button>
            </form>
          ) : (
            <>
              <p className="break-all text-sm text-ink2">{t("account.sent", { email })}</p>
              <form onSubmit={verifySubmit} className="flex flex-wrap items-end gap-2">
                <label className="flex min-w-0 flex-col gap-1 text-sm">
                  {t("account.code")}
                  <TextField inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" value={code}
                    onChange={(event) => setCode(event.target.value)} maxLength={8} required disabled={disabled} />
                </label>
                <Button type="submit" disabled={disabled || !/^[0-9]{8}$/.test(code) || clock >= request.expiresAt}>{t("account.verify")}</Button>
              </form>
              {clock >= request.expiresAt && <p role="status" className="text-sm text-ink2">{t("errors.accountExpiredCode")}</p>}
              <form onSubmit={emailSubmit} className="flex flex-wrap gap-2">
                <Button type="submit" disabled={disabled || resendSeconds > 0}>
                  {resendSeconds ? t("account.resendIn", { count: resendSeconds }) : t("account.resend")}
                </Button>
                <Button disabled={disabled} onClick={() => { setRequest(null); setCode(""); setFailure(null); }}>{t("common.cancel")}</Button>
              </form>
            </>
          )}
        </>
      )}
      {pending ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-ink2">{t("account.waitingBrowser")}</p>
          <Button onClick={() => { setPending(false); setFailure(null); }}>{t("common.cancel")}</Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {providers.map((provider) => (
            <Button key={provider} disabled={busy} onClick={() => browser(provider)}>
              {t(signedIn ? "account.linkProvider" : "account.signInProvider", { provider: t(`account.providers.${provider}`) })}
            </Button>
          ))}
        </div>
      )}
      {ACCOUNT && !signedIn && !request && !pending && <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        void run(async () => { await teamApi.oauth(workspace.trim(), false); setPending(true); });
      }}>
        <label className="flex min-w-0 flex-col gap-1">{t("team.workspaceId")}
          <TextField value={workspace} onChange={(event) => setWorkspace(event.target.value)} maxLength={40} disabled={disabled} />
        </label>
        <Button type="submit" disabled={disabled || !/^[0-9a-f-]{36}$/i.test(workspace.trim())}>{t("team.signInSso")}</Button>
      </form>}
      <div className="border-t border-hair pt-3">
        <h2 className="text-sm font-semibold">{t("account.paidFeatures")}</h2>
        <ul className="mt-1 flex flex-col gap-2">
          {features.map((feature) => (
            <li key={feature} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{t(`account.features.${feature}`)}</span>
              {status?.grants.includes(feature) ? (
                <span className="text-ink2">{t("account.included")}</span>
              ) : (
                <span className="text-ink3" aria-disabled="true">{t(feature === "team" ? "account.requiresTeam" : "account.requiresPro")}</span>
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
