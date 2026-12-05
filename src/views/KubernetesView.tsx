import { Box, RotateCw, ShipWheel } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { PaletteButton, Panes, SearchField, StatusRow, Title, TitleTools } from "../components/chrome";
import { EngineNote, EnvironmentSheet } from "../components/EnvironmentSheet";
import { Cell, type Column, List, Row, StatusBar, StatusItem, TableHeader } from "../components/panes";
import { Button, FormRow, Lamp, Popup, SheetFooter, SheetForm, TextField, ToolButton, useLayerActive } from "../components/ui";
import { Channel, api, isCancelled, type KubeChange, type KubeContext, type KubeEvent, type KubePod, type KubeTarget } from "../lib/api";
import { errorText } from "../lib/errors";
import { useStore } from "../lib/store";
import { KubeForwardSheet } from "./KubeForwardSheet";

const POD: Column = { label: "kubernetes.pod", flex: "2 1 200px" };
const PHASE: Column = { label: "environments.columns.status", width: 124 };
const CONTAINERS: Column = { label: "kubernetes.containers", flex: "2 1 160px" };
const PORTS: Column = { label: "containers.columns.ports", flex: "1 1 100px" };

export function applyKubeChange<T>(previous: T[], change: KubeChange<T>, name: (item: T) => string): T[] {
  switch (change.kind) {
    case "snapshot":
      return change.items;
    case "applied":
      return [...previous.filter((item) => name(item) !== name(change.item)), change.item];
    case "deleted":
      return previous.filter((item) => name(item) !== change.name);
  }
}

function namespaceOk(name: string) {
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name);
}

const EMPTY = { namespaces: [], pods: [], issue: {}, loading: true };
interface Watching {
  namespaces: string[];
  pods: KubePod[];
  issue: Partial<Record<"namespaces" | "pods", string>>;
  loading: boolean;
}

