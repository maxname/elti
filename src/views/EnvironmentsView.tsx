// Environments: the shells Elti found on this computer and the profiles of the
// user's own, in a table by where they come from, with the selected one in
// the inspector. A row opens in a tab (Return, a double click) or in a split.

import { open as chooseFile } from "@tauri-apps/plugin-dialog";
import { Columns2, Lock, PanelRight, Plus, RotateCw, Search, TriangleAlert, X } from "lucide-react";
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
  useInspector,
} from "../components/panes";
import { EngineNote, EnvironmentSheet } from "../components/EnvironmentSheet";
import { ProfileMark } from "../components/ProfileMenu";
import {
  Button,
  Checkbox,
  Confirm,
  FormRow,
  Hint,
  HostMark,
  Lamp,
  Para,
  Popup,
  Refusal,
  Segmented,
  SheetFooter,
  SheetForm,
  SheetRule,
  TextField,
  ToolButton,
  cx,
} from "../components/ui";
import {
  type ContainerAction,
  type ContainerEngine,
  type ContainerShell,
  type EnvVar,
  type EnvironmentGroup,
  type EnvironmentList,
  type EnvironmentProfile,
  type HostContainers,
  type Id,
  type ProfileInput,
  api,
} from "../lib/api";
import {
  commandLine,
  containerRunning,
  containerShell,
  containerStatus,
  engineGroups,
  isVm,
  mibText,
  vmEntry,
  engineOf,
  engineProduct,
  engineWhere,
  groupLabel,
  groupProfiles,
  homeShort,
  hostOfEngine,
  newTabKeys,
  openCounts,
} from "../lib/environments";
import { hostColor } from "../lib/colors";
import { errorText } from "../lib/errors";
import { formatWhen, whenStep } from "../lib/format";
import { type MenuAction, type MenuEntry, SEPARATOR } from "../lib/contextMenu";
import { locale, t } from "../lib/i18n";
import { useContextMenu } from "../components/ContextMenu";
import { onThisMachine, useOs } from "../lib/platform";
import { type SortKeys, type SortValue, sortRows, useTableSort } from "../lib/sort";
import { allPanes, notifyError, useStore } from "../lib/store";
import { KubernetesView } from "./KubernetesView";
import { lifecycleActions, useAskedAgain, useContainerLifecycle } from "./containerLifecycle";
import { openSerialGuide, serialCommand, useVmEntry } from "./vmEntry";

const COLUMNS = {
  name: { label: "environments.columns.name", flex: "1.1 1 170px" },
  command: { label: "environments.columns.command", flex: "1.6 1 220px" },
  cwd: { label: "environments.columns.cwd", flex: "1 1 130px" },
  status: { label: "environments.columns.status", width: 150 },
  last: { label: "environments.columns.last", width: 124, align: "right" },
} satisfies Record<string, Column>;

/** The columns of containers alone (All Containers, one engine's). */
const BOX_COLUMNS = {
  name: { label: "containers.columns.name", flex: "1.1 1 160px" },
  image: { label: "containers.columns.image", flex: "1.3 1 180px" },
  shell: { label: "containers.columns.shell", width: 124 },
  ports: { label: "containers.columns.ports", flex: "0.8 1 110px" },
  status: { label: "containers.columns.status", width: 170 },
} satisfies Record<string, Column>;

/**
 * The containers' columns as a scope of engines names them: Proxmox LXC has
 * an operating system where Docker has an image, and addresses where Docker
 * has ports; a list of both says both.
 */
function boxColumns(engines: readonly ContainerEngine[]): Record<BoxColumn, Column> {
  const systems = engines.filter((e) => e.kind === "proxmoxLxc" || e.kind === "proxmoxVm").length;
  if (systems === 0) return BOX_COLUMNS;
  const all = systems === engines.length;
  // Virtual machines alone have no shell: what opens is their console.
  const consoles = engines.length > 0 && engines.every((e) => e.console);
  return {
    ...BOX_COLUMNS,
    shell: { ...BOX_COLUMNS.shell, label: consoles ? "vms.columns.console" : engines.some((e) => e.console) ? "vms.columns.shellOrConsole" : BOX_COLUMNS.shell.label },
    image: { ...BOX_COLUMNS.image, label: all ? "containers.columns.system" : "containers.columns.imageOrSystem" },
    ports: { ...BOX_COLUMNS.ports, label: all ? "containers.columns.address" : "containers.columns.portsOrAddress" },
  };
}

/** What the Ports column says of a container: its ports, or where it has none to publish, its addresses. */
function boxPorts(profile: EnvironmentProfile): string[] {
  const current = profile.container?.current;
  return current ? (current.ports.length > 0 ? current.ports : (current.addresses ?? [])) : [];
}

type ProfileColumn = keyof typeof COLUMNS;
type BoxColumn = keyof typeof BOX_COLUMNS;
const PROFILE_SORTABLE: ProfileColumn[] = ["name", "command", "cwd", "status", "last"];
const BOX_SORTABLE: BoxColumn[] = ["name", "image", "shell", "ports", "status"];

/** Running first, then those that may run again soon, then those that stopped, then gone. */
const BOX_STATE_RANK: Record<string, number> = { running: 0, restarting: 1, paused: 2, created: 3, exited: 4, dead: 5, removing: 6 };

/** A container's state as an order: by state, then the latest start or stop first. */
function boxState(profile: EnvironmentProfile): SortValue {
  const current = profile.container?.current;
  if (!current) return [7];
  const at = current.state === "running" ? current.startedAt : current.finishedAt;
  return [BOX_STATE_RANK[current.state] ?? 3, at === null ? null : -at];
}

/** Saves a change about a profile and lists them again; a refusal goes to `onError` or the status bar. */
export async function change<T>(run: () => Promise<T>, onError?: (message: string) => void): Promise<T | undefined> {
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
    source: profile.container
      ? {
          kind: "container",
          engine: profile.engine ?? "",
          target: profile.container.target,
          shell: profile.container.shell,
          user: profile.container.user,
          root: profile.container.root,
          cwd: profile.cwd,
        }
      : profile.foundKey
        ? { kind: "found", key: profile.foundKey }
        : { kind: "command", program: profile.program, args: profile.args, cwd: profile.cwd, env: profile.env },
    hidden: profile.hidden,
    inMenu: profile.inMenu,
    makeDefault: false,
    ...patch,
  };
}

export function EnvironmentsView() {
  const kubernetes = useStore((s) => s.environmentFilter === "kubernetes");
  return kubernetes ? <KubernetesView /> : <ProfileEnvironmentsView />;
}

