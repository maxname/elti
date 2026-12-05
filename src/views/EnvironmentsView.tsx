// Environments: the shells Elti found on this computer and the profiles of the
// user's own, in a table by where they come from, with the selected one in
// the inspector. A row opens in a tab (Return, a double click) or in a split.

import { open as chooseFile } from "@tauri-apps/plugin-dialog";
import { Columns2, PanelRight, Plus, RotateCw, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Panes, PaletteButton, StatusRow, Title, TitleTools, sessionsItem, useActivity } from "../components/chrome";
import {
  AddRemove,
  Cell,
  type Column,
  EmptyState,
  Fact,
  GroupRow,
  Inspector,
  InspectorEmpty,
  InspectorHead,
  InspectorSection,
  List,
  ListNote,
  PaneFooter,
  Row,
  StatusBar,
  StatusItem,
  TableHeader,
  useInspector,
} from "../components/panes";
import { ProfileMark } from "../components/ProfileMenu";
import {
  Button,
  Checkbox,
  Confirm,
  FormRow,
  Hint,
  Lamp,
  Para,
  Refusal,
  Sheet,
  SheetFooter,
  SheetForm,
  SheetRule,
  SheetTitle,
  TextField,
  ToolButton,
  cx,
} from "../components/ui";
import { type EnvVar, type EnvironmentProfile, type Id, type ProfileInput, api } from "../lib/api";
import { commandLine, groupLabel, groupProfiles, homeShort, newTabKeys, openCounts } from "../lib/environments";
import { errorText } from "../lib/errors";
import { formatWhen, whenStep } from "../lib/format";
import { locale, t } from "../lib/i18n";
import { onThisMachine, useOs } from "../lib/platform";
import { allPanes, notifyError, useStore } from "../lib/store";

const COLUMNS = {
  name: { label: "environments.columns.name", flex: "1.1 1 170px" },
  command: { label: "environments.columns.command", flex: "1.6 1 220px" },
  cwd: { label: "environments.columns.cwd", flex: "1 1 130px" },
  status: { label: "environments.columns.status", width: 150 },
  last: { label: "environments.columns.last", width: 124, align: "right" },
} satisfies Record<string, Column>;

/** Saves a change about a profile and lists them again; a refusal goes to `onError` or the status bar. */
async function change<T>(run: () => Promise<T>, onError?: (message: string) => void): Promise<T | undefined> {
  try {
    const result = await run();
    await useStore.getState().refreshEnvironments();
    return result;
  } catch (error) {
    if (onError) onError(errorText(error));
    else notifyError(error, { tryAgain: () => void change(run) });
    return undefined;
  }
}

/** The input that saves `profile` as it is, with `patch` applied. */
function inputOf(profile: EnvironmentProfile, patch: Partial<ProfileInput> = {}): ProfileInput {
  return {
    id: profile.id,
    name: profile.foundKey ? (profile.foundName ? profile.name : "") : profile.name,
    source: profile.foundKey
      ? { kind: "found", key: profile.foundKey }
      : { kind: "command", program: profile.program, args: profile.args, cwd: profile.cwd, env: profile.env },
    hidden: profile.hidden,
    inMenu: profile.inMenu,
    makeDefault: false,
    ...patch,
  };
}

