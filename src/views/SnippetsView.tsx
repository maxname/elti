// Snippets: commands saved once and run on any host.

import { PanelRight, Plus, SquareTerminal, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Panes, SearchField, StatusRow, Title, TitleTools, VaultNote, sessionsItem, useActivity } from "../components/chrome";
import {
  AddRemove,
  Cell,
  type Column,
  EmptyState,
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
import {
  Button,
  Checkbox,
  Confirm,
  FormRow,
  Hint,
  HostMark,
  Para,
  Refusal,
  Segmented,
  Sheet,
  SheetFooter,
  SheetForm,
  SheetQuestion,
  SheetTitle,
  Tag,
  TextArea,
  TextField,
  ToolButton,
} from "../components/ui";
import { useContextMenu } from "../components/ContextMenu";
import { type Host, type RecipeStep, type Snippet, type SnippetParameter, type SnippetTarget, api } from "../lib/api";
import { hostColor } from "../lib/colors";
import { hostTarget } from "../lib/format";
import { type MenuAction, type MenuEntry, SEPARATOR } from "../lib/contextMenu";
import { locale, t } from "../lib/i18n";
import { onThisMachine, useOs } from "../lib/platform";
import { type SortKeys, type SortOrder, sortRows, useTableSort } from "../lib/sort";
import { cancelPendingRun, confirmPendingRun, startSnippet, targetFor, usePendingRun } from "../lib/snippetRun";
import { focusedPane, mutate, useStore } from "../lib/store";
import { fieldsFor, hasRecipe, initialValues, MAX_PARAMETERS, MAX_RECIPE_HOSTS, MAX_VALUE_BYTES, parameterNames, preparedScripts, validValue, type SnippetValues } from "../lib/snippetParameters";
import { ParameterDefinitions, RecipeSteps, SavedRecipeResult } from "./SnippetPlanFields";
import { chosenHosts, hostsInOrder, lastRunCell, lastRunLine, runLabel, runPlan, runsOn, toggleHost } from "./snippets";

const COLUMNS = {
  name: { label: "snippets.columns.name", flex: "1.3 1 175px", min: 105 },
  command: { label: "snippets.columns.command", flex: "1.7 1 220px", min: 114 },
  runsOn: { label: "snippets.columns.runsOn", width: 140 },
  lastRun: { label: "snippets.columns.lastRun", width: 126, align: "right" },
} satisfies Record<string, Column>;

type SnippetColumn = keyof typeof COLUMNS;
const SORTABLE: SnippetColumn[] = ["name", "command", "runsOn", "lastRun"];
/** Snippets are listed by name until a header is clicked. */
const BY_NAME: SortOrder<SnippetColumn> = { column: "name", direction: "ascending" };

/**
 * What can be done with a snippet: the inspector, the keys of the list, the
 * − under it and the context menu all take their actions from here.
 */
export function snippetActions(
  snippet: Snippet,
  hosts: Host[],
  does: { run(snippet: Snippet): void; edit(snippet: Snippet): void; duplicate(snippet: Snippet): void; remove(snippet: Snippet): void },
): Record<"run" | "edit" | "duplicate" | "remove", MenuAction> {
  return {
    run: { id: "run", label: runLabel(snippet, hosts), keys: "↵", run: () => does.run(snippet) },
    edit: { id: "edit", label: t("common.editEllipsis"), run: () => does.edit(snippet) },
    duplicate: { id: "duplicate", label: t("snippets.duplicate"), run: () => does.duplicate(snippet) },
    remove: { id: "remove", label: t("common.deleteEllipsis"), danger: true, run: () => does.remove(snippet) },
  };
}

/** The context menu of a snippet. */
export function snippetMenu(actions: ReturnType<typeof snippetActions>): MenuEntry[] {
  return [actions.run, SEPARATOR, actions.edit, actions.duplicate, SEPARATOR, actions.remove];
}

export function SnippetsView() {
  const snippets = useStore((s) => s.vault.snippets);
  const hosts = useStore((s) => s.vault.hosts);
  const query = useStore((s) => s.query);
  const inspector = useInspector();
  const activity = useActivity();
  const { t } = useTranslation();

  const [selected, setSelected] = useState<string | null>(null);
  // A copy carries the snippet it was made from.
  const [editing, setEditing] = useState<Snippet | { copyOf: Snippet } | "new" | null>(null);
  const [deleting, setDeleting] = useState<Snippet | null>(null);
  const [picking, setPicking] = useState<Snippet | null>(null);

  const sort = useTableSort("snippets", COLUMNS, SORTABLE, BY_NAME);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const keys: SortKeys<SnippetColumn, Snippet> = {
      name: (s) => s.name,
      command: (s) => s.script.trim().split("\n", 1)[0],
      runsOn: (s) => {
        const where = runsOn(s, hosts);
        return where.kind === "current" ? [0] : where.kind === "host" ? [1, where.host.label] : where.kind === "hosts" ? [2, where.count] : null;
      },
      lastRun: (s) => s.lastRunAt,
    };
    const found = snippets.filter((s) => !needle || s.name.toLowerCase().includes(needle) || s.script.toLowerCase().includes(needle));
    return sortRows(found, sort.order, keys, BY_NAME);
    // `t` changes with the language, and so does the order of words.
  }, [snippets, hosts, query, sort.order, t]);
  const ids = shown.map((s) => s.id);
  const snippet = shown.find((s) => s.id === selected) ?? null;

  useEffect(() => {
    if (selected && !ids.includes(selected)) setSelected(null);
  }, [selected, ids]);

  const byId = (id: string) => snippets.find((s) => s.id === id) ?? null;
  const menu = useContextMenu();

  const start = (target: Snippet | null) => {
    if (!target) return;
    const plan = runPlan(target, hosts);
    if (plan.kind === "pick") setPicking(target);
    // Chosen hosts: the command runs on all of them at once, in a run tab.
    else if (plan.kind === "hosts") startSnippet(target, { kind: "exec", hosts: plan.hosts });
    else setEditing(target);
  };
  const actionsOf = (target: Snippet) =>
    snippetActions(target, hosts, { run: start, edit: setEditing, duplicate: (copyOf) => setEditing({ copyOf }), remove: setDeleting });
  const actions = snippet ? actionsOf(snippet) : null;

  return (
    <>
      <Title>{t("snippets.title")}</Title>
      <TitleTools>
        <Button icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setEditing("new")}>
          {t("snippets.newSnippet")}
        </Button>
        <ToolButton label={inspector.open ? t("common.hideDetails") : t("common.showDetails")} pressed={inspector.open} onClick={inspector.toggle}>
          <PanelRight size={16} />
        </ToolButton>
        <SearchField placeholder={t("snippets.search")} />
      </TitleTools>

      <Panes>
        <main className="flex min-w-0 flex-1 flex-col">
          <List
            label={t("snippets.title")}
            ids={ids}
            selected={selected}
            onSelect={setSelected}
            onActivate={(id) => {
              const target = byId(id);
              if (target) actionsOf(target).run.run();
            }}
            onDelete={(id) => {
              const target = byId(id);
              if (target) actionsOf(target).remove.run();
            }}
            onMenu={(id, at, keyboard) => {
              const target = byId(id);
              if (target) menu.open(target.name, at, snippetMenu(actionsOf(target)), keyboard);
            }}
            table="snippets"
            columns={Object.values(COLUMNS)}
            sort={sort}
            focusOnMount
            empty={
              snippets.length === 0 ? (
                <EmptyState
                  title={t("snippets.empty.title")}
                  actions={
                    <Button kind="primary" size="lg" icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setEditing("new")}>
                      {t("snippets.newSnippet")}
                    </Button>
                  }
                >
                  {t("snippets.empty.text")}
                </EmptyState>
              ) : shown.length === 0 ? (
                <ListNote>{t("snippets.noMatch", { query: query.trim() })}</ListNote>
              ) : undefined
            }
          >
            {shown.map((s, index) => (
              <Row
                key={s.id}
                id={s.id}
                selected={s.id === selected}
                alt={index % 2 === 1}
                onSelect={() => setSelected(s.id)}
                onActivate={() => start(s)}
              >
                <Cell column={COLUMNS.name} title={s.name} row>
                  <span data-clip className="truncate font-medium">{s.name}</span>
                  {s.askBeforeRunning && <Tag>{t("snippets.asksFirst")}</Tag>}
                </Cell>
                <Cell column={COLUMNS.command} clip title={s.script.trim()} className="r2 font-mono text-[12px]">
                  {s.script.trim().split("\n", 1)[0]}
                </Cell>
                <RunsOnCell snippet={s} hosts={hosts} />
                <Cell column={COLUMNS.lastRun} className="r3">
                  {lastRunCell(s)}
                </Cell>
              </Row>
            ))}
          </List>
          <PaneFooter>
            <AddRemove
              addLabel={t("snippets.addLabel")}
              removeLabel={t("snippets.removeLabel")}
              onAdd={() => setEditing("new")}
              onRemove={actions?.remove.run}
            />
            <span className="flex-1" />
            <span>
              {snippet
                ? t("common.oneOfSelected", { count: shown.length })
                : shown.length === snippets.length
                  ? snippets.length === 0
                    ? t("snippets.none")
                    : t("snippets.count", { count: snippets.length })
                  : t("snippets.shownOf", { shown: shown.length, count: snippets.length })}
            </span>
          </PaneFooter>
        </main>

        {inspector.open && (
          <Inspector label={snippet ? t("common.detailsOf", { name: snippet.name }) : t("common.details")}>
            {snippet && actions ? (
              <SnippetDetails
                snippet={snippet}
                hosts={hosts}
                onRun={actions.run.run}
                onDuplicate={actions.duplicate.run}
                onEdit={actions.edit.run}
                onDelete={actions.remove.run}
              />
            ) : (
              <InspectorEmpty>{snippets.length === 0 ? t("snippets.appearsHere") : t("snippets.noneSelected")}</InspectorEmpty>
            )}
          </Inspector>
        )}
      </Panes>

      <StatusRow>
        <StatusBar
          left={[
            <StatusItem>
              {snippets.length === 0 ? t("snippets.none") : t("snippets.count", { count: snippets.length })}
            </StatusItem>,
            sessionsItem(activity.sessions),
          ]}
          right={[<VaultNote />]}
        />
      </StatusRow>

      {menu.element}
      {editing && (
        <SnippetSheet
          snippet={editing === "new" || "copyOf" in editing ? null : editing}
          template={editing !== "new" && "copyOf" in editing ? editing.copyOf : null}
          onSaved={(saved) => setSelected(saved.id)}
          onDelete={setDeleting}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && (
        <Confirm
          title={t("snippets.delete.title", { name: deleting.name })}
          confirm={t("snippets.delete.confirm")}
          onConfirm={() => mutate(() => api.snippetDelete(deleting.id))}
          onClose={() => setDeleting(null)}
        >
          {t("common.cannotBeUndone")}
        </Confirm>
      )}
      {picking && (
        <RunSheet
          snippet={picking}
          onRun={(host) => {
            setPicking(null);
            startSnippet(picking, host ? { kind: "hosts", hosts: [host] } : { kind: "local" });
          }}
          onClose={() => setPicking(null)}
        />
      )}
    </>
  );
}

