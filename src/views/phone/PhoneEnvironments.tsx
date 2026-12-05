// Environments on a phone (PhoneEnvAndroid.dc.html): the phone's own shell,
// with what it can and cannot do, and the profiles of one's own. A tap opens
// a session with it; the chevron its details on a page of their own. iOS has
// no shell to start, so it has no such section (src/lib/layout.ts).

import { Smartphone, SquareTerminal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Confirm } from "../../components/ui";
import { type EnvironmentProfile, type Id, api } from "../../lib/api";
import { groupProfiles, newTabKeys, openCounts } from "../../lib/environments";
import { allPanes, useStore } from "../../lib/store";
import { ProfileDetails, ProfileSheet, change } from "../EnvironmentsView";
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

  const profiles = useMemo(() => (list?.profiles ?? []).filter((p) => !p.hidden), [list]);
  const needle = query.trim().toLowerCase();
  const groups = groupProfiles(
    profiles.filter((p) => matches(needle, p.name, p.program, p.args)),
    os,
  );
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
        {list !== null && profiles.length === 0 ? (
          <PhoneEmpty
            title={t("environments.empty.title")}
            action={
              <Button kind="primary" size="lg" onClick={() => setEditing("new")}>
                {t("environments.newProfile")}
              </Button>
            }
          />
        ) : list !== null && groups.length === 0 ? (
          <PhoneEmpty title={t("environments.noMatch", { query: query.trim() })} />
        ) : (
          groups.map((group) => (
            <div key={group.key} role="group" aria-label={group.label}>
              <PhoneGroup
                mark={group.group === "local" ? <Smartphone size={13} className="flex-none" /> : <SquareTerminal size={13} className="flex-none" />}
                name={group.label}
                count={group.profiles.length}
              />
              {group.profiles.map((p) => {
                const open = counts.get(p.id) ?? 0;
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
              {/* What the phone's own shell can do, under it (PhoneEnvAndroid.dc.html). */}
              {group.group === "local" && os === "android" && <PhoneNote>{t("phone.environmentList.androidNote")}</PhoneNote>}
            </div>
          ))
        )}
      </PhoneBody>
      {sheets}
    </>
  );
}