export function KubernetesView() {
  const { t } = useTranslation();
  const active = useLayerActive();
  const [contexts, setContexts] = useState<KubeContext[]>([]);
  const [selected, setSelected] = useState("");
  const [namespace, setNamespace] = useState("");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(true);
  const [reload, refresh] = useState(0);
  const [state, setState] = useState<Watching>(EMPTY);
  const [picked, setPicked] = useState("");
  const [sheet, setSheet] = useState<"pod" | "forward" | null>(null);
  const query = useStore((s) => s.query).trim().toLowerCase();
  const field = useId();

  const choose = (context: KubeContext | undefined) => {
    setSelected(context?.name ?? "");
    setNamespace(context?.namespace ?? "");
    setDraft(context?.namespace ?? "");
    setState(EMPTY);
    setPicked("");
    setSheet(null);
  };

  // Reading contexts is separate from making a connection, which may run
  // an exec credential plugin from kubeconfig.
  useEffect(() => {
    let alive = true;
    setReading(true);
    setError(null);
    void api.kubeContexts().then((list) => {
      if (!alive) return;
      setContexts(list.contexts);
      if (!list.contexts.some((context) => context.name === selected)) {
        choose(list.contexts.find((context) => context.name === list.current) ?? list.contexts[0]);
      }
    }, (failure) => {
      if (alive) setError(errorText(failure));
    }).finally(() => alive && setReading(false));
    return () => { alive = false; };
    // Refresh rereads the file; changing the context does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload]);

  useEffect(() => {
    if (!active || reading || error || !selected || !namespaceOk(namespace)) return;
    let alive = true;
    let watching = true;
    const id = crypto.randomUUID();
    const events = new Channel<KubeEvent>();
    setState(EMPTY);
    events.onmessage = (event) => {
      if (!alive) return;
      setState((current) => {
        if (event.type === "failure") {
          return {
            ...current,
            issue: { ...current.issue, [event.scope]: errorText(event.error) },
            loading: event.scope === "pods" ? false : current.loading,
          };
        }
        if (event.type === "namespaces") {
          return {
            ...current,
            namespaces: applyKubeChange(current.namespaces, event.change, (name) => name),
            issue: { ...current.issue, namespaces: undefined },
          };
        }
        return {
          ...current, loading: false,
          pods: applyKubeChange(current.pods, event.change, (pod) => pod.name),
          issue: { ...current.issue, pods: undefined },
        };
      });
    };
    void api.kubeWatch(selected, namespace, id, events).catch((failure) => {
      if (alive && !isCancelled(failure)) setState((current) => ({
        ...current, loading: false, issue: { ...current.issue, pods: errorText(failure) },
      }));
    }).finally(() => { watching = false; });
    return () => {
      alive = false;
      if (watching) void api.connectCancel(id).catch(() => undefined);
    };
  }, [active, reading, error, selected, namespace]);

  const updateNamespace = (name: string) => {
    if (namespaceOk(name) && name !== namespace) {
      setPicked("");
      setSheet(null);
      setState(EMPTY);
      setNamespace(name);
    }
  };

  const namespaces = [...new Set([namespace, ...state.namespaces])].filter(Boolean).sort();
  const pods = state.pods
    .filter((pod) => !query || [pod.name, ...pod.containers.map((container) => container.name)].some((name) => name.toLowerCase().includes(query)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const pod = state.pods.find((pod) => pod.name === picked);
  const target: KubeTarget = { context: selected, namespace, pod: picked };
  const retry = <Button size="sm" onClick={() => refresh((n) => n + 1)}>{t("common.tryAgain")}</Button>;
  const issue = error || state.issue.pods;
  const loading = reading || (state.loading && !!selected && namespaceOk(namespace) && !issue);
  return (
    <>
      <Title mark={<ShipWheel size={15} />} mono={false}>{t("kubernetes.title")}</Title>
      <TitleTools>
        <SearchField placeholder={t("kubernetes.search")} />
        <ToolButton label={t("files.refresh")} onClick={() => refresh((n) => n + 1)}><RotateCw size={16} /></ToolButton>
        <PaletteButton />
      </TitleTools>
      <Panes>
        <main className="flex min-w-0 flex-1 flex-col">
          {contexts.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-sep px-3 py-2 text-[12px] text-ink2">
              <label className="flex min-w-0 items-center gap-2">
                {t("kubernetes.context")}
                <Popup aria-label={t("kubernetes.context")} className="max-w-[260px]" value={selected} onChange={(event) => choose(contexts.find((context) => context.name === event.target.value))}>
                  {contexts.map((context) => <option key={context.name} value={context.name}>{context.name}</option>)}
                </Popup>
              </label>
              <form className="flex min-w-0 flex-wrap items-center gap-2" onSubmit={(event) => {
                event.preventDefault();
                updateNamespace(draft);
              }}>
                <label htmlFor={field}>{t("kubernetes.namespace")}</label>
                <TextField id={field} mono maxLength={63} list={`${field}-names`} className="max-w-[185px]" value={draft} onChange={(event) => {
                  const value = event.target.value;
                  setDraft(value);
                  if (namespaces.includes(value)) updateNamespace(value);
                }} />
                <datalist id={`${field}-names`}>{namespaces.map((name) => <option key={name} value={name} />)}</datalist>
                {draft !== namespace && (
                  <Button size="sm" type="submit" disabled={!namespaceOk(draft)}>{t("kubernetes.show")}</Button>
                )}
              </form>
            </div>
          )}
          <List label={t("kubernetes.pods")} ids={pods.map((item) => item.name)} selected={picked || null} onSelect={(id) => setPicked(id ?? "")} onActivate={(id) => { setPicked(id); setSheet("pod"); }}
            header={<TableHeader columns={[POD, CONTAINERS, PORTS, PHASE]} />}>
            {issue && <EngineNote tone="bad" title={t("kubernetes.problem")} text={issue} actions={retry} />}
            {!issue && state.issue.namespaces && <EngineNote tone="warn" title={t("kubernetes.namespaceProblem")} text={state.issue.namespaces} />}
            {!issue && loading && <EngineNote tone="wait" title={t("kubernetes.loading")} />}
            {!issue && !loading && contexts.length === 0 && <EngineNote tone="info" title={t("kubernetes.empty.title")} text={t("kubernetes.empty.text")} />}
            {!issue && !loading && contexts.length > 0 && pods.length === 0 && <EngineNote tone="info" title={t("kubernetes.noPods")} />}
            {pods.map((item, index) => {
              const phase = item.phase === "Running" ? "running" : item.phase === "Pending" ? "pending" : item.phase === "Succeeded" ? "succeeded" : item.phase === "Failed" ? "failed" : "unknown";
              return (
                <Row key={item.name} id={item.name} alt={index % 2 !== 0} selected={picked === item.name} onSelect={() => setPicked(item.name)} onActivate={() => { setPicked(item.name); setSheet("pod"); }}>
                  <Cell column={POD} row><Box size={14} className="shrink-0 text-ink2" /><span data-clip className="truncate" title={item.name}>{item.name}</span></Cell>
                  <Cell column={CONTAINERS} clip className="text-ink2">{item.containers.map((container) => container.name).join(", ")}</Cell>
                  <Cell column={PORTS} clip className="font-mono text-ink2">{item.ports.join(", ")}</Cell>
                  <Cell column={PHASE} row><Lamp tone={phase === "running" ? "good" : phase === "failed" ? "bad" : phase === "pending" ? "warn" : "off"} /><span>{t(`kubernetes.phase.${phase}`)}</span></Cell>
                </Row>
              );
            })}
          </List>
          {pod && (
            <div className="flex shrink-0 justify-end border-t border-sep px-3 py-1.5">
              <Button size="sm" onClick={() => setSheet("pod")}>{t("kubernetes.actions")}</Button>
            </div>
          )}
        </main>
      </Panes>
      <StatusRow><StatusBar left={[<StatusItem>{t("kubernetes.count", { count: pods.length })}</StatusItem>]} /></StatusRow>
      {pod && sheet === "pod" && (
        <KubePodSheet key={pod.name} pod={pod} target={target} onForward={() => setSheet("forward")} onClose={() => setSheet(null)} />
      )}
      {pod && sheet === "forward" && (
        <KubeForwardSheet target={target} ports={pod.ports} onClose={() => setSheet(null)} onSaved={() => useStore.getState().setSection("forwards")} />
      )}
    </>
  );
}

function KubePodSheet({ pod, target, onClose, onForward }: {
  pod: KubePod;
  target: KubeTarget;
  onClose: () => void;
  onForward: () => void;
}) {
  const { t } = useTranslation();
  const field = useId();
  const [container, setContainer] = useState(pod.containers.find((item) => item.running)?.name ?? pod.containers[0]?.name ?? "");
  const chosen = pod.containers.find((item) => item.name === container);
  const shell = () => {
    if (!chosen?.running) return;
    useStore.getState().openKubernetes({ ...target, container }, "shell");
    onClose();
  };
  return (
    <EnvironmentSheet group="container" width={650} label={t("kubernetes.podTitle", { pod: pod.name })} onClose={onClose} onSubmit={shell}>
      <SheetForm>
        <FormRow label={t("kubernetes.container")} htmlFor={field}>
          <Popup id={field} className="min-w-0 flex-1" value={container} onChange={(event) => setContainer(event.target.value)}>
            {pod.containers.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
          </Popup>
        </FormRow>
        {chosen?.image && <p className="selectable break-all font-mono text-[12px] text-ink2">{chosen.image}</p>}
      </SheetForm>
      <SheetFooter danger={<Button size="lg" onClick={onClose}>{t("common.cancel")}</Button>}>
        <Button size="lg" disabled={pod.phase !== "Running"} onClick={onForward}>{t("kubernetes.forward.title")}</Button>
        <Button size="lg" disabled={!chosen} onClick={() => { useStore.getState().openKubernetes({ ...target, container }, "logs"); onClose(); }}>
          {t("kubernetes.logs.open")}
        </Button>
        <Button size="lg" kind="primary" type="submit" disabled={!chosen?.running}>{t("kubernetes.shell")}</Button>
      </SheetFooter>
    </EnvironmentSheet>
  );
}