export function EnvironmentsView() {
  const list = useStore((s) => s.environments);
  const looking = useStore((s) => s.lookingForEnvironments);
  const filter = useStore((s) => s.environmentFilter);
  const tabs = useStore((s) => s.tabs);
  const info = useStore((s) => s.info);
  const refresh = useStore((s) => s.refreshEnvironments);
  const openEnvironment = useStore((s) => s.openEnvironment);
  const inspector = useInspector();
  const activity = useActivity();
  const { t } = useTranslation();
  const os = info?.capabilities.os;
  const mac = os === "macos";
  const home = info?.home;

  const [selected, setSelected] = useState<Id | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [showHidden, setShowHidden] = useState(false);
  const [editing, setEditing] = useState<EnvironmentProfile | "new" | null>(null);
  const [deleting, setDeleting] = useState<EnvironmentProfile | null>(null);

  // Listed each time the screen comes up; looked for anew only by Refresh.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const profiles = useMemo(() => list?.profiles ?? [], [list]);
  const counts = useMemo(() => openCounts(allPanes(tabs), list), [tabs, list]);
  const hiddenCount = profiles.filter((p) => p.hidden).length;
  const shownProfiles = profiles.filter((p) => (showHidden || !p.hidden) && (filter === "all" || p.group === filter));
  const groups = groupProfiles(shownProfiles, os);
  const visible = groups.flatMap((g) => (collapsed.has(g.key) ? [] : g.profiles));
  const ids = visible.map((p) => p.id);
  const profile = profiles.find((p) => p.id === selected) ?? null;
  const defaultId = list?.defaultProfile ?? null;

  // The default one is selected at first, as in the mockups.
  useEffect(() => {
    if (selected === null && defaultId && ids.includes(defaultId)) setSelected(defaultId);
    else if (selected && !ids.includes(selected)) setSelected(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join(" "), defaultId]);

  const toggle = (key: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  /** − under the list: a found one is hidden, one's own is deleted (after asking). */
  const remove = (target: EnvironmentProfile) => {
    if (target.foundKey && !target.missing) void change(() => api.profileHide(target.id, target.foundKey, !target.hidden));
    else setDeleting(target);
  };
  const useForNewTabs = (target: EnvironmentProfile) => void change(() => api.profileSetDefault(target.id));

  const keys = newTabKeys(mac);
  const empty = list !== null && profiles.length === 0;
  const notes: Record<string, string | undefined> = {};
  for (const group of groups) {
    const sources = [...new Set(group.profiles.flatMap((p) => (p.foundBy ? [p.foundBy] : [])))];
    if (sources.length > 0) notes[group.key] = t("environments.foundFrom", { sources: new Intl.ListFormat(locale(), { type: "conjunction" }).format(sources) });
  }
  const welcome = profiles.length > 0 && profiles.every((p) => p.foundKey && p.lastOpenedAt === null && !p.foundName);
  let index = 0;

  return (
    <>
      <Title detail={filter === "all" ? undefined : groupLabel(filter, os)} mono={false}>
        {t("environments.title")}
      </Title>
      <TitleTools>
        <Button icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setEditing("new")}>
          {t("environments.newProfile")}
        </Button>
        <ToolButton label={t("environments.refresh")} disabled={looking} onClick={() => void refresh(true)}>
          <RotateCw size={15} className={cx(looking && "animate-spin")} />
        </ToolButton>
        <ToolButton
          label={inspector.open && !empty ? t("common.hideDetails") : t("common.showDetails")}
          pressed={inspector.open && !empty}
          disabled={empty}
          onClick={inspector.toggle}
        >
          <PanelRight size={16} />
        </ToolButton>
        <PaletteButton />
      </TitleTools>

      <Panes>
        <main className="flex min-w-0 flex-1 flex-col">
          <List
            label={t("environments.title")}
            ids={ids}
            selected={selected}
            onSelect={setSelected}
            onActivate={(id) => openEnvironment(id)}
            onDelete={(id) => {
              const target = profiles.find((p) => p.id === id);
              if (target) remove(target);
            }}
            header={<TableHeader columns={Object.values(COLUMNS)} />}
            focusOnMount
            empty={
              empty ? (
                <EmptyState
                  title={t("environments.empty.title")}
                  actions={
                    <Button kind="primary" size="lg" icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setEditing("new")}>
                      {t("environments.newProfile")}
                    </Button>
                  }
                >
                  {onThisMachine(os ?? "", { mac: t("environments.empty.textMac"), windows: t("environments.empty.textWindows"), other: t("environments.empty.text") })}
                </EmptyState>
              ) : list !== null && ids.length === 0 && groups.length === 0 ? (
                <ListNote>{t("environments.noneHere")}</ListNote>
              ) : undefined
            }
          >
            {groups.map((group) => {
              const open = !collapsed.has(group.key);
              return (
                <div key={group.key} className="contents">
                  <GroupRow
                    name={group.label}
                    count={group.profiles.length}
                    open={open}
                    onToggle={() => toggle(group.key)}
                    mark={<ProfileMark group={group.group} size={12} className="text-ink3" />}
                    note={notes[group.key]}
                  />
                  {open &&
                    group.profiles.map((p) => (
                      <ProfileRow
                        key={p.id}
                        profile={p}
                        home={home}
                        keys={keys}
                        isDefault={p.id === defaultId}
                        open={counts.get(p.id) ?? 0}
                        alt={index++ % 2 === 1}
                        selected={p.id === selected}
                        onSelect={() => setSelected(p.id)}
                        onOpen={() => openEnvironment(p.id)}
                      />
                    ))}
                </div>
              );
            })}
          </List>
          <PaneFooter>
            <AddRemove
              addLabel={t("environments.addLabel")}
              removeLabel={t("environments.removeLabel")}
              onAdd={() => setEditing("new")}
              onRemove={profile ? () => remove(profile) : undefined}
            />
            <span className="flex-1" />
            {hiddenCount > 0 && (
              <>
                <span>{t("environments.hiddenCount", { count: hiddenCount })}</span>
                <Button size="xs" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}>
                  {showHidden ? t("environments.hideHidden") : t("environments.showHidden")}
                </Button>
              </>
            )}
            <span className="pl-2">
              {profile ? t("common.oneOfSelected", { count: ids.length }) : t("environments.count", { count: ids.length })}
            </span>
          </PaneFooter>
        </main>

        {inspector.open && !empty && (
          <Inspector label={profile ? t("common.detailsOf", { name: profile.name }) : t("common.details")}>
            {profile ? (
              <ProfileDetails
                profile={profile}
                list={{ defaultId, checkedAt: list?.checkedAt ?? 0, count: profiles.filter((p) => p.foundKey).length }}
                home={home}
                keys={keys}
                open={counts.get(profile.id) ?? 0}
                welcome={welcome}
                onOpen={() => openEnvironment(profile.id)}
                onSplit={() => openEnvironment(profile.id, "split")}
                onEdit={() => setEditing(profile)}
                onUseForNewTabs={() => useForNewTabs(profile)}
                onHide={(hidden) => void change(() => api.profileHide(profile.id, profile.foundKey, hidden))}
                onForget={() => setDeleting(profile)}
              />
            ) : (
              <InspectorEmpty>{t("environments.noneSelected")}</InspectorEmpty>
            )}
          </Inspector>
        )}
      </Panes>

      <StatusRow>
        <StatusBar
          left={[
            <StatusItem>{profiles.length === 0 ? t("environments.none") : t("environments.count", { count: profiles.length - hiddenCount })}</StatusItem>,
            counts.size > 0 ? (
              <StatusItem>
                <Lamp tone="good" />
                <span>{t("environments.localTabs", { count: [...counts.values()].reduce((a, b) => a + b, 0) })}</span>
              </StatusItem>
            ) : (
              sessionsItem(activity.sessions)
            ),
            list?.loginMissing ? (
              <StatusItem className="text-warn">
                <span className="truncate">{t("environments.loginMissing", { path: list.loginMissing })}</span>
              </StatusItem>
            ) : null,
          ]}
          right={[<StatusItem>{looking || !list ? t("environments.looking") : checkedText(list.checkedAt)}</StatusItem>]}
        />
      </StatusRow>

      {editing && (
        <ProfileSheet
          profile={editing === "new" ? null : editing}
          isDefault={editing !== "new" && editing.id === defaultId}
          keys={keys}
          os={os}
          home={home}
          onSaved={(id) => setSelected(id)}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && (
        <Confirm
          title={t("environments.delete.title", { name: deleting.name })}
          confirm={deleting.foundKey ? t("environments.details.forget") : t("environments.delete.confirm")}
          onConfirm={() => change(() => api.profileDelete(deleting.id))}
          onClose={() => setDeleting(null)}
        >
          {t("environments.delete.text")}
        </Confirm>
      )}
    </>
  );
}

