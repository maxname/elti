// Snippets: commands saved once and run on any host.

import { PanelRight, Plus, SquareTerminal } from "lucide-react";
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
  TableHeader,
  useInspector,
} from "../components/panes";
import {
  Button,
  Confirm,
  FormRow,
  Hint,
  HostMark,
  Refusal,
  Sheet,
  SheetFooter,
  SheetForm,
  SheetTitle,
  TextArea,
  TextField,
  ToolButton,
} from "../components/ui";
import { type Id, type Snippet, api } from "../lib/api";
import { hostColor } from "../lib/colors";
import { hostTarget } from "../lib/format";
import { mutate, useStore } from "../lib/store";

const COLUMNS = {
  name: { label: "snippets.columns.name", flex: "1 1 200px", sorted: true },
  command: { label: "snippets.columns.command", flex: "2.2 1 280px" },
  lines: { label: "snippets.columns.lines", width: 70, align: "right" },
} satisfies Record<string, Column>;

function lineCount(script: string): number {
  return script.trim().split("\n").length;
}

export function SnippetsView() {
  const snippets = useStore((s) => s.vault.snippets);
  const query = useStore((s) => s.query);
  const inspector = useInspector();
  const activity = useActivity();
  const { t } = useTranslation();

  const [selected, setSelected] = useState<Id | null>(null);
  const [editing, setEditing] = useState<Snippet | "new" | null>(null);
  const [deleting, setDeleting] = useState<Snippet | null>(null);
  const [running, setRunning] = useState<Snippet | null>(null);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return [...snippets]
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter((s) => !needle || s.name.toLowerCase().includes(needle) || s.script.toLowerCase().includes(needle));
  }, [snippets, query]);
  const ids = shown.map((s) => s.id);
  const snippet = shown.find((s) => s.id === selected) ?? null;

  useEffect(() => {
    if (selected && !ids.includes(selected)) setSelected(null);
  }, [selected, ids]);

  const byId = (id: string) => snippets.find((s) => s.id === id) ?? null;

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
            onActivate={(id) => setRunning(byId(id))}
            onDelete={(id) => setDeleting(byId(id))}
            header={<TableHeader columns={Object.values(COLUMNS)} />}
            minWidth={520}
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
                onActivate={() => setRunning(s)}
              >
                <Cell column={COLUMNS.name} className="font-medium">
                  {s.name}
                </Cell>
                <Cell column={COLUMNS.command} className="r2 font-mono text-[12px]">
                  {s.script.trim().split("\n", 1)[0]}
                </Cell>
                <Cell column={COLUMNS.lines} className="r3">
                  {lineCount(s.script)}
                </Cell>
              </Row>
            ))}
          </List>
          <PaneFooter>
            <AddRemove
              addLabel={t("snippets.addLabel")}
              removeLabel={t("snippets.removeLabel")}
              onAdd={() => setEditing("new")}
              onRemove={snippet ? () => setDeleting(snippet) : undefined}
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
            {snippet ? (
              <>
                <InspectorHead
                  title={snippet.name}
                  detail={t("snippets.linesTyped", { count: lineCount(snippet.script) })}
                >
                  <Button kind="primary" size="lg" className="flex-1" keys="↵" onClick={() => setRunning(snippet)}>
                    {t("snippets.runEllipsis")}
                  </Button>
                  <Button size="lg" onClick={() => setEditing(snippet)}>
                    {t("common.editEllipsis")}
                  </Button>
                </InspectorHead>
                <InspectorSection title={t("snippets.command")}>
                  <pre className="field field-mono selectable mx-3.5 mt-0.5 h-auto max-h-[320px] w-auto overflow-auto px-2.5 py-2 leading-[18px] whitespace-pre-wrap">
                    {snippet.script.trim()}
                  </pre>
                </InspectorSection>
              </>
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

      {editing && (
        <SnippetSheet
          snippet={editing === "new" ? null : editing}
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
      {running && <RunSheet snippet={running} onClose={() => setRunning(null)} />}
    </>
  );
}

/** Creating and editing a snippet. Also opened from a terminal's snippet list. */
export function SnippetSheet({
  snippet,
  onSaved,
  onDelete,
  onClose,
}: {
  snippet: Snippet | null;
  onSaved?(snippet: Snippet): void;
  /** Asks to delete the snippet; that is another sheet, so this one closes first. */
  onDelete?(snippet: Snippet): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(snippet?.name ?? "");
  const [script, setScript] = useState(snippet?.script ?? "");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const valid = name.trim() !== "" && script.trim() !== "";

  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setRefusal(null);
    const saved = await mutate(() => api.snippetSave({ id: snippet?.id, name, script }), setRefusal);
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
            rows={8}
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
          <Refusal>{refusal}</Refusal>
        </FormRow>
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

const LOCAL = "__local__";

/** Picks where a snippet runs. It opens a new session there. */
function RunSheet({ snippet, onClose }: { snippet: Snippet; onClose(): void }) {
  const hosts = useStore((s) => s.vault.hosts);
  const localTerminal = useStore((s) => s.info?.capabilities.localTerminal);
  const mac = useStore((s) => s.info?.capabilities.os === "macos");
  const openTerminal = useStore((s) => s.openTerminal);
  const { t } = useTranslation();

  const sorted = useMemo(() => [...hosts].sort((a, b) => a.label.localeCompare(b.label)), [hosts]);
  const ids = [...sorted.map((host) => host.id), ...(localTerminal ? [LOCAL] : [])];
  const [target, setTarget] = useState<string | null>(ids[0] ?? null);

  const run = (id: string | null = target) => {
    if (!id) return;
    const host = sorted.find((h) => h.id === id);
    if (id !== LOCAL && !host) return;
    openTerminal(host ?? null, snippet.script);
    onClose();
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
                <span className="truncate font-medium">{host.label}</span>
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
                <span className="truncate font-medium">{mac ? t("snippets.run.thisMac") : t("snippets.run.thisComputer")}</span>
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
