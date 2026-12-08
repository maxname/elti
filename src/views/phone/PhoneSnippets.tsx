// Snippets on a phone: the list, a snippet on a page of its own with Run,
// and from a session the picker that types one into it. A long press on a
// row lists what can be done with the snippet; a swipe to the left shows
// Edit and Delete.

import { Pencil, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Confirm, Sheet, SheetFooter, SheetTitle, Tag } from "../../components/ui";
import { type Id, type Snippet, api } from "../../lib/api";
import { startSnippet } from "../../lib/snippetRun";
import { hasRecipe } from "../../lib/snippetParameters";
import { mutate, useStore } from "../../lib/store";
import { askTerminal } from "../../lib/terminalRequests";
import { useContextMenu } from "../../components/ContextMenu";
import { RunSheet, SnippetDetails, SnippetSheet, snippetActions, snippetMenu } from "../SnippetsView";
import { firstLine } from "../TerminalView";
import { runPlan } from "../snippets";
import { PhoneBody, PhoneEmpty, PhoneHead, PhoneNav, PhoneNavTitle, PhoneRow, PhoneSearch, matches, swipeActions } from "./parts";

/** The snippets that match `query`, by name. */
export function shownSnippets(snippets: readonly Snippet[], query: string): Snippet[] {
  const needle = query.trim().toLowerCase();
  return [...snippets].sort((a, b) => a.name.localeCompare(b.name)).filter((s) => matches(needle, s.name, s.script));
}