/** "Looked for shells today, 09:12". */
export function checkedText(at: number, now = Date.now()): string {
  const step = whenStep(at, now);
  return t(`environments.checked.${step.step}`, step);
}

function ProfileRow({
  profile,
  home,
  keys,
  isDefault,
  open,
  alt,
  selected,
  onSelect,
  onOpen,
}: {
  profile: EnvironmentProfile;
  home: string | undefined;
  keys: string;
  isDefault: boolean;
  open: number;
  alt: boolean;
  selected: boolean;
  onSelect(): void;
  onOpen(): void;
}) {
  const { t } = useTranslation();
  const faint = profile.hidden || profile.missing;
  return (
    <Row id={profile.id} selected={selected} alt={alt} className={cx(faint && "opacity-55")} onSelect={onSelect} onActivate={onOpen}>
      <Cell column={COLUMNS.name} row>
        <ProfileMark group={profile.group} />
        <span className="truncate font-medium">{profile.name}</span>
        {isDefault && <kbd className="kbd flex-none">{keys}</kbd>}
        {profile.wsl?.default && <span className="flex-none text-[11px] text-ink3">{t("environments.defaultDistro")}</span>}
        {profile.missing && <span className="flex-none text-[11px] text-ink3">{t("environments.notFound")}</span>}
      </Cell>
      <Cell column={COLUMNS.command} className="r2 font-mono text-[12px]">
        <span title={commandLine(profile, undefined, true)}>{commandLine(profile, home)}</span>
      </Cell>
      <Cell column={COLUMNS.cwd} className="r2 font-mono text-[12px]">
        {profile.cwd ? homeShort(profile.cwd, home) : "~"}
      </Cell>
      {open > 0 ? (
        <Cell column={COLUMNS.status} row className="!gap-1.5 text-good">
          <Lamp tone="good" />
          <span>{t("environments.tabsOpen", { count: open })}</span>
        </Cell>
      ) : (
        <Cell column={COLUMNS.status} className="r3">
          –
        </Cell>
      )}
      <Cell column={COLUMNS.last} className="r3">
        {profile.lastOpenedAt ? formatWhen(profile.lastOpenedAt) : t("common.never")}
      </Cell>
    </Row>
  );
}

