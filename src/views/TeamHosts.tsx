import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Panes, SearchField, Title, TitleTools } from "../components/chrome";
import { Button, HostMark, Refusal } from "../components/ui";
import { api, type Host, type Id } from "../lib/api";
import { hostColor } from "../lib/colors";
import { errorText } from "../lib/errors";
import { hostTarget } from "../lib/format";
import { useStore } from "../lib/store";
import { changedBy, type Member, type Pull, type Workspace, teamApi } from "../lib/team";

export function TeamHosts() {
  const { t } = useTranslation();
  const openTerminal = useStore((state) => state.openTerminal);
  const openFiles = useStore((state) => state.openFiles);
  const query = useStore((state) => state.query);
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [selected, setSelected] = useState<Id | null>(null);
  const [snapshot, setSnapshot] = useState<Pull | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [failure, setFailure] = useState<unknown>(null);
  const [opening, setOpening] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const list = (await teamApi.list()).filter((workspace) => workspace.active);
        if (!live) return;
        setWorkspaces(list);
        const workspace = list.find((item) => item.id === selected);
        if (!workspace) {
          setSnapshot(null);
          setSelected(list[0]?.id ?? null);
          setFailure(null);
          return;
        }
        const data = await teamApi.pull(workspace.id);
        const people = await teamApi.members(workspace.id);
        if (!live) return;
        setSnapshot(data);
        setMembers(people.items);
        setFailure(null);
      } catch (error) {
        if (live) { setSnapshot(null); setFailure(error); }
      } finally {
        if (live) timer = setTimeout(() => void refresh(), 20_000);
      }
    };
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [selected, reload]);

  const open = async (id: Id, mode: "terminal" | "files") => {
    if (!selected || opening) return;
    setOpening(true);
    try {
      const current = await teamApi.pull(selected);
      setSnapshot(current);
      const host: Host | undefined = current.summary.hosts.find((item) => item.id === id);
      if (host) {
        if (mode === "terminal") openTerminal(host);
        else openFiles(host);
      }
    } catch (error) {
      setSnapshot(null);
      setFailure(error);
    } finally {
      setOpening(false);
    }
  };

  const needle = query.trim().toLocaleLowerCase();
  const hosts = snapshot?.summary.hosts.filter((host) => [host.label, host.address, host.username, ...host.tags]
    .some((value) => value.toLocaleLowerCase().includes(needle))) ?? [];
  const entries = new Map(snapshot?.summary.entries.map((entry) => [entry.id, entry]));
  return <>
    <Title>{t("team.hostSource")}</Title>
    <TitleTools>
      <Button onClick={() => setReload((value) => value + 1)}>{t("team.refresh")}</Button>
      <SearchField placeholder={t("hosts.search")} />
    </TitleTools>
    <Panes>
      <main className="min-w-0 flex-1 overflow-y-auto p-4">
        {workspaces && workspaces.length > 0 && <label className="mb-3 flex max-w-sm flex-col gap-1">
          {t("team.workspace")}
          <select className="team-select" disabled={opening} value={selected ?? ""} onChange={(event) => {
            setSnapshot(null);
            setFailure(null);
            setSelected(event.target.value);
          }}>
            {workspaces.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
          </select>
        </label>}
        {failure ? <Refusal className="!basis-auto">{errorText(failure)}</Refusal> : null}
        {!failure && !snapshot && workspaces?.length !== 0 && <p role="status">{t("team.loading")}</p>}
        {!failure && workspaces?.length === 0 && <p>{t("team.noActiveWorkspaces")}</p>}
        {snapshot && !hosts.length && <p>{t(needle ? "team.noMatches" : "team.noSharedHosts")}</p>}
        {snapshot?.rotation_required && <p className="mb-2 text-ink2">{t("team.rotationPending")}</p>}
        <ul aria-label={t("team.hostSource")}>
          {hosts.map((host) => {
            const entry = entries.get(host.id);
            return <li key={host.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-hair py-2">
              <div className="min-w-0 break-all">
                <p className="flex items-center gap-2 font-semibold"><HostMark color={hostColor(host)} size={8} />{host.label}</p>
                <p className="font-mono text-ink2">{hostTarget(host)}</p>
                <p className="text-ink2" title={t("team.editorSource")}>{t("team.modifiedBy", { name: (entry && changedBy(entry, members)) ?? t("team.unknownMember") })}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button disabled={opening} onClick={() => void open(host.id, "terminal")}>{t("team.connect")}</Button>
                <Button disabled={opening} onClick={() => void open(host.id, "files")}>{t("team.files")}</Button>
              </div>
            </li>;
          })}
        </ul>
        <Button className="mt-3" onClick={() => void api.settingsOpen()}>{t("team.openSettings")}</Button>
      </main>
    </Panes>
  </>;
}