export function PhoneSnippets() {
  const snippets = useStore((s) => s.vault.snippets);
  const hosts = useStore((s) => s.vault.hosts);
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Id | null>(null);
  const [editing, setEditing] = useState<Snippet | { copyOf: Snippet } | "new" | null>(null);
  const [deleting, setDeleting] = useState<Snippet | null>(null);
  const [picking, setPicking] = useState<Snippet | null>(null);

  const shown = useMemo(() => shownSnippets(snippets, query), [snippets, query]);
  const snippet = snippets.find((s) => s.id === open) ?? null;

  const run = (target: Snippet) => {
    const plan = runPlan(target, hosts);
    if (plan.kind === "pick") setPicking(target);
    else if (plan.kind === "hosts") startSnippet(target, { kind: "exec", hosts: plan.hosts });
    else setEditing(target);
  };

  // The same actions as on a computer: the details page's buttons, and a long press on a row.
  const menu = useContextMenu();
  const actionsOf = (target: Snippet) =>
    snippetActions(target, hosts, { run, edit: setEditing, duplicate: (copyOf) => setEditing({ copyOf }), remove: setDeleting });

  const sheets = (
    <>
      {menu.element}
      {editing && (
        <SnippetSheet
          snippet={editing === "new" || "copyOf" in editing ? null : editing}
          template={editing !== "new" && "copyOf" in editing ? editing.copyOf : null}
          onSaved={(saved) => setOpen(saved.id)}
          onDelete={setDeleting}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && (
        <Confirm
          title={t("snippets.delete.title", { name: deleting.name })}
          confirm={t("snippets.delete.confirm")}
          onConfirm={() =>
            mutate(async () => {
              await api.snippetDelete(deleting.id);
              setOpen(null);
            })
          }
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

  if (snippet) {
    return (
      <>
        <PhoneNav back={t("phone.snippets")} onBack={() => setOpen(null)} title={<PhoneNavTitle>{snippet.name}</PhoneNavTitle>} />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <SnippetDetails
            snippet={snippet}
            hosts={hosts}
            onRun={actionsOf(snippet).run.run}
            onDuplicate={actionsOf(snippet).duplicate.run}
            onEdit={actionsOf(snippet).edit.run}
            onDelete={actionsOf(snippet).remove.run}
          />
        </div>
        {sheets}
      </>
    );
  }

  return (
    <>
      <PhoneHead title={t("snippets.title")} action={{ label: t("snippets.addLabel"), onClick: () => setEditing("new") }}>
        {snippets.length > 0 && <PhoneSearch value={query} label={t("snippets.search")} onChange={setQuery} />}
      </PhoneHead>
      <PhoneBody label={t("snippets.title")}>
        {snippets.length === 0 ? (
          <PhoneEmpty
            title={t("snippets.empty.title")}
            action={
              <Button kind="primary" size="lg" onClick={() => setEditing("new")}>
                {t("snippets.newSnippet")}
              </Button>
            }
          >
            {t("snippets.empty.text")}
          </PhoneEmpty>
        ) : shown.length === 0 ? (
          <PhoneEmpty title={t("snippets.noMatch", { query: query.trim() })} />
        ) : (
          shown.map((s) => (
            <PhoneRow
              key={s.id}
              title={s.name}
              detail={firstLine(s.script)}
              trail={s.askBeforeRunning ? <Tag>{t("snippets.asksFirst")}</Tag> : undefined}
              label={t("common.detailsOf", { name: s.name })}
              onClick={() => setOpen(s.id)}
              more={{ label: t("snippets.editTitle", { name: s.name }), onClick: actionsOf(s).edit.run }}
              onLongPress={(at) => menu.open(s.name, at, snippetMenu(actionsOf(s)))}
              swipe={{
                name: s.name,
                actions: swipeActions([
                  { action: actionsOf(s).edit, icon: <Pencil aria-hidden size={20} />, label: t("phone.swipe.edit") },
                  { action: actionsOf(s).remove, icon: <Trash2 aria-hidden size={20} />, label: t("phone.swipe.delete") },
                ]),
              }}
            />
          ))
        )}
      </PhoneBody>
      {sheets}
    </>
  );
}

/**
 * From a session: the snippets, to type one into it. A tap runs it (asking
 * first when the snippet says to); Paste types it without Return.
 */
export function PhoneSnippetPicker({ tabId, enabled, onClose }: { tabId: string; enabled: boolean; onClose(): void }) {
  const snippets = useStore((s) => s.vault.snippets);
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const shown = useMemo(() => shownSnippets(snippets, query), [snippets, query]);

  return (
    <Sheet label={t("snippets.title")} onClose={onClose}>
      <SheetTitle>{t("snippets.title")}</SheetTitle>
      {snippets.length > 0 && (
        <div className="flex-none px-4">
          <PhoneSearch value={query} label={t("terminal.snippets.filterLabel")} onChange={setQuery} />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {snippets.length === 0 ? (
          <PhoneEmpty title={t("snippets.empty.title")}>{t("terminal.snippets.empty")}</PhoneEmpty>
        ) : !enabled ? (
          <p className="phone-note">{t("terminal.snippets.notOpen")}</p>
        ) : shown.length === 0 ? (
          <PhoneEmpty title={t("snippets.noMatch", { query: query.trim() })} />
        ) : (
          <div role="list" aria-label={t("snippets.title")}>
            {shown.map((s) => (
              <div key={s.id} role="listitem" className="phone-row !pr-2">
                <button
                  type="button"
                  className="flex min-h-[44px] min-w-0 flex-1 flex-col justify-center text-left"
                  aria-label={t("phone.snippetList.run", { name: s.name })}
                  onClick={() => {
                    onClose();
                    startSnippet(s, { kind: "session", tabId });
                  }}
                >
                  <span className="phone-row-title">{s.name}</span>
                  <span className="phone-row-detail" data-clip>{firstLine(s.script)}</span>
                </button>
                <Button
                  size="sm"
                  disabled={hasRecipe(s)}
                  onClick={() => {
                    onClose();
                    askTerminal({ tabId, kind: "type", script: s.script, run: false });
                  }}
                >
                  {t("palette.paste")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
      <SheetFooter>
        <Button kind="primary" size="lg" type="submit" onClick={onClose}>
          {t("common.done")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