function ProfileEnvironmentsView() {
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
  const lifecycle = useContainerLifecycle();
  // A virtual machine opens by its console, over SSH through its node, or says why not.
  const entry = useVmEntry(list);
  // An engine without events (Proxmox LXC) is asked again while this is shown.
  useAskedAgain(list);

  const [selected, setSelected] = useState<Id | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [showHidden, setShowHidden] = useState(false);
  const [hideStopped, setHideStopped] = useState(false);
  const [editing, setEditing] = useState<EnvironmentProfile | "new" | null>(null);
  const [deleting, setDeleting] = useState<EnvironmentProfile | null>(null);

  // Listed each time the screen comes up; looked for anew only by Refresh.
  // Containers follow their engines by themselves (environments-changed).
  useEffect(() => {
    void refresh();
  }, [refresh]);

  // All containers, one engine's or one host's: the containers' own table.
  const boxes = filter === "container" || filter.startsWith("engine:") || filter.startsWith("host:");
  const engineFilter = filter.startsWith("engine:") ? filter.slice("engine:".length) : null;
  const hostFilter = filter.startsWith("host:") ? filter.slice("host:".length) : null;
  const engines = useMemo(() => list?.engines ?? [], [list]);
  const hosts = useMemo(() => list?.hosts ?? [], [list]);
  const savedHosts = useStore((s) => s.vault.hosts);
  const profiles = useMemo(() => list?.profiles ?? [], [list]);
  const counts = useMemo(() => openCounts(allPanes(tabs), list), [tabs, list]);
  const inFilter = (p: EnvironmentProfile) => (!engineFilter || p.engine === engineFilter) && (!hostFilter || hostOfEngine(p.engine) === hostFilter);
  const inScope = profiles.filter((p) => (boxes ? p.group === "container" && inFilter(p) : filter === "all" || p.group === filter));
  const hiddenCount = inScope.filter((p) => p.hidden).length;
  const stoppedCount = inScope.filter((p) => p.group === "container" && !p.hidden && !containerRunning(p)).length;
  const shownProfiles = inScope.filter((p) => (showHidden || !p.hidden) && !(hideStopped && boxes && !containerRunning(p)));
  const scopeEngines = engines.filter((e) => (!engineFilter || e.id === engineFilter) && (!hostFilter || e.host === hostFilter));
  const scopeHosts = hosts.filter((h) => !engineFilter && (!hostFilter || h.host === hostFilter));
  // Sorted inside each group; the groups keep their own order.
  const profileSort = useTableSort("environments", COLUMNS, PROFILE_SORTABLE);
  const boxSort = useTableSort("containers", BOX_COLUMNS, BOX_SORTABLE);
  const profileKeys: SortKeys<ProfileColumn, EnvironmentProfile> = {
    name: (p) => p.name,
    command: (p) => (p.group === "container" ? containerShell(p).shell : commandLine(p, home)),
    cwd: (p) => (p.group === "container" ? p.cwd || p.container?.current?.workdir || "/" : p.cwd ? homeShort(p.cwd, home) : "~"),
    status: (p) => {
      const open = counts.get(p.id) ?? 0;
      // Those with tabs open first, the most tabs first; then containers by their state.
      return open > 0 ? [0, -open] : p.group === "container" ? [1, boxState(p)] : null;
    },
    last: (p) => p.lastOpenedAt,
  };
  const boxKeys: SortKeys<BoxColumn, EnvironmentProfile> = {
    name: (p) => p.name,
    image: (p) => p.container?.current?.image ?? null,
    shell: (p) => containerShell(p).shell,
    ports: (p) => (p.container?.current ? boxPorts(p).join(", ") : null),
    status: boxState,
  };
  const groups = [
    ...(boxes ? [] : groupProfiles(shownProfiles, os)),
    ...(boxes || filter === "all" ? engineGroups(shownProfiles, scopeEngines, scopeHosts) : []),
  ].map((group) => ({
    ...group,
    profiles: boxes ? sortRows(group.profiles, boxSort.order, boxKeys) : sortRows(group.profiles, profileSort.order, profileKeys),
  }));
  const colorOf = (host: Id) => {
    const saved = savedHosts.find((h) => h.id === host);
    return saved ? hostColor(saved) : undefined;
  };
  const lookAgain = (host: Id | null) => (host ? void api.containerLookHost(host).catch((error) => notifyError(error)) : void refresh(true));
  const visible = groups.flatMap((g) => (collapsed.has(g.key) ? [] : g.profiles));
  const ids = visible.map((p) => p.id);
  const profile = profiles.find((p) => p.id === selected) ?? null;
  const defaultId = list?.defaultProfile ?? null;

  // The default one is selected at first, as in the mockups; among containers, the first.
  useEffect(() => {
    if (selected === null && defaultId && ids.includes(defaultId)) setSelected(defaultId);
    else if (selected === null && boxes && ids.length > 0) setSelected(ids[0]);
    else if (selected && !ids.includes(selected)) setSelected(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join(" "), defaultId, boxes]);

  const toggle = (key: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  /** − under the list: a found one is hidden, one's own is deleted (after asking). */
  const remove = (target: EnvironmentProfile) => {
    if (target.foundKey && !target.missing) actionsOf(target).hide.run();
    else actionsOf(target).forget.run();
  };
  const useForNewTabs = (target: EnvironmentProfile) => void change(() => api.profileSetDefault(target.id));

  const keys = newTabKeys(mac);
  const menu = useContextMenu();
  const actionsOf = (target: EnvironmentProfile) =>
    profileActions(target, target.id === defaultId, keys, {
      open: (p) => entry.open(p),
      split: (p) => entry.open(p, "split"),
      edit: setEditing,
      useForNewTabs,
      hide: (p) => void change(() => api.profileHide(p.id, p.foundKey, !p.hidden)),
      forget: setDeleting,
    });
  /** What the engine of a container offers to do to it: Start, Shut Down, Restart, Force Stop. */
  const lifecycleOf = (target: EnvironmentProfile) =>
    target.group === "container" ? lifecycleActions(target, engineOf(target, list), lifecycle.busy[target.id] ?? null, lifecycle.ask) : [];
  /** The row's own opening: a tab, or for a machine without a console, what there is instead. */
  const openById = (id: Id) => {
    const target = profiles.find((p) => p.id === id);
    if (target) entry.open(target);
    else openEnvironment(id);
  };
  const noShells =
    list !== null && profiles.filter((p) => p.group !== "container").length === 0 && engines.length === 0 && hosts.length === 0 && !list.lookingForContainers;
  const empty = boxes ? list !== null && engines.length === 0 && hosts.length === 0 && !list.lookingForContainers : noShells;
  const notes: Record<string, string | undefined> = {};
  for (const group of groups) {
    if (group.engine) {
      notes[group.key] = engineWhere(group.engine);
      continue;
    }
    const sources = [...new Set(group.profiles.flatMap((p) => (p.foundBy ? [p.foundBy] : [])))];
    if (sources.length > 0) notes[group.key] = t("environments.foundFrom", { sources: new Intl.ListFormat(locale(), { type: "conjunction" }).format(sources) });
  }
  const welcome = profiles.length > 0 && profiles.every((p) => p.foundKey && p.lastOpenedAt === null && !p.foundName);
  const title = boxes
    ? engineFilter
      ? (engines.find((e) => e.id === engineFilter)?.name ?? t("containers.title"))
      : hostFilter
        ? (hosts.find((h) => h.host === hostFilter)?.label ?? t("containers.title"))
        : t("containers.title")
    : t("environments.title");
  const sweep = list?.sweep ?? null;
  const running = inScope.filter((p) => p.group === "container" && containerRunning(p)).length;
  let index = 0;

  return (
    <>
      <Title detail={filter === "all" || boxes ? undefined : groupLabel(filter as EnvironmentGroup, os)} mono={false}>
        {title}
      </Title>
      <TitleTools>
        <Button icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setEditing("new")}>
          {t("environments.newProfile")}
        </Button>
        {(boxes || filter === "all") && savedHosts.length > 0 && <LookOnHosts sweep={sweep} />}
        <ToolButton label={boxes ? t("containers.refresh") : t("environments.refresh")} disabled={looking} onClick={() => void refresh(true)}>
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
            label={title}
            ids={ids}
            selected={selected}
            onSelect={setSelected}
            onActivate={openById}
            onDelete={(id) => {
              const target = profiles.find((p) => p.id === id);
              if (target) remove(target);
            }}
            onMenu={(id, at, keyboard) => {
              const target = profiles.find((p) => p.id === id);
              if (target) menu.open(target.name, at, profileMenu(target, actionsOf(target), lifecycleOf(target), entry.actions(target)), keyboard);
            }}
            table={boxes ? "containers" : "environments"}
            columns={Object.values(boxes ? boxColumns(scopeEngines) : COLUMNS)}
            sort={boxes ? boxSort : profileSort}
            focusOnMount
            empty={
              empty && boxes ? (
                <EmptyState title={t("containers.empty.title")}>
                  {onThisMachine(os ?? "", { mac: t("containers.empty.textMac"), windows: t("containers.empty.textWindows"), other: t("containers.empty.text") })} {t("containers.empty.install")}
                </EmptyState>
              ) : empty ? (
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
              ) : list !== null && ids.length === 0 && groups.length === 0 && !(boxes && list.lookingForContainers) ? (
                <ListNote>{boxes ? t("containers.none") : t("environments.noneHere")}</ListNote>
              ) : undefined
            }
          >
            {os === "ios" && filter === "all" && <EngineNote tone="info" title={t("containers.hosts.iosNote")} />}
            {(boxes || filter === "all") && list?.lookingForContainers && engines.length === 0 && os !== "ios" && os !== "android" && (
              <EngineNote tone="wait" title={t("containers.looking")} text={t("containers.lookingText")} />
            )}
            {groups.map((group) => {
              const open = !collapsed.has(group.key);
              const problem = group.engine?.problem ?? null;
              return (
                <div key={group.key} className="contents">
                  <GroupRow
                    name={group.label}
                    count={(problem || (group.host && !group.engine)) && group.profiles.length === 0 ? undefined : group.profiles.length}
                    open={open}
                    onToggle={() => toggle(group.key)}
                    mark={
                      group.host && colorOf(group.host.host) ? (
                        <HostMark color={colorOf(group.host.host)!} size={8} />
                      ) : (
                        <ProfileMark group={group.group} size={12} className="text-ink3" />
                      )
                    }
                    note={notes[group.key]}
                  />
                  {open && problem && group.engine && <ProblemNote engine={group.engine} onTryAgain={() => lookAgain(group.engine?.host ?? null)} />}
                  {open && group.host && !group.engine && <HostNote host={group.host} onLook={() => lookAgain(group.host!.host)} />}
                  {open && group.engine?.host && !problem && group.profiles.length === 0 && (
                    <EngineNote
                      tone="info"
                      title={
                        group.engine.console
                          ? t("vms.hosts.noMachines", { host: group.label })
                          : t("containers.hosts.noContainers", { name: engineProduct(group.engine), host: group.label })
                      }
                    />
                  )}
                  {open &&
                    group.profiles.map((p) =>
                      boxes ? (
                        <BoxRow
                          key={p.id}
                          profile={p}
                          open={counts.get(p.id) ?? 0}
                          busy={lifecycle.busy[p.id] ?? null}
                          alt={index++ % 2 === 1}
                          selected={p.id === selected}
                          onSelect={() => setSelected(p.id)}
                          onOpen={() => entry.open(p)}
                        />
                      ) : (
                        <ProfileRow
                          key={p.id}
                          profile={p}
                          home={home}
                          keys={keys}
                          isDefault={p.id === defaultId}
                          open={counts.get(p.id) ?? 0}
                          busy={lifecycle.busy[p.id] ?? null}
                          alt={index++ % 2 === 1}
                          selected={p.id === selected}
                          onSelect={() => setSelected(p.id)}
                          onOpen={() => entry.open(p)}
                        />
                      ),
                    )}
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
            {boxes && (stoppedCount > 0 || hideStopped) && (
              <Button size="xs" aria-pressed={hideStopped} onClick={() => setHideStopped(!hideStopped)}>
                {hideStopped ? t("containers.showStopped") : t("containers.hideStopped")}
              </Button>
            )}
            <span className="pl-2">
              {profile && ids.includes(profile.id)
                ? t("common.oneOfSelected", { count: ids.length })
                : boxes
                  ? t("containers.count", { count: ids.length })
                  : t("environments.count", { count: ids.length })}
            </span>
          </PaneFooter>
        </main>

        {inspector.open && !empty && (
          <Inspector label={profile ? t("common.detailsOf", { name: profile.name }) : t("common.details")}>
            {profile?.group === "container" ? (
              <ContainerDetails
                profile={profile}
                engine={engineOf(profile, list)}
                open={counts.get(profile.id) ?? 0}
                lifecycle={lifecycleOf(profile)}
                entry={entry.actions(profile)}
                busy={lifecycle.busy[profile.id] ?? null}
                onOpen={actionsOf(profile).open.run}
                onSplit={actionsOf(profile).split.run}
                onEdit={actionsOf(profile).edit.run}
                onHide={actionsOf(profile).hide.run}
                onForget={actionsOf(profile).forget.run}
              />
            ) : profile ? (
              <ProfileDetails
                profile={profile}
                list={{ defaultId, checkedAt: list?.checkedAt ?? 0, count: profiles.filter((p) => p.foundKey && p.group !== "container").length }}
                home={home}
                keys={keys}
                open={counts.get(profile.id) ?? 0}
                welcome={welcome}
                onOpen={actionsOf(profile).open.run}
                onSplit={actionsOf(profile).split.run}
                onEdit={actionsOf(profile).edit.run}
                onUseForNewTabs={actionsOf(profile).useForNewTabs.run}
                onHide={actionsOf(profile).hide.run}
                onForget={actionsOf(profile).forget.run}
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
            boxes ? (
              <StatusItem>
                {inScope.length === 0
                  ? t("containers.none")
                  : [t("containers.running", { count: running }), ...(inScope.length - running > 0 ? [t("containers.stopped", { count: inScope.length - running })] : [])].join(", ")}
              </StatusItem>
            ) : (
              <StatusItem>{profiles.length === 0 ? t("environments.none") : t("environments.count", { count: profiles.length - profiles.filter((p) => p.hidden).length })}</StatusItem>
            ),
            !boxes && counts.size > 0 ? (
              <StatusItem>
                <Lamp tone="good" />
                <span>{t("environments.localTabs", { count: [...counts.values()].reduce((a, b) => a + b, 0) })}</span>
              </StatusItem>
            ) : boxes ? null : (
              sessionsItem(activity.sessions)
            ),
            ...scopeEngines
              .filter((e) => boxes || e.problem)
              .map((e) =>
                e.problem ? (
                  <StatusItem key={e.id} className={problemTone(e) === "bad" ? "text-bad" : "text-warn"}>
                    {problemTone(e) === "bad" ? <Lamp tone="bad" /> : <TriangleAlert size={12} />}
                    <span className="truncate">{t(`containers.short.${e.problem.reason.code}` as "containers.short.engineFailed", { name: e.name })}</span>
                  </StatusItem>
                ) : (
                  <StatusItem key={e.id}>
                    <Lamp tone="good" />
                    {/* Two engines of one host (Proxmox LXC and VM) are told apart by what they are. */}
                    <span>{scopeEngines.some((other) => other.id !== e.id && other.name === e.name) ? `${e.name} · ${engineProduct(e)}` : e.name}</span>
                  </StatusItem>
                ),
              ),
            !boxes && list?.loginMissing ? (
              <StatusItem className="text-warn">
                <span className="truncate">{t("environments.loginMissing", { path: list.loginMissing })}</span>
              </StatusItem>
            ) : null,
          ]}
          right={[
            <StatusItem>
              {boxes
                ? list?.lookingForContainers
                  ? t("containers.looking")
                  : t("containers.updatesByItself")
                : looking || !list
                  ? t("environments.looking")
                  : checkedText(list.checkedAt)}
            </StatusItem>,
          ]}
        />
      </StatusRow>

      {menu.element}
      {lifecycle.element}
      {entry.element}
      {editing && (
        <ProfileSheet
          profile={editing === "new" ? null : editing}
          isDefault={editing !== "new" && editing.id === defaultId}
          keys={keys}
          os={os}
          home={home}
          list={list}
          startIn={boxes || editing === "new" ? (boxes ? "container" : "command") : undefined}
          onSaved={(id) => setSelected(id)}
          onHide={editing !== "new" && editing.foundKey ? () => void change(() => api.profileHide(editing.id, editing.foundKey, true)) : undefined}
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

/** Whether an engine's trouble is a failure (red) or a wait (yellow): no access is the user's to fix. */
function problemTone(engine: ContainerEngine): "bad" | "warn" {
  const code = engine.problem?.reason.code ?? "";
  return code.startsWith("engineNoAccess") || code === "engineFailed" || code === "hostNoAccessGroup" || code === "hostNeedsRoot" || code.endsWith("SudoRefused")
    ? "bad"
    : "warn";
}

/** Look on Hosts…: every saved host, four at a time; while it runs, how far it got and Cancel. */
function LookOnHosts({ sweep }: { sweep: { done: number; total: number } | null }) {
  const { t } = useTranslation();
  if (sweep) {
    return (
      <span className="flex shrink-0 items-center gap-2 whitespace-nowrap text-[12px] text-ink2">
        <RotateCw size={13} className="animate-spin text-ink3" />
        <span role="status">{t("containers.hosts.sweeping", { done: sweep.done, total: sweep.total })}</span>
        <Button size="sm" onClick={() => void api.containerLookCancel().catch((error) => notifyError(error))}>
          {t("common.cancel")}
        </Button>
      </span>
    );
  }
  return (
    <Button icon={<Search size={13} />} onClick={() => void api.containerLookHosts().catch((error) => notifyError(error))}>
      {t("containers.hosts.lookOnHosts")}
    </Button>
  );
}

/** A saved host with no engine to show: not looked at yet, being looked at, nothing installed there, or out of reach; and what to do. */
function HostNote({ host, onLook }: { host: HostContainers; onLook(): void }) {
  const { t } = useTranslation();
  switch (host.state) {
    case "looking":
      return <EngineNote tone="wait" title={t("containers.hosts.looking", { host: host.label })} />;
    case "noEngine":
      return (
        <EngineNote
          tone="info"
          title={t("containers.hosts.noEngine", { host: host.label })}
          text={t("containers.hosts.noEngineText")}
          actions={
            <Button size="sm" onClick={onLook}>
              {t("containers.hosts.lookAgain")}
            </Button>
          }
        />
      );
    case "failed":
      return (
        <EngineNote
          tone="warn"
          title={t("containers.hosts.failed", { host: host.label })}
          text={errorText(host.problem.reason)}
          actions={
            <Button size="sm" onClick={onLook}>
              {t("common.tryAgain")}
            </Button>
          }
        />
      );
    case "looked":
      return null;
    default:
      return (
        <EngineNote
          tone="info"
          title={t("containers.hosts.notLooked")}
          text={t("containers.hosts.notLookedText")}
          actions={
            <Button size="sm" onClick={onLook}>
              {t("containers.hosts.lookOn", { host: host.label })}
            </Button>
          }
        />
      );
  }
}

/** An engine that did not answer, in its group: why, and what helps (ui-rules §10). */
function ProblemNote({ engine, onTryAgain }: { engine: ContainerEngine; onTryAgain(): void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const problem = engine.problem;
  const words = engineProblem(engine);
  if (!problem || !words) return null;
  return (
    <EngineNote
      tone={words.tone}
      title={words.title}
      text={
        <>
          {words.text}
          {words.command && (
            <>
              {" "}
              <span className="font-mono text-ink">{words.command}</span>
            </>
          )}
        </>
      }
      actions={problem.actions.map((action) =>
        action.kind === "openDockerDesktop" ? (
          <Button key={action.kind} size="sm" onClick={() => void api.dockerDesktopOpen().catch((error) => notifyError(error))}>
            {t("containers.openDockerDesktop")}
          </Button>
        ) : action.kind === "copyCommand" ? (
          <Button
            key={action.kind}
            size="sm"
            onClick={() =>
              void navigator.clipboard.writeText(action.command).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              })
            }
          >
            {copied ? t("containers.copied") : t("containers.copyCommand")}
          </Button>
        ) : (
          <Button key={action.kind} size="sm" onClick={onTryAgain}>
            {t("common.tryAgain")}
          </Button>
        ),
      )}
    />
  );
}

/** What an engine's trouble is, in words: how bad, a title, what to do, and the command that helps, if one does. */
export function engineProblem(engine: ContainerEngine): { tone: "bad" | "warn"; title: string; text: string; command: string | null } | null {
  const problem = engine.problem;
  if (!problem) return null;
  const code = problem.reason.code as keyof typeof ENGINE_WORDS;
  const words = ENGINE_WORDS[code] ?? ENGINE_WORDS.engineFailed;
  const args = { ...problem.reason.args, name: engineProduct(engine), host: engine.host ? engine.name : (problem.reason.args.host ?? "") };
  const command = problem.actions.find((a) => a.kind === "copyCommand");
  return { tone: problemTone(engine), title: t(words.title, args), text: t(words.text, args), command: command?.kind === "copyCommand" ? command.command : null };
}

/** The words of each engine's trouble: a title and what to do. */
const ENGINE_WORDS = {
  dockerDesktopNotRunning: { title: "containers.engines.dockerDesktopNotRunning.title", text: "containers.engines.dockerDesktopNotRunning.text" },
  engineNotRunning: { title: "containers.engines.engineNotRunning.title", text: "containers.engines.engineNotRunning.text" },
  engineNotRunningStart: { title: "containers.engines.engineNotRunningStart.title", text: "containers.engines.engineNotRunningStart.text" },
  engineNoAccessGroup: { title: "containers.engines.engineNoAccessGroup.title", text: "containers.engines.engineNoAccessGroup.text" },
  engineNoAccess: { title: "containers.engines.engineNoAccess.title", text: "containers.engines.engineNoAccess.text" },
  engineNotAnswering: { title: "containers.engines.engineNotAnswering.title", text: "containers.engines.engineNotAnswering.text" },
  engineFailed: { title: "containers.engines.engineFailed.title", text: "containers.engines.engineFailed.text" },
  engineSudoRefused: { title: "containers.engines.engineSudoRefused.title", text: "containers.engines.engineSudoRefused.text" },
  hostNoAccessGroup: { title: "containers.engines.hostNoAccessGroup.title", text: "containers.engines.hostNoAccessGroup.text" },
  hostEngineNotRunning: { title: "containers.engines.hostEngineNotRunning.title", text: "containers.engines.hostEngineNotRunning.text" },
  hostSudoRefused: { title: "containers.engines.hostSudoRefused.title", text: "containers.engines.hostSudoRefused.text" },
  hostNeedsRoot: { title: "containers.engines.hostNeedsRoot.title", text: "containers.engines.hostNeedsRoot.text" },
} as const;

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
  busy = null,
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
  /** What is being done to its container now. */
  busy?: ContainerAction | null;
  alt: boolean;
  selected: boolean;
  onSelect(): void;
  onOpen(): void;
}) {
  const { t } = useTranslation();
  const faint = profile.hidden || profile.missing;
  const box = profile.group === "container";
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
        {box ? <ShellText profile={profile} /> : <span title={commandLine(profile, undefined, true)}>{commandLine(profile, home)}</span>}
      </Cell>
      <Cell column={COLUMNS.cwd} className="r2 font-mono text-[12px]">
        {box ? profile.cwd || profile.container?.current?.workdir || "/" : profile.cwd ? homeShort(profile.cwd, home) : "~"}
      </Cell>
      {box && (open === 0 || busy) ? (
        <BoxStatus profile={profile} column={COLUMNS.status} busy={busy} />
      ) : open > 0 ? (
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

/** "bash", or "sh · no bash" where the container has none. */
function ShellText({ profile }: { profile: EnvironmentProfile }) {
  const { shell, note } = containerShell(profile);
  return (
    <span className="truncate" title={note ? `${shell} · ${note}` : shell}>
      {shell}
      {note && <span className="font-sans text-ink3"> · {note}</span>}
    </span>
  );
}

/** A container's state with its lamp: "Running, 3 h", "Exited (0) 2 h ago"; while something is being done to it, that. */
function BoxStatus({ profile, column, busy = null }: { profile: EnvironmentProfile; column: Column; busy?: ContainerAction | null }) {
  const { t } = useTranslation();
  const current = profile.container?.current;
  // A lock is a mark after the state, with its name in the hint: the state's own words keep their room.
  const lock = current?.lock ?? null;
  const { text, tone } = lock ? { ...containerStatus({ ...current!, lock: null }), tone: "warn" as const } : containerStatus(current);
  if (busy) {
    return (
      <Cell column={column} row className="!gap-1.5 r2">
        <RotateCw aria-hidden size={11} className="flex-none animate-spin text-ink3" />
        <span role="status" className="truncate">
          {t(`containers.actions.busy.${busy}`)}
        </span>
      </Cell>
    );
  }
  return (
    <Cell column={column} row className={cx("!gap-1.5", tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : tone === "good" ? "" : "r2")}>
      <Lamp tone={tone} />
      <span className="truncate" title={text}>
        {text}
      </span>
      {lock && (
        <span role="img" className="flex flex-none" title={t("containers.status.lockedShort", { lock })} aria-label={t("containers.status.lockedShort", { lock })}>
          <Lock aria-hidden size={11} />
        </span>
      )}
    </Cell>
  );
}

/** A container in its own table: what it is, its shell, its ports and how it is. */
function BoxRow({
  profile,
  open,
  busy = null,
  alt,
  selected,
  onSelect,
  onOpen,
}: {
  profile: EnvironmentProfile;
  open: number;
  /** What is being done to it now. */
  busy?: ContainerAction | null;
  alt: boolean;
  selected: boolean;
  onSelect(): void;
  onOpen(): void;
}) {
  const { t } = useTranslation();
  const current = profile.container?.current ?? null;
  const faint = profile.hidden || profile.missing || !containerRunning(profile);
  const ports = boxPorts(profile);
  // Addresses are long: the first, and how many more there are; all of them in the hint and the inspector.
  const several = ports.length > 1 && (current?.ports.length ?? 0) === 0;
  return (
    <Row id={profile.id} selected={selected} alt={alt} className={cx((profile.hidden || profile.missing) && "opacity-55")} onSelect={onSelect} onActivate={onOpen}>
      <Cell column={BOX_COLUMNS.name} row>
        <ProfileMark group="container" className={cx(faint && "text-ink3")} />
        {/* The container's own name: cut with an ellipsis when it is longer than the column, whole in the hint. */}
        <span data-clip className={cx("truncate font-medium", faint && "text-ink2")} title={profile.name}>
          {profile.name}
        </span>
        {open > 0 && (
          <span className="flex-none text-[11px] text-good" title={t("environments.tabsOpen", { count: open })}>
            {t("environments.tabsOpen", { count: open })}
          </span>
        )}
      </Cell>
      <Cell column={BOX_COLUMNS.image} className="r2 font-mono text-[12px]">
        <span title={current?.image}>{current?.image || "–"}</span>
      </Cell>
      <Cell column={BOX_COLUMNS.shell} className="r2 font-mono text-[12px]">
        <ShellText profile={profile} />
      </Cell>
      <Cell column={BOX_COLUMNS.ports} className="r2 font-mono text-[12px]">
        <span title={ports.join(", ")}>{ports.length === 0 ? "–" : several ? `${ports[0]} +${ports.length - 1}` : ports.join(", ")}</span>
      </Cell>
      <BoxStatus profile={profile} column={BOX_COLUMNS.status} busy={busy} />
    </Row>
  );
}

/** "Docker Desktop 4.37.1", "colima 27.4.0", "Podman 5.2": the engine's name and version, once each. */
function engineVersion(engine: ContainerEngine): string {
  const name = engineProduct(engine);
  if (!engine.version) return name;
  return engine.version.startsWith(name) ? engine.version : `${name} ${engine.version}`;
}

/**
 * What can be done with a profile or a container: the inspector, the keys of
 * the list, the − under it and the context menu all take their actions from
 * here. A found profile is hidden or shown; one's own, or one no longer
 * found, is forgotten (after asking).
 */
export function profileActions(
  profile: EnvironmentProfile,
  isDefault: boolean,
  keys: string,
  does: Record<"open" | "split" | "edit" | "useForNewTabs" | "hide" | "forget", (profile: EnvironmentProfile) => void>,
): Record<"open" | "split" | "edit" | "useForNewTabs" | "hide" | "forget", MenuAction> {
  const box = profile.group === "container";
  // A machine without a serial port has no console to open (its other ways in are its own actions).
  const noConsole = isVm(profile) && vmEntry(profile) !== "console";
  const cannotOpen = box ? !containerRunning(profile) || noConsole : !!profile.missing;
  return {
    open: {
      id: "open",
      label: isVm(profile) ? t("vms.details.openConsole") : t("environments.details.open"),
      keys: "↵",
      disabled: cannotOpen,
      run: () => does.open(profile),
    },
    split: { id: "split", label: t("environments.details.splitRight"), disabled: cannotOpen, run: () => does.split(profile) },
    edit: { id: "edit", label: t("common.editEllipsis"), run: () => does.edit(profile) },
    useForNewTabs: {
      id: "useForNewTabs",
      label: t("environments.details.useFor", { keys }),
      disabled: box || isDefault || !!profile.missing,
      run: () => does.useForNewTabs(profile),
    },
    hide: { id: "hide", label: profile.hidden ? t("environments.details.show") : t("environments.details.hide"), run: () => does.hide(profile) },
    forget: {
      id: "forget",
      label: profile.foundKey ? t("environments.details.forget") : t("common.deleteEllipsis"),
      danger: true,
      run: () => does.forget(profile),
    },
  };
}

/** The context menu of a profile: what its inspector offers for it, and no more. `lifecycle`: what its container's engine offers to do to it. */
export function profileMenu(
  profile: EnvironmentProfile,
  actions: ReturnType<typeof profileActions>,
  lifecycle: MenuAction[] = [],
  /** A virtual machine's other way in: Connect over SSH…. */
  entry: MenuAction[] = [],
): MenuEntry[] {
  const found = !!profile.foundKey && !profile.missing;
  return [
    actions.open,
    actions.split,
    ...entry,
    ...(lifecycle.length > 0 ? [SEPARATOR, ...lifecycle] : []),
    SEPARATOR,
    actions.edit,
    profile.group !== "container" && !actions.useForNewTabs.disabled && actions.useForNewTabs,
    SEPARATOR,
    found ? actions.hide : actions.forget,
  ];
}

/** The inspector of a container: the container now there, its shell, what the profile follows, and where. */
export function ContainerDetails({
  profile,
  engine,
  open,
  lifecycle = [],
  entry = [],
  busy = null,
  onOpen,
  onSplit,
  onEdit,
  onHide,
  onForget,
}: {
  profile: EnvironmentProfile;
  engine: ContainerEngine | null;
  open: number;
  /** What its engine offers to do to it (Start, Shut Down, Restart, Force Stop). */
  lifecycle?: MenuAction[];
  /** A virtual machine's other way in (Connect over SSH…). */
  entry?: MenuAction[];
  /** The one of them under way. */
  busy?: ContainerAction | null;
  onOpen(): void;
  onSplit(): void;
  onEdit(): void;
  /** Hides a shown profile and shows a hidden one. */
  onHide(): void;
  onForget(): void;
}) {
  const { t } = useTranslation();
  const box = profile.container;
  const current = box?.current ?? null;
  const running = containerRunning(profile);
  const shell = box?.shell ?? { kind: "bashThenSh" };
  const program =
    shell.kind === "other"
      ? shell.command
      : shell.kind === "sh"
        ? t("containers.details.programChosenSh")
        : current?.hasBash === true
          ? t("containers.details.programBash")
          : current?.hasBash === false
            ? t("containers.details.programSh")
            : t("containers.details.programBashThenSh");
  // Proxmox enters a container as root, and as nobody else.
  const ownUser = !!engine?.ownUserOnly;
  const byId = box?.target.startsWith("id:") ?? false;
  const addresses = current?.addresses ?? [];
  const user = box?.root || ownUser
    ? t("containers.details.root")
    : box?.user
      ? box.user
      : current?.user
        ? t("containers.details.fromImage", { value: current.user })
        : t("containers.details.asImage");
  const cwd = profile.cwd
    ? profile.cwd
    : current?.workdir
      ? t("containers.details.fromImage", { value: current.workdir })
      : ownUser
        ? t("containers.details.asProxmox")
        : t("containers.details.asImage");
  const status = containerStatus(current);
  const engineDown = !!engine?.problem;
  // A virtual machine: its console where a container has a shell.
  const vm = isVm(profile);
  const facts = current?.vm ?? null;
  const noConsole = vm && running && vmEntry(profile) !== "console";
  const noSerial = vm && !!facts?.configKnown && !facts.serial;

  return (
    <>
      <InspectorHead
        mark={<ProfileMark group="container" size={15} />}
        title={profile.name}
        detail={<span className="selectable font-mono">{current?.image || "–"}</span>}
      >
        <Button kind="primary" size="lg" className="flex-1" keys="↵" disabled={!running || noConsole} onClick={onOpen}>
          {vm ? t("vms.details.openConsole") : t("environments.details.open")}
        </Button>
        <Button
          size="lg"
          aria-label={t("environments.details.splitRight")}
          title={t("environments.details.splitRight")}
          disabled={!running || noConsole}
          onClick={onSplit}
        >
          <Columns2 size={14} style={{ strokeWidth: 1.9 }} />
        </Button>
        <Button size="lg" onClick={onEdit}>
          {t("common.editEllipsis")}
        </Button>
      </InspectorHead>

      <InspectorSection title={vm ? t("vms.details.machine") : t("containers.details.container")}>
        {current ? (
          <>
            {(!running || current.lock || lifecycle.length > 0) && (
              <Fact label={t("containers.columns.status")}>
                <span className={cx("inline-flex items-center gap-1.5", status.tone === "bad" && "text-bad", status.tone === "warn" && "text-warn")}>
                  <Lamp tone={status.tone} />
                  {status.text}
                </span>
              </Fact>
            )}
            <Fact label={byId ? t("containers.details.vmid") : t("containers.details.id")} mono>
              {current.id.slice(0, 12)}
            </Fact>
            {addresses.length > 0 && (
              <Fact label={t("containers.details.address", { count: addresses.length })} mono>
                <span className="selectable">{addresses.join(", ")}</span>
              </Fact>
            )}
            {facts?.memoryMb != null && <Fact label={t("vms.details.memory")}>{mibText(facts.memoryMb)}</Fact>}
            {facts?.diskMb != null && facts.diskMb > 0 && <Fact label={t("vms.details.disk")}>{mibText(facts.diskMb)}</Fact>}
            {facts?.configKnown && (
              <Fact label={t("vms.details.agent")} faint={!facts.agent}>
                {!facts.agent
                  ? t("vms.details.agentOff")
                  : facts.agentAnswers === true
                    ? t("vms.details.agentAnswers")
                    : facts.agentAnswers === false
                      ? t("vms.details.agentSilent")
                      : t("vms.details.agentOn")}
              </Fact>
            )}
            {running && current.startedAt ? (
              <Fact label={t("containers.details.started")}>{formatWhen(current.startedAt)}</Fact>
            ) : current.finishedAt ? (
              <Fact label={t("containers.details.stopped")}>{formatWhen(current.finishedAt)}</Fact>
            ) : null}
            {(current.ports.length > 0 || !byId) && (
              <Fact label={t("containers.details.ports")} mono={current.ports.length > 0} faint={current.ports.length === 0}>
                {current.ports.length > 0 ? current.ports.join(", ") : t("environments.details.none")}
              </Fact>
            )}
            {current.compose && (
              <Fact label={t("containers.details.compose")}>
                {current.compose.project} › {current.compose.service}
              </Fact>
            )}
            {current.lock && <Para className="px-3.5 pt-1 !text-[12px] !leading-4 text-ink2">{t("containers.details.locked", { lock: current.lock })}</Para>}
            {facts?.template && <Para className="px-3.5 pt-1 !text-[12px] !leading-4 text-ink2">{t("vms.details.template")}</Para>}
            {lifecycle.length > 0 && (
              <div className="flex flex-wrap gap-2 px-3.5 pt-2" role="group" aria-label={vm ? t("vms.actions.label") : t("containers.actions.label")}>
                {lifecycle.map((action) => (
                  <Button
                    key={action.id}
                    size="sm"
                    disabled={action.disabled}
                    icon={busy === action.id ? <RotateCw aria-hidden size={11} className="animate-spin" /> : undefined}
                    onClick={action.run}
                  >
                    {action.label}
                  </Button>
                ))}
              </div>
            )}
          </>
        ) : (
          <Para className="px-3.5 !text-[12px] !leading-4 text-ink2">
            {engineDown ? t("containers.details.engineDown", { name: engine?.name ?? "" }) : vm ? t("vms.details.gone") : t("containers.details.gone")}
          </Para>
        )}
      </InspectorSection>

      {vm ? (
        <InspectorSection title={t("vms.details.console")}>
          <Fact label={t("vms.details.serial")} faint={!facts?.serial}>
            {!facts?.configKnown ? t("vms.details.unknown") : facts.serial ? t("vms.details.serialYes") : t("vms.details.serialNo")}
          </Fact>
          {!noSerial && (
            <Fact label={t("vms.details.leave")}>
              <kbd className="kbd">Ctrl+O</kbd>
            </Fact>
          )}
          {noSerial ? (
            <>
              {/* Why Open is not offered, and what on the node gives the machine a console. */}
              <Para className="px-3.5 pt-1 !text-[12px] !leading-4 text-ink2">{t("vms.details.noSerial")}</Para>
              <Para className="selectable px-3.5 pt-1 font-mono !text-[12px] !leading-4 !text-ink">{serialCommand(current?.id ?? "")}</Para>
              {running && (
                <Para className="px-3.5 pt-1 !text-[12px] !leading-4 text-ink2">
                  {addresses.length > 0 ? t("vms.details.noSerialSsh", { host: engine?.name ?? "" }) : t("vms.details.noAddress")}
                </Para>
              )}
            </>
          ) : (
            <Para className="px-3.5 pt-1 !text-[12px] !leading-4 text-ink2">{t("vms.details.consoleHint")}</Para>
          )}
          <div className="flex flex-wrap gap-2 px-3.5 pt-2">
            {noSerial && (
              <Button size="sm" onClick={openSerialGuide}>
                {t("vms.details.guide")}
              </Button>
            )}
            {entry.map((action) => (
              <Button key={action.id} size="sm" disabled={action.disabled} onClick={action.run}>
                {action.label}
              </Button>
            ))}
          </div>
        </InspectorSection>
      ) : (
        <InspectorSection title={t("containers.details.shell")}>
          <Fact label={t("containers.details.program")} mono={shell.kind === "other"}>
            {program}
          </Fact>
          <Fact label={t("containers.details.user")} mono={!!box?.user && !box.root && !ownUser}>
            {user}
          </Fact>
          <Fact label={t("containers.details.startsIn")} mono={!!profile.cwd}>
            {cwd}
          </Fact>
        </InspectorSection>
      )}

      {box && (
        <InspectorSection title={t("containers.details.profile")}>
          <Fact label={t("containers.details.follows")}>
            {box.service
              ? t("containers.details.followsService", { service: box.service })
              : vm
                ? t("vms.details.followsId", { id: box.target.replace(/^id:/, "") })
                : byId
                  ? t("containers.details.followsId", { id: box.target.replace(/^id:/, "") })
                  : t("containers.details.followsName", { name: box.target.replace(/^name:/, "") })}
          </Fact>
          <Para className="px-3.5 pt-1 !text-[12px] !leading-4 text-ink2">
            {box.service
              ? t("containers.details.rebuiltService")
              : vm
                ? t("vms.details.keptById")
                : byId
                  ? t("containers.details.keptById")
                  : t("containers.details.rebuiltName")}
          </Para>
          <div className="flex gap-2 px-3.5 pt-2">
            {profile.foundKey && !profile.missing && (
              <Button size="sm" onClick={onHide}>
                {profile.hidden ? t("environments.details.show") : t("environments.details.hide")}
              </Button>
            )}
            {(profile.missing || !profile.foundKey) && (
              <Button size="sm" onClick={onForget}>
                {t("environments.details.forget")}
              </Button>
            )}
          </div>
        </InspectorSection>
      )}

      {engine && (
        <InspectorSection title={t("containers.details.where")}>
          <Fact label={t("containers.details.engine")}>{engineVersion(engine)}</Fact>
          {engine.host && <Fact label={t("containers.details.host")}>{engine.sudo ? t("containers.details.hostSudo", { host: engine.name }) : engine.name}</Fact>}
          {engine.context ? (
            <Fact label={t("containers.details.context")} mono>
              {engine.context}
            </Fact>
          ) : engine.connection ? (
            <Fact label={t("containers.details.context")} mono>
              {engine.connection}
            </Fact>
          ) : null}
          {engine.socket && !engine.host && (
            <Fact label={t("containers.details.socket")} mono>
              {engine.socket}
            </Fact>
          )}
          {engine.askedAgain && <Para className="px-3.5 pt-1 !text-[12px] !leading-4 text-ink2">{t("containers.details.askedAgain", { name: engineProduct(engine) })}</Para>}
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

export function ProfileDetails({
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
  list = null,
  startIn,
  onSaved,
  onHide,
  onClose,
}: {
  profile: EnvironmentProfile | null;
  isDefault: boolean;
  keys: string;
  os: string | undefined;
  home: string | undefined;
  /** What the sheet offers for a container: the engines and their containers. */
  list?: EnvironmentList | null;
  /** What a new profile runs at first. */
  startIn?: "command" | "container";
  onSaved(id: Id): void;
  /** Hide Profile, for a found one. */
  onHide?: () => void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const found = profile?.foundKey ?? null;
  const box = profile?.container ?? null;
  const [runs, setRuns] = useState<"command" | "container">(box ? "container" : profile ? "command" : (startIn ?? "command"));
  const [name, setName] = useState(profile?.name ?? "");
  const [program, setProgram] = useState(profile && !found && !box ? profile.program : "");
  const [args, setArgs] = useState(profile && !found && !box ? profile.args : "");
  const [cwd, setCwd] = useState(profile && !found ? profile.cwd : "");
  const [env, setEnv] = useState<EnvVar[]>(profile && !found && !box ? profile.env : []);
  const [makeDefault, setMakeDefault] = useState(isDefault);
  const [inMenu, setInMenu] = useState(profile?.inMenu ?? true);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // In a container: which engine, which container (its service or name), and how its shell starts.
  const engines = list?.engines ?? [];
  const [engine, setEngine] = useState(profile?.engine ?? engines.find((e) => !e.problem)?.id ?? engines[0]?.id ?? "");
  const targets = containerTargets(list, engine, box && profile?.engine === engine ? profile : null);
  const [target, setTarget] = useState(box?.target ?? targets[0]?.target ?? "");
  const chosen = targets.find((c) => c.target === target) ?? null;
  // Proxmox enters a container as root only: there is no user to choose.
  const ownUser = engines.find((e) => e.id === engine)?.ownUserOnly ?? /^ssh:[^:]+:(pct|qm)$/.test(engine);
  // A virtual machine opens by its console: no shell, user or folder to choose.
  const consoleOnly = engines.find((e) => e.id === engine)?.console ?? /^ssh:[^:]+:qm$/.test(engine);
  const [shellKind, setShellKind] = useState<ContainerShell["kind"]>(box?.shell.kind ?? "bashThenSh");
  const [other, setOther] = useState(box?.shell.kind === "other" ? box.shell.command : "");
  const [user, setUser] = useState(box?.user ?? "");
  const [root, setRoot] = useState(box?.root ?? false);
  const inContainer = runs === "container";
  const windows = os === "windows";
  const valid = inContainer
    ? engine !== "" && target !== "" && (consoleOnly || shellKind !== "other" || other.trim() !== "")
    : name.trim() !== "" && (found !== null || program.trim() !== "");

  const chooseEngine = (id: string) => {
    setEngine(id);
    setTarget(containerTargets(list, id, null)[0]?.target ?? "");
  };

  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setRefusal(null);
    const shell: ContainerShell = consoleOnly ? { kind: "bashThenSh" } : shellKind === "other" ? { kind: "other", command: other } : { kind: shellKind };
    const source: ProfileInput["source"] | null = inContainer
      ? { kind: "container", engine, target, shell, user: root || ownUser ? "" : user, root: root && !ownUser, cwd: consoleOnly ? "" : cwd }
      : found
        ? null
        : { kind: "command", program, args, cwd, env };
    // A new one in a container without a name of its own goes by its container's.
    const named = inContainer && name.trim() === "" && !profile ? (chosen?.name ?? target) : name;
    const input: ProfileInput = profile
      ? inputOf(profile, {
          name: found && name.trim() === profile.foundName ? "" : named,
          inMenu,
          makeDefault: makeDefault && !isDefault && !inContainer,
          ...(source ? { source } : {}),
        })
      : { name: named, source: source!, hidden: null, inMenu, makeDefault: makeDefault && !inContainer };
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
  const mark: EnvironmentGroup = inContainer ? "container" : (profile?.group ?? "custom");
  return (
    <EnvironmentSheet group={mark} label={title} refusal={refusal} onClose={onClose} onSubmit={() => void save()}>
      <SheetForm>
        <FormRow label={t("environments.sheet.name")} htmlFor="profile-name">
          <TextField id="profile-name" value={name} data-autofocus onChange={(event) => setName(event.target.value)} />
        </FormRow>
        {/* What a found profile runs is what was found (a shell, a container): only one's own can change. */}
        {!found && (engines.length > 0 || box) && (
          <FormRow label={t("containers.sheet.runs")}>
            <Segmented<"command" | "container">
              label={t("containers.sheet.runs")}
              value={runs}
              onChange={setRuns}
              options={[
                { value: "command", label: t("containers.sheet.aCommand") },
                { value: "container", label: t("containers.sheet.inContainer") },
              ]}
            />
          </FormRow>
        )}
        <SheetRule />
        {inContainer ? (
          <>
            <FormRow label={t("containers.sheet.where")} htmlFor="profile-engine">
              <Popup id="profile-engine" className="min-w-0 flex-1" value={engine} disabled={!!found} onChange={(event) => chooseEngine(event.target.value)}>
                {engines.length === 0 && <option value="">{t("containers.notFound")}</option>}
                {engines.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.host ? `${e.name} — ${engineProduct(e)}` : e.context && e.context !== e.name ? `${e.name} — ${e.context}` : e.name}
                  </option>
                ))}
              </Popup>
              {engines.length === 0 && <Hint>{onThisMachine(os ?? "", { mac: t("containers.sheet.noEngineMac"), windows: t("containers.sheet.noEngineWindows"), other: t("containers.sheet.noEngine") })}</Hint>}
            </FormRow>
            <FormRow label={t("containers.sheet.container")} htmlFor="profile-container">
              <Popup id="profile-container" className="min-w-0 flex-1" value={target} disabled={!!found} onChange={(event) => setTarget(event.target.value)}>
                {targets.length === 0 && <option value="">{t("containers.sheet.noContainer")}</option>}
                {targets.map((c) => (
                  <option key={c.target} value={c.target}>
                    {c.service
                      ? t("containers.sheet.composeService", { project: c.project, service: c.service })
                      : c.target.startsWith("id:")
                        ? t("containers.sheet.containerId", { name: c.name, id: c.target.slice(3) })
                        : t("containers.sheet.containerName", { name: c.name })}
                  </option>
                ))}
              </Popup>
              {chosen && (
                <Hint>
                  {chosen.service
                    ? t("containers.sheet.followsService", { name: chosen.name })
                    : chosen.target.startsWith("id:")
                      ? t("containers.sheet.followsId")
                      : t("containers.sheet.followsName")}
                </Hint>
              )}
            </FormRow>
            <SheetRule />
            {consoleOnly && (
              <FormRow label={t("vms.details.console")}>
                <Hint>{t("vms.sheet.consoleOnly")}</Hint>
              </FormRow>
            )}
            {!consoleOnly && <><FormRow label={t("containers.sheet.shell")}>
              <Segmented<ContainerShell["kind"]>
                label={t("containers.sheet.shell")}
                value={shellKind}
                onChange={setShellKind}
                options={[
                  { value: "bashThenSh", label: t("containers.sheet.bashThenSh") },
                  { value: "sh", label: t("containers.sheet.sh") },
                  { value: "other", label: t("containers.sheet.other") },
                ]}
              />
              {shellKind === "other" ? (
                <>
                  <TextField
                    aria-label={t("containers.sheet.shell")}
                    mono
                    className="basis-full"
                    placeholder="zsh -l"
                    value={other}
                    onChange={(event) => setOther(event.target.value)}
                  />
                  <Hint>{t("containers.sheet.otherHint")}</Hint>
                </>
              ) : (
                <Hint>{t("containers.sheet.shellHint")}</Hint>
              )}
            </FormRow>
            <FormRow label={t("containers.sheet.user")} htmlFor="profile-user">
              <TextField
                id="profile-user"
                mono
                className="!w-auto min-w-0 flex-1"
                disabled={root || ownUser}
                placeholder={ownUser ? "root" : chosen?.user ? t("containers.sheet.fromImage", { value: chosen.user }) : t("containers.sheet.fromImagePlain")}
                value={root || ownUser ? "" : user}
                onChange={(event) => setUser(event.target.value)}
              />
              {ownUser ? <Hint>{t("containers.sheet.rootOnly")}</Hint> : <Checkbox label={t("containers.sheet.asRoot")} checked={root} onChange={setRoot} />}
            </FormRow>
            <FormRow label={t("containers.sheet.startsIn")} htmlFor="profile-cwd">
              <TextField
                id="profile-cwd"
                mono
                placeholder={chosen?.workdir ? t("containers.sheet.fromImage", { value: chosen.workdir }) : ownUser ? t("containers.sheet.asProxmox") : t("containers.sheet.fromImagePlain")}
                value={cwd}
                onChange={(event) => setCwd(event.target.value)}
              />
            </FormRow></>}
          </>
        ) : found && profile ? (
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
        {!inContainer && (
          <FormRow label="">
            <Checkbox label={t("environments.sheet.useForNew", { keys })} checked={makeDefault} onChange={setMakeDefault} />
          </FormRow>
        )}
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
        {onHide && box && (
          <>
            <Button
              size="lg"
              onClick={() => {
                onHide();
                onClose();
              }}
            >
              {t("containers.sheet.hideProfile")}
            </Button>
            <span className="flex-1" />
          </>
        )}
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!valid || saving}>
          {t("common.save")}
        </Button>
      </SheetFooter>
    </EnvironmentSheet>
  );
}

/** The containers of an engine a profile can follow: one a service or name, the running one first. */
function containerTargets(list: EnvironmentList | null, engine: string, keep: EnvironmentProfile | null) {
  const out: { target: string; name: string; project: string | null; service: string | null; user: string; workdir: string }[] = [];
  const profiles = [...(list?.profiles ?? []).filter((p) => p.group === "container" && p.engine === engine), ...(keep ? [keep] : [])];
  for (const p of profiles) {
    const box = p.container;
    if (!box || out.some((c) => c.target === box.target)) continue;
    out.push({
      target: box.target,
      name: box.current?.name ?? box.target.replace(/^(name:|compose:|id:)/, ""),
      project: box.project,
      service: box.service,
      user: box.current?.user ?? "",
      workdir: box.current?.workdir ?? "",
    });
  }
  return out;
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