function RunsOnCell({ snippet, hosts }: { snippet: Snippet; hosts: Host[] }) {
  const { t } = useTranslation();
  const where = runsOn(snippet, hosts);
  switch (where.kind) {
    case "current":
      return (
        <Cell column={COLUMNS.runsOn} className="r3 truncate">
          {t("snippets.runsOn.current")}
        </Cell>
      );
    case "host":
      return (
        <Cell column={COLUMNS.runsOn} row>
          <HostMark color={hostColor(where.host)} />
          <span className="truncate">{where.host.label}</span>
        </Cell>
      );
    case "hosts":
      return (
        <Cell column={COLUMNS.runsOn} className="truncate">
          {t("snippets.runsOn.hosts", { count: where.count })}
        </Cell>
      );
    case "none":
      return (
        <Cell column={COLUMNS.runsOn} className="r3 truncate">
          {t("snippets.runsOn.none")}
        </Cell>
      );
  }
}

export function SnippetDetails({
  snippet,
  hosts,
  onRun,
  onDuplicate,
  onEdit,
  onDelete,
}: {
  snippet: Snippet;
  hosts: Host[];
  onRun(): void;
  onDuplicate(): void;
  onEdit(): void;
  onDelete(): void;
}) {
  const { t } = useTranslation();
  const chosen = chosenHosts(snippet, hosts);
  return (
    <>
      <InspectorHead title={snippet.name} detail={lastRunLine(snippet, hosts)}>
        {/* A long label ("Выполнить на 6 хостах", a long host name) puts Duplicate on a line of its own rather than cutting where the run goes. */}
        <div className="flex min-w-0 flex-1 flex-wrap gap-2">
          <Button kind="primary" size="lg" className="max-w-full min-w-0 flex-[1_1_auto] [&>span]:truncate" keys="↵" onClick={onRun}>
            {runLabel(snippet, hosts)}
          </Button>
          <Button size="lg" className="flex-none" onClick={onDuplicate}>
            {t("snippets.duplicate")}
          </Button>
        </div>
      </InspectorHead>

      <InspectorSection title={t("snippets.command")}>
        <pre className="field field-mono selectable mx-3.5 mt-0.5 h-auto max-h-[320px] w-auto overflow-auto px-2.5 py-2 leading-[18px] whitespace-pre-wrap">
          {snippet.script.trim()}
        </pre>
        {snippet.plan?.steps.map((step, index) => (
          <div key={index} className="mx-3.5 my-2">
            <p className="mb-1 text-[12px] text-ink2">{t("snippetRecipe.step", { index: index + 2 })}</p>
            <pre className="field field-mono selectable h-auto max-h-40 w-full overflow-auto px-2.5 py-2 whitespace-pre-wrap">{step.script}</pre>
          </div>
        ))}
        {snippet.askBeforeRunning && <p className="mx-3.5 mt-2 text-[12px] leading-4 text-ink2">{t("snippets.asksBeforeRunning")}</p>}
      </InspectorSection>

      <InspectorSection title={t("snippets.runsOn.title")}>
        {snippet.runsOn === "currentTerminal" ? (
          <p className="mx-3.5 text-[12px] leading-4 text-ink2">{t("snippets.runsOn.currentText")}</p>
        ) : chosen.length === 0 ? (
          <p className="mx-3.5 text-[12px] leading-4 text-ink3">{t("snippets.runsOn.noneText")}</p>
        ) : (
          chosen.map((host) => (
            <div key={host.id} className="flex h-[22px] items-center gap-2 px-3.5 text-[12px]">
              <HostMark color={hostColor(host)} size={8} />
              <span className="flex-none font-medium">{host.label}</span>
              <span data-clip className="selectable min-w-0 flex-1 truncate text-right font-mono text-[11px] text-ink3">{hostTarget(host)}</span>
            </div>
          ))
        )}
      </InspectorSection>

      {!!snippet.recipeHistory?.length && <SavedRecipeResult key={snippet.id} history={snippet.recipeHistory} />}

      <div className="min-h-0 flex-1" />
      <PaneFooter className="min-h-[34px] flex-wrap gap-2 py-[5px]">
        <Button size="sm" onClick={onEdit}>
          {t("common.editEllipsis")}
        </Button>
        {/* At the right end, on the second line too when the buttons wrap (Russian). */}
        <Button size="sm" kind="danger" className="ml-auto" onClick={onDelete}>
          {t("common.deleteEllipsis")}
        </Button>
      </PaneFooter>
    </>
  );
}