function ProfileDetails({
  profile,
  list,
  home,
  keys,
  open,
  welcome,
  onOpen,
  onSplit,
  onEdit,
  onUseForNewTabs,
  onHide,
  onForget,
}: {
  profile: EnvironmentProfile;
  list: { defaultId: Id | null; checkedAt: number; count: number };
  home: string | undefined;
  keys: string;
  open: number;
  welcome: boolean;
  onOpen(): void;
  onSplit(): void;
  onEdit(): void;
  onUseForNewTabs(): void;
  onHide(hidden: boolean): void;
  onForget(): void;
}) {
  const { t } = useTranslation();
  const os = useOs();
  const isDefault = profile.id === list.defaultId;
  const defaultName = useStore((s) => s.environments?.profiles.find((p) => p.id === list.defaultId)?.name ?? "");
  const section = profile.group === "wsl" ? t("environments.details.distribution") : profile.foundKey ? t("environments.details.shell") : t("environments.details.command");

  return (
    <>
      <InspectorHead
        mark={<ProfileMark group={profile.group} size={15} />}
        title={profile.name}
        detail={<span className="selectable font-mono">{commandLine(profile, home)}</span>}
      >
        <Button kind="primary" size="lg" className="flex-1" keys="↵" disabled={profile.missing} onClick={onOpen}>
          {t("environments.details.open")}
        </Button>
        <Button size="lg" aria-label={t("environments.details.splitRight")} title={t("environments.details.splitRight")} disabled={profile.missing} onClick={onSplit}>
          <Columns2 size={14} style={{ strokeWidth: 1.9 }} />
        </Button>
        <Button size="lg" onClick={onEdit}>
          {t("common.editEllipsis")}
        </Button>
      </InspectorHead>

      {welcome && (
        <InspectorSection title={t("environments.details.welcomeTitle")}>
          <Para className="px-3.5 !text-[12px] !leading-4">{t(onThisMachine(os ?? "", { mac: "environments.details.welcomeMac", windows: "environments.details.welcomeWindows", other: "environments.details.welcome" } as const), {
              count: list.count,
            })}</Para>
          <Para className="px-3.5 pt-2 !text-[12px] !leading-4">{t("environments.details.welcomeKeys", { keys, name: defaultName })}</Para>
        </InspectorSection>
      )}

      <InspectorSection title={section}>
        {profile.group === "wsl" && profile.wsl ? (
          <>
            <Fact label={t("environments.details.wslVersion")} faint={profile.wsl.version === null}>
              {profile.wsl.version ?? "–"}
            </Fact>
            {profile.wsl.default && <Fact label={t("environments.details.wslDefault")}>{t("environments.details.wslDefaultYes")}</Fact>}
          </>
        ) : (
          <Fact label={t("environments.details.version")} mono faint={!profile.version}>
            {profile.version ?? "–"}
          </Fact>
        )}
        {!profile.foundKey && (
          <Fact label={t("environments.details.program")} mono>
            {profile.program}
          </Fact>
        )}
        <Fact label={t("environments.details.arguments")} mono faint={!profile.args}>
          {profile.args || t("environments.details.none")}
        </Fact>
        <Fact label={t("environments.details.startsIn")} mono={!!profile.cwd}>
          {profile.cwd ? homeShort(profile.cwd, home) : t("environments.details.homeFolder")}
        </Fact>
        <Fact label={t("environments.details.environment")} faint={profile.env.length === 0}>
          {profile.env.length === 0 ? (
            t("environments.details.asElti")
          ) : (
            <span className="font-mono text-[11.5px]">
              {profile.env.map((v) => (
                <span key={v.name} className="block truncate" title={`${v.name}=${v.value}`}>
                  {v.name}={v.value}
                </span>
              ))}
            </span>
          )}
        </Fact>
      </InspectorSection>

      {!welcome && (
        <InspectorSection title={t("environments.details.newTabs")}>
          <Para className="px-3.5 !text-[12px] !leading-4">
            {isDefault
              ? t(profile.firstChoice && profile.foundBy === "$SHELL" ? "environments.details.newTabsLogin" : "environments.details.newTabsThis", { keys, name: profile.name })
              : t("environments.details.newTabsOther", { keys, name: defaultName })}
          </Para>
          {!isDefault && !profile.missing && (
            <div className="px-3.5 pt-2">
              <Button size="sm" onClick={onUseForNewTabs}>
                {t("environments.details.useFor", { keys })}
              </Button>
            </div>
          )}
        </InspectorSection>
      )}

      {profile.foundKey && (
        <InspectorSection title={t("environments.details.found")}>
          {profile.foundName && <Fact label={t("environments.details.foundAs")}>{profile.foundName}</Fact>}
          {profile.foundBy && (
            <Fact label={t("environments.details.source")} mono>
              {profile.foundBy}
            </Fact>
          )}
          <Fact label={t("environments.details.checked")}>{list.checkedAt ? formatWhen(list.checkedAt) : "–"}</Fact>
          {profile.hiddenWhy === "dockerDesktop" && (
            <Para className="px-3.5 pt-1 !text-[12px] !leading-4">{t("environments.details.hiddenDocker", { name: profile.name })}</Para>
          )}
          {profile.missing && <Para className="px-3.5 pt-1 !text-[12px] !leading-4 text-warn">{t("environments.details.missing")}</Para>}
          <div className="flex gap-2 px-3.5 pt-2">
            {!profile.missing && (
              <Button size="sm" onClick={() => onHide(!profile.hidden)}>
                {profile.hidden ? t("environments.details.show") : t("environments.details.hide")}
              </Button>
            )}
            {profile.missing && (
              <Button size="sm" onClick={onForget}>
                {t("environments.details.forget")}
              </Button>
            )}
          </div>
        </InspectorSection>
      )}

      <InspectorSection title={t("environments.details.activity")}>
        <Fact label={t("environments.details.openNow")} faint={open === 0}>
          {open > 0 ? t("environments.tabsOpen", { count: open }) : "–"}
        </Fact>
        <Fact label={t("environments.details.lastOpened")} faint={!profile.lastOpenedAt}>
          {profile.lastOpenedAt ? formatWhen(profile.lastOpenedAt) : t("common.never")}
        </Fact>
      </InspectorSection>
    </>
  );
}

