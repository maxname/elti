// Environments on a phone (PhoneEnvAndroid.dc.html, PhoneEnvIOS.dc.html):
// on Android the phone's own shell, with what it can and cannot do; on both,
// the containers on the saved hosts, a group for each host's engine, or a
// row to look for them; and the profiles of one's own last. iOS lets no app
// start a shell, and says so at the top. A tap opens a session; the info button opens
// its details on a page of their own.

import { Box, RotateCw, Search, Smartphone, SquareTerminal } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Confirm, HostMark } from "../../components/ui";
import { type EnvironmentProfile, type Id, api } from "../../lib/api";
import { hostColor } from "../../lib/colors";
import {
  type ProfileGroup,
  containerRunning,
  containerShell,
  engineGroups,
  engineOf,
  engineProduct,
  groupProfiles,
  newTabKeys,
  openCounts,
} from "../../lib/environments";
import { errorText } from "../../lib/errors";
import { allPanes, notifyError, useStore } from "../../lib/store";
import { ContainerDetails, ProfileDetails, ProfileSheet, change, engineProblem } from "../EnvironmentsView";
import { PhoneBody, PhoneEmpty, PhoneGroup, PhoneHead, PhoneNav, PhoneNavTitle, PhoneNote, PhoneRow, PhoneSearch, PhoneState, matches } from "./parts";