/** Creating and editing a snippet. Also opened from a terminal's snippet list. */
export function SnippetSheet({
  snippet,
  template = null,
  onSaved,
  onDelete,
  onClose,
}: {
  snippet: Snippet | null;
  /** A new snippet starts as a copy of this one. */
  template?: Snippet | null;
  onSaved?(snippet: Snippet): void;
  /** Asks to delete the snippet; that is another sheet, so this one closes first. */
  onDelete?(snippet: Snippet): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const vault = useStore((s) => s.vault);
  const from = snippet ?? template;
  const [name, setName] = useState(snippet?.name ?? (template ? t("snippets.copyName", { name: template.name }) : ""));
  const [script, setScript] = useState(from?.script ?? "");
  const [parametersEnabled, setParametersEnabled] = useState(!from || !!Object.keys(from.plan?.parameters ?? {}).length);
  const [parameters, setParameters] = useState<Record<string, SnippetParameter>>(from?.plan?.parameters ?? {});
  const [steps, setSteps] = useState<RecipeStep[]>(from?.plan?.steps ?? []);
  const [ask, setAsk] = useState(from?.askBeforeRunning ?? false);
  const [target, setTarget] = useState<SnippetTarget>(from?.runsOn ?? "currentTerminal");
  const [hostIds, setHostIds] = useState(from?.hostIds ?? []);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const hosts = useMemo(() => hostsInOrder(vault.hosts, vault.groups), [vault.hosts, vault.groups]);
  // Hosts deleted since do not count, and are not sent back.
  const ticked = chosenHosts({ hostIds }, vault.hosts).map((host) => host.id);
  const noHosts = target === "chosenHosts" && ticked.length === 0;
  const names = parametersEnabled ? parameterNames([script, ...steps.map((step) => step.script)]) : [];
  const definitions = Object.fromEntries(names.map((name) => [
    name,
    Object.hasOwn(parameters, name) ? parameters[name] : { defaultValue: "", hint: "" },
  ]));
  const invalidParameters = names.length > MAX_PARAMETERS || names.some((name) =>
    name.length > 64 || !validValue(definitions[name].defaultValue) || !validValue(definitions[name].hint));
  const tooManyHosts = steps.length > 0 && ticked.length > MAX_RECIPE_HOSTS;
  const valid = name.trim() !== "" && script.trim() !== "" && !noHosts
    && !invalidParameters && !tooManyHosts && steps.every((step) => step.script.trim() !== "");


  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setRefusal(null);
    const saved = await mutate(
      () => api.snippetSave({ id: snippet?.id, name, script, runsOn: target, hostIds: ticked, askBeforeRunning: ask, ...(names.length || steps.length ? { plan: { parameters: definitions, steps } } : {}) }),
      setRefusal,
    );
    setSaving(false);
    if (!saved) return;
    onClose();
    onSaved?.(saved);
  };

  const title = snippet ? t("snippets.editTitle", { name: snippet.name }) : t("snippets.newSnippet");

  return (
    <Sheet label={title} refusal={refusal} onClose={onClose} onSubmit={save}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <FormRow label={t("snippets.name")} htmlFor="snippet-name">
          <TextField
            id="snippet-name"
            data-autofocus
            value={name}
            placeholder={t("snippets.namePlaceholder")}
            onChange={(event) => setName(event.target.value)}
          />
        </FormRow>
        <FormRow label={t("snippets.command")} htmlFor="snippet-script" top>
          <TextArea
            id="snippet-script"
            rows={6}
            value={script}
            placeholder="df -h"
            onChange={(event) => setScript(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void save();
              }
            }}
          />
          <Hint>{t("snippets.commandHint")}</Hint>
        </FormRow>
        <FormRow label="">
          <Checkbox label={t("snippetRecipe.recipe")} checked={steps.length > 0} onChange={(checked) => {
            setSteps(checked ? [{ script: "", requiresSuccess: true }] : []);
            if (checked) setTarget("chosenHosts");
          }} />
        </FormRow>
        {steps.length > 0 && <RecipeSteps steps={steps} onChange={setSteps} />}
        <FormRow label="">
          <Checkbox label={t("snippetRecipe.useParameters")} checked={parametersEnabled} onChange={setParametersEnabled} />
          {parametersEnabled && <Hint>{t("snippetRecipe.syntax", { syntax: "{{name}}" })}</Hint>}
        </FormRow>
        {names.length > 0 && <ParameterDefinitions names={names.slice(0, MAX_PARAMETERS)} fields={parameters}
          onChange={(name, field) => setParameters({ ...parameters, [name]: field })} />}
        {invalidParameters && <FormRow label=""><Refusal>{t("errors.snippetParametersInvalid")}</Refusal></FormRow>}
        <FormRow label="">
          <Checkbox label={t("snippets.askBeforeRunning")} checked={ask} onChange={setAsk} />
        </FormRow>
        <FormRow label={t("snippets.runsOn.title")}>
          {steps.length > 0 ? <Hint>{t("snippetRecipe.chosenHosts")}</Hint> : <Segmented<SnippetTarget>
            label={t("snippets.runsOn.where")}
            className="w-[260px]"
            value={target}
            onChange={setTarget}
            options={[
              { value: "currentTerminal", label: t("snippets.runsOn.current") },
              { value: "chosenHosts", label: t("snippets.runsOn.chosen") },
            ]}
          />}
        </FormRow>
        {target === "chosenHosts" ? (
          <FormRow label="" top>
            {hosts.length === 0 ? (
              <Hint>{t("snippets.run.nowhere")}</Hint>
            ) : (
              <>
                <div
                  role="group"
                  aria-label={t("snippets.runsOn.hostsLabel")}
                  className="field h-auto max-h-[148px] min-h-0 w-full overflow-y-auto px-0 py-0.5"
                >
                  {hosts.map((host) => (
                    <label key={host.id} className="flex h-6 items-center gap-2 px-2 text-[12px]">
                      <input
                        type="checkbox"
                        className="check"
                        aria-label={t("snippets.runsOn.runOn", { host: host.label })}
                        checked={ticked.includes(host.id)}
                        onChange={(event) => setHostIds(toggleHost(ticked, host.id, event.target.checked))}
                      />
                      <HostMark color={hostColor(host)} size={8} />
                      <span data-clip className="min-w-0 truncate font-medium">{host.label}</span>
                      <span data-clip className="min-w-0 flex-1 truncate text-right font-mono text-[11px] text-ink3">{hostTarget(host)}</span>
                    </label>
                  ))}
                </div>
                {tooManyHosts && <Hint>{t("errors.recipeLimits")}</Hint>}
                <Hint>{noHosts ? t("snippets.runsOn.pickOne") : t("snippets.runsOn.chosenHint", { count: ticked.length })}</Hint>
              </>
            )}
          </FormRow>
        ) : (
          <FormRow label="">
            <Hint>{t("snippets.runsOn.currentHint")}</Hint>
          </FormRow>
        )}
        {refusal && (
          <FormRow label="">
            <Refusal>{refusal}</Refusal>
          </FormRow>
        )}
      </SheetForm>
      <SheetFooter
        danger={
          snippet &&
          onDelete && (
            <Button
              kind="danger"
              size="lg"
              onClick={() => {
                onClose();
                onDelete(snippet);
              }}
            >
              {t("snippets.deleteEllipsis")}
            </Button>
          )
        }
      >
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

/**
 * The question of the run waiting in `usePendingRun`, wherever it was
 * started from. Drawn once for the window. What it says follows the store:
 * a session that closes turns Run off until it is open again, and hosts
 * deleted meanwhile drop out.
 */
export function PendingSnippetRun() {
  const pending = usePendingRun((s) => s.pending);
  const tabs = useStore((s) => s.tabs);
  const vault = useStore((s) => s.vault);
  const { t } = useTranslation();
  if (!pending) return null;
  // What is shown is what will run: the snippet as it is saved now.
  const saved = vault.snippets.find((s) => s.id === pending.snippet.id);
  const snippet = saved ?? pending.snippet;
  const target = targetFor(snippet, pending.target);

  let hosts: string[] | null = null;
  let blocked: string | null = null;
  if (target.kind === "session") {
    const tab = tabs.find((x) => x.id === target.tabId);
    if (pending.sessionOn) hosts = [pending.sessionOn];
    if (tab?.kind !== "terminal" || focusedPane(tab).status !== "open") blocked = t("terminal.snippets.notOpen");
  } else if (target.kind === "hosts" || target.kind === "exec") {
    const left = target.hosts.flatMap((host) => vault.hosts.find((h) => h.id === host.id) ?? []);
    hosts = (left.length > 0 ? left : target.hosts).map((host) => host.label);
    if (left.length === 0) blocked = t("snippets.ask.noHostsLeft");
  }
  if (!saved) blocked = t("snippets.ask.deleted");

  return (
    <RunQuestion
      key={`${snippet.id}:${snippet.updatedAt}`}
      snippet={snippet}
      hosts={hosts}
      blocked={blocked}
      text={target.kind === "exec" ? t("snippets.ask.textOnHosts") : undefined}
      onRun={confirmPendingRun}
      onClose={cancelPendingRun}
    />
  );
}

/**
 * The question before a snippet marked "Ask before running" runs: what will
 * be typed, and where. `hosts` are the labels of where it goes, `null` for a
 * shell on this machine. While `blocked` says why, it cannot run.
 */
export function RunQuestion({
  snippet,
  hosts,
  blocked,
  text,
  onRun,
  onClose,
}: {
  snippet: Snippet;
  hosts: string[] | null;
  blocked?: string | null;
  /** What the sheet says above the command; by default, that it will be typed into the shell. */
  text?: string;
  onRun(values?: SnippetValues): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [values, setValues] = useState(() => initialValues(snippet));
  const fields = fieldsFor(snippet);
  const configured = fields.length > 0 || hasRecipe(snippet);
  const scripts = configured ? preparedScripts(snippet, values) : [snippet.script];
  const title =
    hosts === null
      ? t("snippets.ask.titleLocal", { name: snippet.name })
      : hosts.length === 1
        ? t("snippets.ask.titleOnHost", { name: snippet.name, host: hosts[0] })
        : t("snippets.ask.titleOnHosts", { name: snippet.name, count: hosts.length });
  const run = () => {
    if (blocked || !scripts) return;
    if (configured) onRun(values);
    else onRun();
    onClose();
  };

  return (
    <Sheet label={title} width={560} onClose={onClose} onSubmit={run}>
      <SheetQuestion icon={<TriangleAlert size={30} className="text-warn" style={{ strokeWidth: 1.6 }} />} title={title}>
        <Para>{hasRecipe(snippet) ? t("snippetRecipe.runHelp") : text ?? t("snippets.ask.text")}</Para>
        {hosts && hosts.length > 1 && (
          <Para className="break-words">{new Intl.ListFormat(locale(), { type: "conjunction" }).format(hosts)}</Para>
        )}
      </SheetQuestion>
      <div className="min-h-0 overflow-y-auto pr-6 pb-5 pl-[68px]">
        {fields.map(({ name, hint, defaultValue }, index) => (
          <label key={name} className="mb-3 flex flex-col gap-1">
            <span className="break-all font-mono text-[12px]">{name}</span>
            <TextField data-autofocus={index === 0 ? true : undefined} value={values[name] ?? ""} placeholder={defaultValue}
              maxLength={MAX_VALUE_BYTES} autoComplete="off" onChange={(event) => setValues({ ...values, [name]: event.target.value })} />
            {hint && <Hint>{hint}</Hint>}
          </label>
        ))}
        {(scripts ?? [snippet.script, ...(snippet.plan?.steps.map((step) => step.script) ?? [])]).map((script, index) => (
          <div key={index} className={index > 0 ? "mt-2" : undefined}>
            {hasRecipe(snippet) && <p className="mb-1 text-[12px] text-ink2">{t("snippetRecipe.step", { index: index + 1 })}</p>}
            <pre aria-label={t("snippets.command")}
              className="selectable max-h-[240px] overflow-auto rounded-[5px] bg-well px-2.5 py-[7px] font-mono text-[12px] leading-[19px] break-all whitespace-pre-wrap shadow-[var(--sunk)]">
              {script.trim()}
            </pre>
          </div>
        ))}
      </div>
      <SheetFooter danger={blocked && <span className="text-[12px] leading-4 text-ink3">{blocked}</span>}>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={Boolean(blocked) || !scripts} data-autofocus={fields.length === 0 ? true : undefined}>
          {hosts && hosts.length > 1 ? t("snippets.runOnHosts", { count: hosts.length }) : t("snippets.run.run")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

const LOCAL = "__local__";

/** Picks where a snippet that runs in a terminal goes from here: a new session on a host, or a local shell. */
export function RunSheet({ snippet, onRun, onClose }: { snippet: Snippet; onRun(host: Host | null): void; onClose(): void }) {
  const hosts = useStore((s) => s.vault.hosts);
  const localTerminal = useStore((s) => s.info?.capabilities.localTerminal);
  const os = useOs();
  const { t } = useTranslation();

  const sorted = useMemo(() => [...hosts].sort((a, b) => a.label.localeCompare(b.label)), [hosts]);
  const ids = [...sorted.map((host) => host.id), ...(localTerminal ? [LOCAL] : [])];
  const [target, setTarget] = useState<string | null>(ids[0] ?? null);

  const run = (id: string | null = target) => {
    if (!id) return;
    const host = sorted.find((h) => h.id === id);
    if (id !== LOCAL && !host) return;
    onRun(host ?? null);
  };

  const title = t("snippets.run.title", { name: snippet.name });

  return (
    <Sheet label={title} width={480} onClose={onClose} onSubmit={() => run()}>
      <SheetTitle>{title}</SheetTitle>
      <div className="flex min-h-0 flex-col gap-2 px-6 pb-[18px]">
        <p className="text-[13px] leading-[18px] text-ink2">{t("snippets.run.text")}</p>
        <div
          role="listbox"
          aria-label={t("snippets.run.where")}
          tabIndex={0}
          data-autofocus
          className="list field h-auto max-h-[264px] min-h-0 cursor-default overflow-y-auto p-0"
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            const at = target ? ids.indexOf(target) : -1;
            const next = Math.max(0, Math.min(ids.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)));
            if (ids[next]) setTarget(ids[next]);
          }}
        >
          {sorted.map((host) => (
            <div
              key={host.id}
              role="option"
              aria-selected={host.id === target}
              className="tr !h-[26px]"
              onMouseDown={() => setTarget(host.id)}
              onDoubleClick={() => run(host.id)}
            >
              <span className="flex min-w-0 flex-1 items-center gap-[7px]">
                <HostMark color={hostColor(host)} />
                <span data-clip className="truncate font-medium">{host.label}</span>
              </span>
              <span className="r3 flex-none font-mono text-[11.5px]">{hostTarget(host)}</span>
            </div>
          ))}
          {localTerminal && (
            <div
              role="option"
              aria-selected={target === LOCAL}
              className="tr !h-[26px]"
              onMouseDown={() => setTarget(LOCAL)}
              onDoubleClick={() => run(LOCAL)}
            >
              <span className="flex min-w-0 flex-1 items-center gap-[7px]">
                <SquareTerminal size={13} className="r2 -mx-0.5" />
                <span className="truncate font-medium">{onThisMachine(os, { mac: t("snippets.run.thisMac"), windows: t("snippets.run.thisPc"), other: t("snippets.run.thisComputer") })}</span>
              </span>
              <span className="r3 flex-none text-[11.5px]">{t("snippets.run.localShell")}</span>
            </div>
          )}
        </div>
        {ids.length === 0 && <p className="text-[12px] leading-4 text-ink3">{t("snippets.run.nowhere")}</p>}
      </div>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!target}>
          {t("snippets.run.run")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