/**
 * The sheet of a profile: a new one of the user's own, one to edit, or what
 * can change about a found one (its name, and where it shows).
 */
export function ProfileSheet({
  profile,
  isDefault,
  keys,
  os,
  home,
  onSaved,
  onClose,
}: {
  profile: EnvironmentProfile | null;
  isDefault: boolean;
  keys: string;
  os: string | undefined;
  home: string | undefined;
  onSaved(id: Id): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const found = profile?.foundKey ?? null;
  const [name, setName] = useState(profile?.name ?? "");
  const [program, setProgram] = useState(profile && !found ? profile.program : "");
  const [args, setArgs] = useState(profile && !found ? profile.args : "");
  const [cwd, setCwd] = useState(profile && !found ? profile.cwd : "");
  const [env, setEnv] = useState<EnvVar[]>(profile && !found ? profile.env : []);
  const [makeDefault, setMakeDefault] = useState(isDefault);
  const [inMenu, setInMenu] = useState(profile?.inMenu ?? true);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const windows = os === "windows";
  const valid = name.trim() !== "" && (found !== null || program.trim() !== "");

  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setRefusal(null);
    const input: ProfileInput = profile
      ? inputOf(profile, {
          name: found && name.trim() === profile.foundName ? "" : name,
          inMenu,
          makeDefault: makeDefault && !isDefault,
          ...(found ? {} : { source: { kind: "command", program, args, cwd, env } }),
        })
      : { name, source: { kind: "command", program, args, cwd, env }, hidden: null, inMenu, makeDefault };
    // A found one keeps the name it was found under when given that name back.
    if (profile && found && name.trim() === (profile.foundName ?? profile.name)) input.name = "";
    const id = await change(() => api.profileSave(input), setRefusal);
    // Unticked on the default: back to the one found first.
    if (id && isDefault && !makeDefault) await change(() => api.profileSetDefault(null), setRefusal);
    setSaving(false);
    if (id) {
      onSaved(id);
      onClose();
    }
  };

  const pick = async (directory: boolean) => {
    const chosen = await chooseFile({
      title: directory ? t("environments.sheet.chooseFolder") : t("environments.sheet.chooseProgram"),
      multiple: false,
      directory,
      defaultPath: home,
    }).catch(() => null);
    if (typeof chosen !== "string") return;
    if (directory) setCwd(homeShort(chosen, home));
    else setProgram(chosen);
  };

  const title = profile ? t("environments.sheet.editTitle", { name: profile.name }) : t("environments.sheet.newTitle");
  return (
    <Sheet label={title} refusal={refusal} onClose={onClose} onSubmit={() => void save()}>
      <SheetTitle mark={<ProfileMark group={profile?.group ?? "custom"} size={16} />}>{title}</SheetTitle>
      <SheetForm>
        <FormRow label={t("environments.sheet.name")} htmlFor="profile-name">
          <TextField id="profile-name" value={name} data-autofocus onChange={(event) => setName(event.target.value)} />
        </FormRow>
        <SheetRule />
        {found && profile ? (
          <FormRow label={t("environments.sheet.command")}>
            <span className="selectable min-w-0 flex-1 truncate font-mono text-[12px] text-ink2">{commandLine(profile, home)}</span>
            <Hint>{t("environments.sheet.foundNote")}</Hint>
          </FormRow>
        ) : (
          <>
            <FormRow label={t("environments.sheet.command")} htmlFor="profile-command">
              <TextField id="profile-command" mono className="!w-auto min-w-0 flex-1" value={program} spellCheck={false} onChange={(event) => setProgram(event.target.value)} />
              <Button onClick={() => void pick(false)}>{t("environments.sheet.choose")}</Button>
              <Hint>{onThisMachine(os ?? "", { mac: t("environments.sheet.commandHintMac"), windows: t("environments.sheet.commandHintWindows"), other: t("environments.sheet.commandHint") })}</Hint>
            </FormRow>
            <FormRow label={t("environments.sheet.arguments")} htmlFor="profile-args">
              <TextField id="profile-args" mono value={args} spellCheck={false} onChange={(event) => setArgs(event.target.value)} />
              <Hint>{t("environments.sheet.argumentsHint")}</Hint>
            </FormRow>
            <FormRow label={t("environments.sheet.startsIn")} htmlFor="profile-cwd">
              <TextField id="profile-cwd" mono className="!w-auto min-w-0 flex-1" placeholder="~" value={cwd} spellCheck={false} onChange={(event) => setCwd(event.target.value)} />
              <Button onClick={() => void pick(true)}>{t("environments.sheet.choose")}</Button>
              <Hint>{t("environments.sheet.startsInHint")}</Hint>
            </FormRow>
            <SheetRule />
            <FormRow label={t("environments.sheet.environment")} top>
              <EnvTable vars={env} onChange={setEnv} />
              <Hint>{windows ? t("environments.sheet.envHintWindows") : t("environments.sheet.envHint")}</Hint>
            </FormRow>
          </>
        )}
        <SheetRule />
        <FormRow label="">
          <Checkbox label={t("environments.sheet.useForNew", { keys })} checked={makeDefault} onChange={setMakeDefault} />
        </FormRow>
        <FormRow label="">
          <Checkbox label={t("environments.sheet.inMenu")} checked={inMenu} onChange={setInMenu} />
        </FormRow>
        {refusal && (
          <FormRow label="">
            <Refusal>{refusal}</Refusal>
          </FormRow>
        )}
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!valid || saving}>
          {t("common.save")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** The variables of a profile: a name and a value a row, with + and − under them. */
function EnvTable({ vars, onChange }: { vars: EnvVar[]; onChange(vars: EnvVar[]): void }) {
  const { t } = useTranslation();
  const set = (at: number, patch: Partial<EnvVar>) => onChange(vars.map((v, i) => (i === at ? { ...v, ...patch } : v)));
  return (
    <div className="flex basis-full flex-col overflow-hidden rounded-[5px] bg-well shadow-[var(--sunk)]">
      {vars.map((v, at) => (
        <div key={at} className="flex h-6 items-center border-b border-edge">
          <input
            aria-label={t("environments.sheet.envName")}
            className="h-full w-[40%] border-r border-edge bg-transparent px-2 font-mono text-[12px] text-ink outline-0"
            spellCheck={false}
            value={v.name}
            onChange={(event) => set(at, { name: event.target.value })}
          />
          <input
            aria-label={t("environments.sheet.envValue")}
            className="h-full min-w-0 flex-1 bg-transparent px-2 font-mono text-[12px] text-ink outline-0"
            spellCheck={false}
            value={v.value}
            onChange={(event) => set(at, { value: event.target.value })}
          />
          <button
            type="button"
            aria-label={t("environments.sheet.removeVar")}
            className="flex size-6 flex-none items-center justify-center text-ink3 hover:text-ink"
            onClick={() => onChange(vars.filter((_, i) => i !== at))}
          >
            <X size={12} />
          </button>
        </div>
      ))}
      <div className="flex h-[22px] items-center gap-1 px-1">
        <button
          type="button"
          aria-label={t("environments.sheet.addVar")}
          title={t("environments.sheet.addVar")}
          className="flex size-5 items-center justify-center text-ink2 hover:text-ink"
          onClick={() => onChange([...vars, { name: "", value: "" }])}
        >
          <Plus size={12} style={{ strokeWidth: 2 }} />
        </button>
      </div>
    </div>
  );
}

