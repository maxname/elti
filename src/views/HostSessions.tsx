// The tmux or screen sessions on a host, in its inspector (Host › Session):
// listed over a terminal's open connection at once, or on request over a new
// one (which may ask for a password); clicking one opens a terminal attached
// to it.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Lamp } from "../components/ui";
import { InspectorSection } from "../components/panes";
import { type Host, type RemoteSession, api } from "../lib/api";
import { errorText } from "../lib/errors";
import { kindLabel, onHost } from "../lib/persistent";
import { useStore } from "../lib/store";

type Listing = { state: "idle" } | { state: "looking" } | { state: "listed"; sessions: RemoteSession[] } | { state: "failed"; error: string };

export function HostSessions({ host, connected }: { host: Host; connected: boolean }) {
  const { t } = useTranslation();
  const openTerminal = useStore((s) => s.openTerminal);
  const kind = host.persistentSession;
  const [listing, setListing] = useState<Listing>({ state: "idle" });
  const [asked, setAsked] = useState(0);

  // Another kind, or a look asked for: what was listed is not this. (Another host is another inspector: keyed by it.)
  useEffect(() => {
    if (!onHost(kind)) return;
    // With a shell open on the host the list costs nothing, and asks nothing: it is looked at at once.
    if (!connected && asked === 0) {
      setListing({ state: "idle" });
      return;
    }
    let live = true;
    setListing({ state: "looking" });
    api.persistentSessions(host.id).then(
      (sessions) => live && setListing({ state: "listed", sessions }),
      (error) => live && setListing({ state: "failed", error: errorText(error) }),
    );
    return () => {
      live = false;
    };
  }, [host.id, kind, connected, asked]);

  if (!onHost(kind)) return null;
  const tool = kindLabel(kind);
  const look = (label: string) => (
    <div className="px-3.5 pt-1.5">
      <Button size="sm" onClick={() => setAsked((n) => n + 1)}>
        {label}
      </Button>
    </div>
  );

  return (
    <InspectorSection title={t("hosts.details.sessions.title", { tool })}>
      {listing.state === "idle" && (
        <>
          <p className="px-3.5 text-[12px] leading-[18px] text-ink3">{t("hosts.details.sessions.hint")}</p>
          {look(t("hosts.details.sessions.show"))}
        </>
      )}
      {listing.state === "looking" && (
        <p role="status" className="px-3.5 text-[12px] leading-[18px] text-ink3">
          {t("hosts.details.sessions.looking")}
        </p>
      )}
      {listing.state === "failed" && (
        <>
          <p role="alert" className="selectable px-3.5 text-[12px] leading-4 break-words text-bad">
            {listing.error}
          </p>
          {look(t("hosts.details.sessions.again"))}
        </>
      )}
      {listing.state === "listed" && (
        <>
          {listing.sessions.length === 0 && <p className="px-3.5 text-[12px] leading-[18px] text-ink3">{t("hosts.details.sessions.none", { tool })}</p>}
          <ul aria-label={t("hosts.details.sessions.title", { tool })}>
            {listing.sessions.map((session) => (
              <li key={session.name}>
                <button
                  type="button"
                  title={t("hosts.details.sessions.openSession", { name: session.name })}
                  aria-label={t("hosts.details.sessions.openSession", { name: session.name })}
                  className="flex w-full items-center gap-2 px-3.5 py-[3px] text-left text-[12px] leading-[18px]"
                  onClick={() => openTerminal(host, undefined, undefined, session.name)}
                >
                  <Lamp tone={session.attached ? "good" : "off"} hollow={!session.attached} />
                  <span data-clip className="min-w-0 truncate font-medium">
                    {session.name}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-ink3">
                    {[
                      session.windows !== null ? t("hosts.details.sessions.windows", { count: session.windows }) : null,
                      t(session.attached ? "hosts.details.sessions.attached" : "hosts.details.sessions.detached"),
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {look(t("hosts.details.sessions.again"))}
        </>
      )}
    </InspectorSection>
  );
}