export function PhoneEnvironments() {
  const list = useStore((s) => s.environments);
  const tabs = useStore((s) => s.tabs);
  const info = useStore((s) => s.info);
  const refresh = useStore((s) => s.refreshEnvironments);
  const openEnvironment = useStore((s) => s.openEnvironment);
  const { t } = useTranslation();
  const os = info?.capabilities.os;
  const home = info?.home;
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<Id | null>(null);
  const [editing, setEditing] = useState<EnvironmentProfile | "new" | null>(null);
  const [deleting, setDeleting] = useState<EnvironmentProfile | null>(null);

  // Listed each time the section comes up.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const savedHosts = useStore((s) => s.vault.hosts);
  const profiles = useMemo(() => (list?.profiles ?? []).filter((p) => !p.hidden), [list]);
  const needle = query.trim().toLowerCase();
  const found = profiles.filter((p) => matches(needle, p.name, p.program, p.args, p.container?.current?.image));
  const shells = groupProfiles(
    found.filter((p) => p.group !== "container"),
    os,
  );
  // A host is listed while nothing is searched for: its group says how it stands.
  const boxes = engineGroups(
    found.filter((p) => p.group === "container"),
    list?.engines ?? [],
    needle ? [] : (list?.hosts ?? []),
  ).filter((g) => !needle || g.profiles.length > 0);
  // The phone's own shell first, the hosts' containers, then one's own (PhoneEnvIOS.dc.html).
  const groups = [...shells.filter((g) => g.group !== "custom"), ...boxes, ...shells.filter((g) => g.group === "custom")];
  const nothing = list !== null && profiles.length === 0 && (list.hosts ?? []).length === 0 && (list.engines ?? []).length === 0;
  const colorOf = (host: Id) => {
    const saved = savedHosts.find((h) => h.id === host);
    return saved ? hostColor(saved) : undefined;
  };
  const counts = useMemo(() => openCounts(allPanes(tabs), list), [tabs, list]);
  const defaultId: Id | null = list?.defaultProfile ?? null;
  const keys = newTabKeys(false);
  const profile = list?.profiles.find((p) => p.id === shown) ?? null;

  const sheets = (
    <>
      {editing && (
        <ProfileSheet
          profile={editing === "new" ? null : editing}
          isDefault={editing !== "new" && editing.id === defaultId}
          keys={keys}
          os={os}
          home={home}
          onSaved={() => void refresh()}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && (
        <Confirm
          title={t("environments.delete.title", { name: deleting.name })}
          confirm={deleting.foundKey ? t("environments.details.forget") : t("environments.delete.confirm")}
          onConfirm={async () => {
            await change(() => api.profileDelete(deleting.id));
            setShown(null);
          }}
          onClose={() => setDeleting(null)}
        >
          {t("environments.delete.text")}
        </Confirm>
      )}
    </>
  );

  if (profile) {
    return (
      <>
        <PhoneNav back={t("phone.environments")} onBack={() => setShown(null)} title={<PhoneNavTitle>{profile.name}</PhoneNavTitle>} />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-6">
          {profile.group === "container" ? (
            <ContainerDetails
              profile={profile}
              engine={engineOf(profile, list)}
              open={counts.get(profile.id) ?? 0}
              onOpen={() => openEnvironment(profile.id)}
              onSplit={() => openEnvironment(profile.id)}
              onEdit={() => setEditing(profile)}
              onHide={() => void change(() => api.profileHide(profile.id, profile.foundKey, !profile.hidden))}
              onForget={() => setDeleting(profile)}
            />
          ) : (
          <ProfileDetails
            profile={profile}
            list={{ defaultId, checkedAt: list?.checkedAt ?? 0, count: profiles.filter((p) => p.foundKey).length }}
            home={home}
            keys={keys}
            open={counts.get(profile.id) ?? 0}
            welcome={false}
            onOpen={() => openEnvironment(profile.id)}
            onSplit={() => openEnvironment(profile.id)}
            onEdit={() => setEditing(profile)}
            onUseForNewTabs={() => void change(() => api.profileSetDefault(profile.id))}
            onHide={(hidden) => void change(() => api.profileHide(profile.id, profile.foundKey, hidden))}
            onForget={() => setDeleting(profile)}
          />
          )}
          {/* One's own profile goes with Delete; a found one is hidden from its details. */}
          {!profile.foundKey && (
            <div className="px-4 pt-6">
              <Button kind="danger" size="lg" className="w-full" onClick={() => setDeleting(profile)}>
                {t("phone.environmentList.delete")}
              </Button>
            </div>
          )}
        </div>
        {sheets}
      </>
    );
  }

  return (
    <>
      <PhoneHead title={t("environments.title")} action={{ label: t("environments.newProfile"), onClick: () => setEditing("new") }}>
        {profiles.length > 0 && <PhoneSearch value={query} label={t("phone.environmentList.search")} onChange={setQuery} />}
      </PhoneHead>
      <PhoneBody label={t("environments.title")}>
        {os === "ios" && !needle && <PhoneNote>{t("containers.hosts.iosNote")}</PhoneNote>}
        {nothing ? (
          os === "ios" ? (
            <PhoneEmpty title={t("phone.environmentList.iosEmpty")}>{t("phone.environmentList.iosEmptyText")}</PhoneEmpty>
          ) : (
            <PhoneEmpty
              title={t("environments.empty.title")}
              action={
                <Button kind="primary" size="lg" onClick={() => setEditing("new")}>
                  {t("environments.newProfile")}
                </Button>
              }
            />
          )
        ) : list !== null && groups.length === 0 && needle ? (
          <PhoneEmpty title={t("environments.noMatch", { query: query.trim() })} />
        ) : (
          groups.map((group) => {
            const color = group.host ? colorOf(group.host.host) : undefined;
            return (
              <div key={group.key} role="group" aria-label={group.label}>
                <PhoneGroup
                  mark={
                    color ? (
                      <HostMark color={color} size={8} />
                    ) : group.group === "local" ? (
                      <Smartphone size={13} className="flex-none" />
                    ) : (
                      <SquareTerminal size={13} className="flex-none" />
                    )
                  }
                  name={group.label}
                  count={group.host && !group.engine && group.profiles.length === 0 ? undefined : group.profiles.length}
                  detail={group.engine?.host ? engineProduct(group.engine) : undefined}
                />
                {group.profiles.map((p) => {
                  const open = counts.get(p.id) ?? 0;
                  if (p.group === "container") {
                    const running = containerRunning(p);
                    return (
                      <PhoneRow
                        key={p.id}
                        lead={<Box size={18} className={running ? "text-ink2" : "text-ink3"} />}
                        title={p.name}
                        detail={[containerShell(p).shell, p.container?.current?.image].filter(Boolean).join(" · ")}
                        trail={
                          open > 0 ? (
                            <PhoneState tone="good">{t("environments.tabsOpen", { count: open })}</PhoneState>
                          ) : (
                            <PhoneState tone={running ? "good" : "off"} hollow={!running}>
                              {running ? t("containers.status.runningNow") : t("containers.details.stopped")}
                            </PhoneState>
                          )
                        }
                        dimmed={p.missing || !running}
                        label={t("phone.environmentList.open", { name: p.name })}
                        onClick={p.missing ? undefined : () => openEnvironment(p.id)}
                        more={{ label: t("common.detailsOf", { name: p.name }), onClick: () => setShown(p.id) }}
                      />
                    );
                  }
                  return (
                    <PhoneRow
                      key={p.id}
                      lead={<SquareTerminal size={18} className="text-ink2" />}
                      title={p.name}
                      detail={[p.program, p.version].filter(Boolean).join(" · ")}
                      trail={
                        open > 0 ? (
                          <PhoneState tone="good">{t("environments.tabsOpen", { count: open })}</PhoneState>
                        ) : p.id === defaultId ? (
                          <span className="text-ink3">{t("environments.defaultDistro")}</span>
                        ) : undefined
                      }
                      dimmed={p.missing}
                      label={t("phone.environmentList.open", { name: p.name })}
                      onClick={p.missing ? undefined : () => openEnvironment(p.id)}
                      more={{ label: t("common.detailsOf", { name: p.name }), onClick: () => setShown(p.id) }}
                    />
                  );
                })}
                {group.host && <HostState group={group} />}
                {/* What the phone's own shell can do, under it (PhoneEnvAndroid.dc.html). */}
                {group.group === "local" && os === "android" && <PhoneNote>{t("phone.environmentList.androidNote")}</PhoneNote>}
              </div>
            );
          })
        )}
      </PhoneBody>
      {sheets}
    </>
  );
}

/**
 * How a host's group stands, under its containers: an engine that did not
 * answer, one with no containers, or a host with none to show yet (not
 * looked at, being looked at, nothing installed, out of reach), with the row
 * that looks again.
 */
function HostState({ group }: { group: ProfileGroup }) {
  const { t } = useTranslation();
  const host = group.host!;
  const look = () => void api.containerLookHost(host.host).catch((error) => notifyError(error));
  const again = (label: string) => <PhoneRow lead={<RotateCw size={17} className="text-ink2" />} title={label} chevron={false} onClick={look} />;
  const say = (tone: "warn" | "bad" | undefined, title: string, text?: ReactNode) => (
    <PhoneNote tone={tone}>
      <span className="block">{title}</span>
      {text && <span className="block text-ink3">{text}</span>}
    </PhoneNote>
  );

  if (group.engine) {
    const problem = engineProblem(group.engine);
    if (problem) {
      return (
        <>
          {say(
            problem.tone,
            problem.title,
            <>
              {problem.text}
              {problem.command && <span className="selectable block font-mono text-ink">{problem.command}</span>}
            </>,
          )}
          {again(t("common.tryAgain"))}
        </>
      );
    }
    return group.profiles.length === 0 ? say(undefined, t("containers.hosts.noContainers", { name: engineProduct(group.engine), host: group.label })) : null;
  }

  switch (host.state) {
    case "looked":
      return null;
    case "looking":
      return (
        <PhoneRow lead={<RotateCw size={17} className="animate-spin text-ink3" />} title={t("containers.hosts.looking", { host: host.label })} chevron={false} />
      );
    case "noEngine":
      return (
        <>
          {say(undefined, t("containers.hosts.noEngine", { host: host.label }), t("containers.hosts.noEngineText"))}
          {again(t("containers.hosts.lookAgain"))}
        </>
      );
    case "failed":
      return (
        <>
          {say("warn", t("containers.hosts.failed", { host: host.label }), errorText(host.problem.reason))}
          {again(t("common.tryAgain"))}
        </>
      );
    default:
      return (
        <PhoneRow
          lead={<Search size={17} className="text-ink2" />}
          title={t("phone.environmentList.lookFor")}
          detail={t("phone.environmentList.lookForDetail", { host: host.label })}
          chevron={false}
          onClick={look}
        />
      );
  }
}
