// Port forwarding: the rules as a table, the selected rule and its route on the right.

import { Laptop, PanelRight, Pencil, Plus, Server, ShipWheel, Trash2, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Panes, SearchField, StatusRow, Title, TitleTools, VaultNote } from "../components/chrome";
import {
  AddRemove,
  Cell,
  type Column,
  EmptyState,
  Fact,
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
  Lamp,
  Popup,
  Refusal,
  Segmented,
  Sheet,
  SheetFooter,
  SheetForm,
  SheetRule,
  SheetTitle,
  Switch,
  TextField,
  ToolButton,
  cx,
} from "../components/ui";
import { type ForwardKind, type ForwardStatus, type Host, type Id, type PortForward, api } from "../lib/api";
import { hostColor } from "../lib/colors";
import { formatDateTime, hostTarget } from "../lib/format";
import { type MenuAction, type MenuEntry, SEPARATOR } from "../lib/contextMenu";
import { clauses, locale, t } from "../lib/i18n";
import { useContextMenu } from "../components/ContextMenu";
import { type Os, onThisMachine, useOs } from "../lib/platform";
import { actionLabel, errorText, remedies } from "../lib/errors";
import { type SortKeys, type SortOrder, sortRows, useTableSort } from "../lib/sort";
import { mutate, notifyError, useStore } from "../lib/store";
import { PhoneEmpty, PhoneListPage, PhoneRow, swipeActions, usePhonePage } from "./phone/parts";
import { KubeForwardSheet } from "./KubeForwardSheet";

const COLUMNS = {
  on: { label: "forwards.columns.on", width: 52 },
  name: { label: "forwards.columns.name", flex: "1 1 124px", min: 96 },
  type: { label: "forwards.columns.type", width: 80, widths: { ru: 120 } },
  listen: { label: "forwards.columns.listen", flex: "1.8 1 146px", min: 100 },
  through: { label: "forwards.columns.through", flex: "0 1 90px", min: 72 },
  to: { label: "forwards.columns.to", flex: "1.8 1 146px", min: 100 },
  status: { label: "forwards.columns.status", width: 104 },
} satisfies Record<string, Column>;

const STOPPED: ForwardStatus = { state: "stopped" };

type ForwardColumn = keyof typeof COLUMNS;
// The switch is not a column to sort by: Status says the same in words.
const SORTABLE: ForwardColumn[] = ["name", "type", "listen", "through", "to", "status"];
/** Rules are listed by name until a header is clicked. */
const BY_NAME: SortOrder<ForwardColumn> = { column: "name", direction: "ascending" };
/** Running first, then those on their way, those that fell, those stopped. */
const STATE_RANK: Record<ForwardStatus["state"], number> = { active: 0, starting: 1, failed: 2, stopped: 3 };

const STATE = {
  stopped: { tone: "off", hollow: true, ink: "text-ink3" },
  starting: { tone: "warn", hollow: true, ink: "text-warn" },
  active: { tone: "good", hollow: false, ink: "text-good" },
  failed: { tone: "bad", hollow: false, ink: "text-bad" },
} as const;

/** "This Mac", "this PC" or "this computer" in the cases the sentences about a route need it. */
function place(os: Os) {
  const key = onThisMachine(os, { mac: "mac", windows: "pc", other: "computer" } as const);
  return {
    here: t(`forwards.place.${key}.here`),
    hereOf: t(`forwards.place.${key}.hereOf`),
    hereOn: t(`forwards.place.${key}.hereOn`),
  };
}

/** When a tunnel started: the time of day, with the date too when that was not today. */
function startedAt(since: number, now = Date.now()): string {
  const date = new Date(since);
  if (date.toDateString() !== new Date(now).toDateString()) return formatDateTime(since);
  return date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", hour12: false });
}

/** Longer than the pulse (600 ms in styles.css), so that it is never cut short. */
const PULSE_MS = 1000;

/**
 * The rules whose tunnel has just gone down by itself: running a moment ago,
 * failed now. Their lamps pulse once. Stopping a tunnel turns it off, never
 * failed, and a start that fails was asked for, so neither pulses; nor does a
 * failure that was already there when the screen opened.
 */
function useDrops(statuses: Record<Id, ForwardStatus>): ReadonlySet<Id> {
  const [seen, setSeen] = useState(statuses);
  const [drops, setDrops] = useState<ReadonlySet<Id>>(() => new Set());

  if (seen !== statuses) {
    setSeen(statuses);
    const next = new Set([...drops].filter((id) => statuses[id]?.state === "failed"));
    for (const [id, status] of Object.entries(statuses)) {
      if (status.state === "failed" && seen[id]?.state === "active") next.add(id);
    }
    if (next.size !== drops.size || [...next].some((id) => !drops.has(id))) setDrops(next);
  }

  // Once it has played the class goes, so that showing the lamp again does not replay it.
  useEffect(() => {
    if (drops.size === 0) return;
    const timer = window.setTimeout(() => setDrops(new Set()), PULSE_MS);
    return () => window.clearTimeout(timer);
  }, [drops]);

  return drops;
}

function isOn(status: ForwardStatus): boolean {
  return status.state === "active" || status.state === "starting";
}

/** Only the address may be shortened. Keep the port in its own, fixed-width run. */
export function forwardAddressParts(address: string, port?: number): [address: string, suffix: string] {
  if (port === undefined) return [address, ""];
  const host = address.includes(":") && !address.includes("/") && !address.startsWith("[") ? `[${address}]` : address;
  return [host, `:${port}`];
}

function bindOf(forward: PortForward): string {
  return forwardAddressParts(forward.bindAddress, forward.bindPort).join("");
}

function destinationOf(forward: PortForward): string {
  return forwardAddressParts(forward.destHost, forward.destPort).join("");
}

function ForwardAddressCell({ column, address, port }: { column: Column; address: string; port: number }) {
  const [host, suffix] = forwardAddressParts(address, port);
  return (
    <Cell column={column} clip title={host + suffix} className="r2 flex items-center font-mono text-[12px]">
      <span dir="rtl" className="min-w-0 truncate"><bdi dir="ltr">{host}</bdi></span>
      <span className="shrink-0">{suffix}</span>
    </Cell>
  );
}

export function ForwardsView() {
  const vault = useStore((s) => s.vault);
  const statuses = useStore((s) => s.forwardStatus);
  const query = useStore((s) => s.query);
  const os = useOs();
  const inspector = useInspector();
  const setSection = useStore((s) => s.setSection);
  const { t } = useTranslation();
  const drops = useDrops(statuses);
  const phone = usePhonePage();

  const [selected, setSelected] = useState<Id | null>(null);
  // A rule to edit, a new one, or a new one made from a copy of another.
  const [editing, setEditing] = useState<PortForward | "new" | { copyOf: PortForward } | null>(null);
  const [deleting, setDeleting] = useState<PortForward | null>(null);

  const sort = useTableSort("forwards", COLUMNS, SORTABLE, BY_NAME);
  const rules = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const keys: SortKeys<ForwardColumn, { forward: PortForward; host: Host | undefined }> = {
      name: ({ forward }) => forward.label,
      type: ({ forward }) => t(`forwards.kind.${forward.kind}`),
      listen: ({ forward }) => [forward.bindAddress, forward.bindPort],
      through: ({ forward, host }) => forward.kubernetes?.context ?? host?.label ?? null,
      to: ({ forward }) => (forward.kind === "dynamic" ? t("forwards.anyAddress") : [forward.destHost, forward.destPort]),
      status: ({ forward }) => STATE_RANK[(statuses[forward.id] ?? STOPPED).state],
    };
    const found = vault.forwards
      .map((forward) => ({ forward, host: vault.hosts.find((h) => h.id === forward.hostId) }))
      .filter(
        ({ forward, host }) =>
          !needle ||
          [forward.label, bindOf(forward), destinationOf(forward), forward.kubernetes?.context ?? host?.label ?? ""].some((text) =>
            text.toLowerCase().includes(needle),
          ),
      );
    return sortRows(found, sort.order, keys, BY_NAME);
    // `t` changes with the language, and so does the order of words.
  }, [vault, query, statuses, sort.order, t]);

  const ids = rules.map((rule) => rule.forward.id);
  const current = rules.find((rule) => rule.forward.id === selected) ?? null;
  const total = vault.forwards.length;
  const statusOf = (id: Id) => statuses[id] ?? STOPPED;
  const running = vault.forwards.filter((forward) => statusOf(forward.id).state === "active").length;
  const failed = vault.forwards.filter((forward) => statusOf(forward.id).state === "failed").length;

  useEffect(() => {
    if (selected && !ids.includes(selected)) setSelected(null);
  }, [selected, ids]);

  /** Switches a tunnel on or off. Why it would not start is said on its row. */
  const turn = async (forward: PortForward, on: boolean) => {
    try {
      if (on) await api.forwardStart(forward.id);
      else await api.forwardStop(forward.id);
    } catch (error) {
      notifyError(error, { tryAgain: () => void turn(forward, on), editRule: () => setEditing(forward) });
    }
  };

  const menu = useContextMenu();
  const actionsOf = (rule: { forward: PortForward; host: Host | undefined }) =>
    forwardActions(rule.forward, rule.host, statusOf(rule.forward.id), os, {
      turn: (forward, on) => void turn(forward, on),
      edit: setEditing,
      duplicate: (copyOf) => setEditing({ copyOf }),
      remove: setDeleting,
    });

  const noHosts = vault.hosts.length === 0;
  const newRule = (
    <Button icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} disabled={noHosts} onClick={() => setEditing("new")}>
      {t("forwards.newRule")}
    </Button>
  );

  const edited = editing && editing !== "new" ? ("copyOf" in editing ? editing.copyOf : editing) : null;
  const sheets = (
    <>
      {menu.element}
      {editing && edited?.kubernetes && !phone && (
        <KubeForwardSheet
          target={edited.kubernetes}
          forward={edited}
          copy={editing !== "new" && "copyOf" in editing}
          onSaved={(saved) => setSelected(saved.id)}
          onClose={() => setEditing(null)}
        />
      )}
      {editing && !edited?.kubernetes && (
        <RuleSheet
          forward={editing === "new" || "copyOf" in editing ? null : editing}
          template={editing !== "new" && "copyOf" in editing ? editing.copyOf : null}
          os={os}
          onSaved={(saved) => setSelected(saved.id)}
          onDelete={setDeleting}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && (
        <Confirm
          title={t("forwards.delete.title", { name: deleting.label })}
          confirm={t("forwards.delete.confirm")}
          onConfirm={() => mutate(() => api.forwardDelete(deleting.id))}
          onClose={() => setDeleting(null)}
        >
          {t("forwards.delete.text")}
        </Confirm>
      )}
    </>
  );

  if (phone) {
    return (
      <>
        <PhoneListPage
          page={phone}
          title={t("forwards.title")}
          action={noHosts ? undefined : { label: t("forwards.addLabel"), onClick: () => setEditing("new") }}
          search={total > 0 ? t("forwards.search") : undefined}
          detail={
            current && {
              title: current.forward.label,
              onBack: () => setSelected(null),
              content: (
                <RuleDetails
                  forward={current.forward}
                  host={current.host}
                  status={statusOf(current.forward.id)}
                  dropped={drops.has(current.forward.id)}
                  os={os}
                  onTurn={actionsOf(current).turn.run}
                  onEdit={actionsOf(current).edit.run}
                  onDuplicate={actionsOf(current).duplicate.run}
                />
              ),
            }
          }
        >
          {total === 0 ? (
            <PhoneEmpty
              title={t("forwards.empty.title")}
              action={
                noHosts ? undefined : (
                  <Button kind="primary" size="lg" onClick={() => setEditing("new")}>
                    {t("forwards.newRule")}
                  </Button>
                )
              }
            >
              {noHosts ? t("forwards.empty.noHosts") : t("forwards.empty.text")}
            </PhoneEmpty>
          ) : rules.length === 0 ? (
            <PhoneEmpty title={t("forwards.noMatch", { query: query.trim() })} />
          ) : (
            rules.map(({ forward, host }) => {
              const status = statusOf(forward.id);
              const state = STATE[status.state];
              return (
                <PhoneRow
                  key={forward.id}
                  title={forward.label}
                  detail={
                    status.state === "failed" ? (
                      <span className="text-bad">{errorText(status.error)}</span>
                    ) : forward.kind === "dynamic" ? (
                      `${bindOf(forward)} · ${t("forwards.anyAddress")}`
                    ) : (
                      `${bindOf(forward)} → ${destinationOf(forward)}`
                    )
                  }
                  trail={
                    <>
                      <span className={cx("sr-only", state.ink)}>{t(`forwards.state.${status.state}`)}</span>
                      <Switch
                        mobile={os === "android" ? "android" : "ios"}
                        label={isOn(status) ? t("forwards.switchStop", { label: forward.label }) : t("forwards.switchStart", { label: forward.label })}
                        on={isOn(status)}
                        disabled={!host}
                        onChange={(on) => void turn(forward, on)}
                      />
                    </>
                  }
                  more={{ label: t("forwards.theRule", { name: forward.label }), onClick: () => setSelected(forward.id), navigation: true }}
                  onLongPress={(at) => menu.open(forward.label, at, forwardMenu(actionsOf({ forward, host })))}
                  swipe={{
                    name: forward.label,
                    actions: swipeActions([
                      { action: actionsOf({ forward, host }).edit, icon: <Pencil aria-hidden size={20} />, label: t("phone.swipe.edit") },
                      { action: actionsOf({ forward, host }).remove, icon: <Trash2 aria-hidden size={20} />, label: t("phone.swipe.delete") },
                    ]),
                  }}
                />
              );
            })
          )}
        </PhoneListPage>
        {sheets}
      </>
    );
  }

  return (
    <>
      <Title>{t("forwards.title")}</Title>
      <TitleTools>
        {newRule}
        <ToolButton label={inspector.open ? t("common.hideDetails") : t("common.showDetails")} pressed={inspector.open} onClick={inspector.toggle}>
          <PanelRight size={16} />
        </ToolButton>
        <SearchField placeholder={t("forwards.search")} />
      </TitleTools>

      <Panes>
        <main className="flex min-w-0 flex-1 flex-col">
          <List
            label={t("forwards.listLabel")}
            ids={ids}
            selected={selected}
            onSelect={setSelected}
            onActivate={(id) => {
              const rule = rules.find((r) => r.forward.id === id);
              if (rule?.host) void turn(rule.forward, !isOn(statusOf(id)));
            }}
            onDelete={(id) => setDeleting(vault.forwards.find((forward) => forward.id === id) ?? null)}
            onMenu={(id, at, keyboard) => {
              const rule = rules.find((r) => r.forward.id === id);
              if (rule) menu.open(rule.forward.label, at, forwardMenu(actionsOf(rule)), keyboard);
            }}
            table="forwards"
            columns={Object.values(COLUMNS)}
            sort={sort}
            focusOnMount
            empty={
              total === 0 ? (
                <EmptyState
                  title={t("forwards.empty.title")}
                  actions={
                    noHosts ? (
                      <Button kind="primary" size="lg" onClick={() => setSection("hosts")}>
                        {t("forwards.empty.showHosts")}
                      </Button>
                    ) : (
                      <Button kind="primary" size="lg" icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setEditing("new")}>
                        {t("forwards.newRule")}
                      </Button>
                    )
                  }
                >
                  {noHosts ? t("forwards.empty.noHosts") : t("forwards.empty.text")}
                </EmptyState>
              ) : rules.length === 0 ? (
                <ListNote>{t("forwards.noMatch", { query: query.trim() })}</ListNote>
              ) : undefined
            }
          >
            {rules.map(({ forward, host }, index) => {
              const status = statusOf(forward.id);
              const state = STATE[status.state];
              const alt = index % 2 === 1;
              return (
                <div key={forward.id} className="contents">
                  <Row
                    id={forward.id}
                    selected={forward.id === selected}
                    alt={alt}
                    onSelect={() => setSelected(forward.id)}
                    onActivate={() => (host || forward.kubernetes) && void turn(forward, !isOn(status))}
                  >
                    <Cell column={COLUMNS.on} row>
                      <Switch
                        label={isOn(status) ? t("forwards.switchStop", { label: forward.label }) : t("forwards.switchStart", { label: forward.label })}
                        on={isOn(status)}
                        disabled={!host && !forward.kubernetes}
                        onChange={(on) => void turn(forward, on)}
                      />
                    </Cell>
                    <Cell column={COLUMNS.name} clip className="font-medium">
                      {forward.label}
                    </Cell>
                    <Cell column={COLUMNS.type} className="r2">
                      {t(`forwards.kind.${forward.kind}`)}
                    </Cell>
                    <ForwardAddressCell column={COLUMNS.listen} address={forward.bindAddress} port={forward.bindPort} />
                    {forward.kubernetes ? (
                      <Cell column={COLUMNS.through} row>
                        <ShipWheel size={12} className="shrink-0 text-ink2" />
                        <span data-clip className="truncate" title={forward.kubernetes.context}>{forward.kubernetes.context}</span>
                      </Cell>
                    ) : host ? (
                      <Cell column={COLUMNS.through} title={host.label} row>
                        <HostMark color={hostColor(host)} />
                        <span data-clip className="truncate">{host.label}</span>
                      </Cell>
                    ) : (
                      <Cell column={COLUMNS.through} className="text-bad">
                        {t("forwards.deletedHost")}
                      </Cell>
                    )}
                    {forward.kind === "dynamic" ? (
                      <Cell column={COLUMNS.to} className="r2 text-[12px]">
                        {t("forwards.anyAddress")}
                      </Cell>
                    ) : (
                      <ForwardAddressCell column={COLUMNS.to} address={forward.destHost} port={forward.destPort} />
                    )}
                    <Cell column={COLUMNS.status} row className={cx("!gap-1.5", state.ink, drops.has(forward.id) && "lamp-drop")}>
                      <Lamp tone={state.tone} hollow={state.hollow} />
                      <span>{t(`forwards.state.${status.state}`)}</span>
                    </Cell>
                  </Row>
                  {status.state === "failed" && (
                    <div className={cx("flex min-h-[30px] flex-none items-center gap-2 pr-2.5 pb-1 pl-[62px] text-[12px] leading-4 text-bad", alt && "bg-alt")}>
                      <TriangleAlert size={13} style={{ strokeWidth: 2 }} />
                      <span role="alert" className="selectable min-w-0 flex-1 break-words">
                        {errorText(status.error)}
                      </span>
                      <Button size="sm" disabled={!host} onClick={() => void turn(forward, true)}>
                        {t("common.tryAgain")}
                      </Button>
                      {/* A port in use or an address not here is fixed in the rule. */}
                      {remedies(status.error).includes("editRule") && (
                        <Button size="sm" onClick={() => setEditing(forward)}>
                          {actionLabel("editRule")}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </List>
          <PaneFooter>
            <AddRemove
              addLabel={t("forwards.addLabel")}
              removeLabel={t("forwards.removeLabel")}
              onAdd={noHosts ? undefined : () => setEditing("new")}
              onRemove={current ? actionsOf(current).remove.run : undefined}
            />
            <span className="flex-1" />
            <span>{footerText(total, running, failed)}</span>
          </PaneFooter>
        </main>

        {inspector.open && (
          <Inspector label={current ? t("forwards.theRule", { name: current.forward.label }) : t("common.details")}>
            {current ? (
              <RuleDetails
                forward={current.forward}
                host={current.host}
                status={statusOf(current.forward.id)}
                dropped={drops.has(current.forward.id)}
                os={os}
                onTurn={actionsOf(current).turn.run}
                onEdit={actionsOf(current).edit.run}
                onDuplicate={actionsOf(current).duplicate.run}
              />
            ) : (
              <InspectorEmpty>{total === 0 ? t("forwards.appearsHere") : t("forwards.noneSelected")}</InspectorEmpty>
            )}
          </Inspector>
        )}
      </Panes>

      <StatusRow>
        <StatusBar
          left={[
            <StatusItem>{total === 0 ? t("forwards.none") : t("forwards.count", { count: total })}</StatusItem>,
            running > 0 && (
              <StatusItem>
                <Lamp tone="good" />
                <span>{t("forwards.running", { count: running })}</span>
              </StatusItem>
            ),
            failed > 0 && (
              <StatusItem className="text-bad">
                <Lamp tone="bad" />
                <span>{t("forwards.failed", { count: failed })}</span>
              </StatusItem>
            ),
          ]}
          right={[<VaultNote />]}
        />
      </StatusRow>

      {sheets}
    </>
  );
}

function footerText(total: number, running: number, failed: number): string {
  if (total === 0) return t("forwards.none");
  const parts = [t("forwards.runningOf", { running, count: total })];
  if (failed > 0) parts.push(t("forwards.failed", { count: failed }));
  return clauses(parts);
}

// ---- inspector -------------------------------------------------------------

/** One stop on a tunnel's way. */
function Stop({ mark, name, value }: { mark: ReactNode; name: string; value?: string }) {
  return (
    <div className="flex h-[30px] items-center gap-2 rounded-[5px] bg-well px-2.5 text-[12px] shadow-(--sunk)">
      {mark}
      <span className="min-w-0 flex-none truncate font-medium">{name}</span>
      {value && (
        <span data-clip className="selectable min-w-0 flex-1 truncate text-right font-mono text-[11.5px] text-ink2" title={value}>
          {value}
        </span>
      )}
    </div>
  );
}

/** What carries the traffic from one stop to the next. The arrow is green while it flows. */
function Leg({ live, children }: { live: boolean; children: ReactNode }) {
  return (
    <div className="flex h-5 items-center gap-2.5 pl-[9px] text-[11px] text-ink3">
      <svg
        aria-hidden
        width="11"
        height="20"
        viewBox="0 0 11 20"
        fill="none"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={cx("flex-none", live ? "stroke-good" : "stroke-ink3")}
      >
        <path d="M5.5 1v17" />
        <path d="m2 14.5 3.5 3.5 3.5-3.5" />
      </svg>
      <span className="truncate">{children}</span>
    </div>
  );
}

/**
 * What can be done with a rule: the inspector, the − under the list and the
 * context menu all take their actions from here. A rule to a pod is started
 * and changed only on a computer, where kubectl is.
 */
export function forwardActions(
  forward: PortForward,
  host: Host | undefined,
  status: ForwardStatus,
  os: Os,
  does: { turn(forward: PortForward, on: boolean): void; edit(forward: PortForward): void; duplicate(forward: PortForward): void; remove(forward: PortForward): void },
): Record<"turn" | "edit" | "duplicate" | "remove", MenuAction> {
  const on = isOn(status);
  const desktop = os !== "android" && os !== "ios";
  const pod = forward.kubernetes;
  return {
    turn: {
      id: "turn",
      label: on ? t("forwards.stop") : status.state === "failed" ? t("common.tryAgain") : t("forwards.start"),
      keys: "↵",
      disabled: !host && !(desktop && pod),
      run: () => does.turn(forward, !on),
    },
    edit: { id: "edit", label: t("common.editEllipsis"), disabled: !!pod && !desktop, run: () => does.edit(forward) },
    duplicate: { id: "duplicate", label: t("forwards.duplicate"), disabled: !!pod && !desktop, run: () => does.duplicate(forward) },
    remove: { id: "remove", label: t("common.deleteEllipsis"), danger: true, run: () => does.remove(forward) },
  };
}

/** The context menu of a rule. */
export function forwardMenu(actions: ReturnType<typeof forwardActions>): MenuEntry[] {
  return [actions.turn, SEPARATOR, actions.edit, actions.duplicate, SEPARATOR, actions.remove];
}

function RuleDetails({
  forward,
  host,
  status,
  dropped,
  os,
  onTurn,
  onEdit,
  onDuplicate,
}: {
  forward: PortForward;
  host: Host | undefined;
  status: ForwardStatus;
  /** The tunnel has just gone down by itself: the lamp pulses once. */
  dropped: boolean;
  os: Os;
  onTurn(on: boolean): void;
  onEdit(): void;
  onDuplicate(): void;
}) {
  const { t } = useTranslation();
  const state = STATE[status.state];
  const on = isOn(status);
  const live = status.state === "active";
  const here = onThisMachine(os, { mac: t("forwards.thisMac"), windows: t("forwards.thisPc"), other: t("forwards.thisComputer") });
  const pod = forward.kubernetes;
  const desktop = os !== "android" && os !== "ios";
  const through = pod?.context ?? host?.label ?? t("forwards.deletedHost");
  const laptop = <Laptop size={14} className="text-ink2" style={{ strokeWidth: 1.8 }} />;
  const server = <Server size={14} className="text-ink2" style={{ strokeWidth: 1.8 }} />;
  const hostMark = <HostMark color={host ? hostColor(host) : "var(--color-ink3)"} hollow={!host} />;
  const hostValue = host ? hostTarget(host) : undefined;

  return (
    <>
      <InspectorHead
        title={forward.label}
        detail={
          <span className={cx("flex min-w-0 items-center gap-1.5", state.ink, dropped && "lamp-drop")}>
            <Lamp tone={state.tone} hollow={state.hollow} />
            <span>{t(`forwards.state.${status.state}`)}</span>
            {status.state === "active" && (
              <span className="truncate text-ink3">{t("forwards.since", { time: startedAt(status.since) })}</span>
            )}
          </span>
        }
      >
        <Button kind={on ? "secondary" : "primary"} size="lg" className="flex-1" disabled={!host && !(desktop && pod)} onClick={() => onTurn(!on)}>
          {on ? t("forwards.stop") : status.state === "failed" ? t("common.tryAgain") : t("forwards.start")}
        </Button>
        <Button size="lg" disabled={!!pod && !desktop} onClick={onEdit}>
          {t("common.editEllipsis")}
        </Button>
        <Button size="lg" disabled={!!pod && !desktop} onClick={onDuplicate}>
          {t("forwards.duplicate")}
        </Button>
      </InspectorHead>
      {/* Refusal is made for wrapping rows; in the inspector's column it keeps its own height. */}
      {status.state === "failed" && <Refusal className="flex-none !basis-auto px-3.5 pb-3">{errorText(status.error)}</Refusal>}

      <InspectorSection title={t("forwards.route.title")}>
        <div className="flex flex-col px-3.5">
          {pod ? (
            <>
              <Stop mark={laptop} name={here} value={bindOf(forward)} />
              <Leg live={live}>{t("kubernetes.forward.viaApi")}</Leg>
              <Stop mark={<ShipWheel size={14} />} name={through} />
              <Leg live={live}>{t("kubernetes.forward.podPort")}</Leg>
              <Stop mark={server} name={t("kubernetes.pod")} value={destinationOf(forward)} />
            </>
          ) : forward.kind === "remote" ? (
            <>
              <Stop mark={hostMark} name={through} value={bindOf(forward)} />
              <Leg live={live}>{t("forwards.route.back")}</Leg>
              <Stop mark={laptop} name={here} />
              <Leg live={live}>{t("forwards.route.connectsFrom", { from: place(os).hereOf })}</Leg>
              <Stop mark={server} name={t("forwards.route.destination")} value={destinationOf(forward)} />
            </>
          ) : (
            <>
              <Stop mark={laptop} name={here} value={bindOf(forward)} />
              <Leg live={live}>{t("forwards.route.sessionTo", { host: through })}</Leg>
              <Stop mark={hostMark} name={through} value={hostValue} />
              <Leg live={live}>{t("forwards.route.connectsFrom", { from: through })}</Leg>
              <Stop
                mark={server}
                name={t("forwards.route.destination")}
                value={forward.kind === "dynamic" ? t("forwards.anyAddress") : destinationOf(forward)}
              />
            </>
          )}
        </div>
      </InspectorSection>

      <InspectorSection title={t("forwards.rule.title")}>
        <Fact label={t("forwards.rule.type")}>{forward.kind === "dynamic" ? t("forwards.rule.dynamicSocks") : t(`forwards.kind.${forward.kind}`)}</Fact>
        <Fact label={t("forwards.rule.listensOn")} mono>
          {bindOf(forward)}
        </Fact>
        <Fact label={t("forwards.rule.through")} faint={!host && !pod}>
          {through}
        </Fact>
        {forward.kind === "dynamic" ? (
          <Fact label={t("forwards.rule.forwardsTo")}>{t("forwards.anyAddress")}</Fact>
        ) : (
          <Fact label={t("forwards.rule.forwardsTo")} mono>
            {destinationOf(forward)}
          </Fact>
        )}
        <Fact label={t("forwards.rule.starts")}>{forward.startOnLaunch ? t("forwards.rule.whenEltiOpens") : t("forwards.rule.whenYouStart")}</Fact>
      </InspectorSection>
    </>
  );
}

// ---- the rule sheet --------------------------------------------------------

function validPort(text: string): boolean {
  const port = Number(text);
  return text.trim() !== "" && Number.isInteger(port) && port >= 1 && port <= 65535;
}

function RuleSheet({
  forward,
  template,
  os,
  onSaved,
  onDelete,
  onClose,
}: {
  forward: PortForward | null;
  /** For a new rule: the one it starts as a copy of. */
  template: PortForward | null;
  os: Os;
  onSaved(forward: PortForward): void;
  /** Asks to delete the rule; the question is another sheet, so this one closes first. */
  onDelete(forward: PortForward): void;
  onClose(): void;
}) {
  const hosts = useStore((s) => s.vault.hosts);
  const { t } = useTranslation();

  const from = forward ?? template;
  const [label, setLabel] = useState(forward?.label ?? (template ? t("forwards.copyName", { name: template.label }) : ""));
  const [kind, setKind] = useState<Exclude<ForwardKind, "kubernetes">>(from?.kind === "kubernetes" ? "local" : from?.kind ?? "local");
  const [hostId, setHostId] = useState(from?.hostId ?? hosts[0]?.id ?? "");
  const [bindAddress, setBindAddress] = useState(from?.bindAddress ?? "127.0.0.1");
  const [bindPort, setBindPort] = useState(from ? String(from.bindPort) : "");
  const [destHost, setDestHost] = useState(from?.destHost || "127.0.0.1");
  const [destPort, setDestPort] = useState(from?.destPort ? String(from.destPort) : "");
  const [startOnLaunch, setStartOnLaunch] = useState(from?.startOnLaunch ?? false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const needsDestination = kind !== "dynamic";
  const valid =
    hosts.some((h) => h.id === hostId) &&
    validPort(bindPort) &&
    (!needsDestination || (destHost.trim() !== "" && validPort(destPort)));

  const host = hosts.find((h) => h.id === hostId)?.label ?? t("forwards.sheet.theHost");
  const port = t("forwards.sheet.portWord");
  const bind = `${bindAddress.trim() || "127.0.0.1"}:${bindPort || port}`;
  const destination = `${destHost.trim() || t("forwards.sheet.addressWord")}:${destPort || port}`;
  const values = { bind, host, destination, ...place(os) };
  const explanation = t(`forwards.sheet.explain.${kind}`, values);

  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setRefusal(null);
    const saved = await mutate(
      () =>
        api.forwardSave({
          id: forward?.id,
          label,
          hostId,
          kind,
          bindAddress: bindAddress.trim() || "127.0.0.1",
          bindPort: Number(bindPort),
          destHost: needsDestination ? destHost.trim() : "",
          destPort: needsDestination ? Number(destPort) : 0,
          startOnLaunch,
        }),
      setRefusal,
    );
    setSaving(false);
    if (!saved) return;
    onClose();
    onSaved(saved);
  };

  const title = forward ? t("forwards.sheet.editTitle", { name: forward.label }) : t("forwards.newRule");

  return (
    <Sheet label={title} refusal={refusal} onClose={onClose} onSubmit={save}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <FormRow label={t("forwards.sheet.name")} htmlFor="rule-name">
          <TextField
            id="rule-name"
            data-autofocus={forward ? undefined : true}
            value={label}
            placeholder={t("forwards.sheet.namePlaceholder")}
            onChange={(event) => setLabel(event.target.value)}
          />
        </FormRow>
        <FormRow label={t("forwards.sheet.type")}>
          <Segmented<Exclude<ForwardKind, "kubernetes">>
            label={t("forwards.sheet.type")}
            value={kind}
            onChange={setKind}
            options={[
              { value: "local", label: t("forwards.kind.local") },
              { value: "remote", label: t("forwards.kind.remote") },
              { value: "dynamic", label: t("forwards.kind.dynamic") },
            ]}
          />
        </FormRow>
        <FormRow label={t("forwards.sheet.through")} htmlFor="rule-host">
          <Popup id="rule-host" value={hostId} onChange={(event) => setHostId(event.target.value)}>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.label}
              </option>
            ))}
          </Popup>
        </FormRow>

        <SheetRule />

        <FormRow label={t("forwards.sheet.listenOn")} htmlFor="rule-bind" top>
          <TextField
            id="rule-bind"
            mono
            className="min-w-[160px] flex-1"
            style={{ width: "auto" }}
            value={bindAddress}
            placeholder="127.0.0.1"
            onChange={(event) => setBindAddress(event.target.value)}
          />
          <label htmlFor="rule-bind-port" className="text-[13px] text-ink2">
            {t("forwards.sheet.port")}
          </label>
          <TextField
            id="rule-bind-port"
            mono
            inputMode="numeric"
            style={{ width: 64 }}
            value={bindPort}
            placeholder={kind === "dynamic" ? "1080" : "8080"}
            aria-invalid={bindPort !== "" && !validPort(bindPort) ? true : undefined}
            onChange={(event) => setBindPort(event.target.value)}
          />
          <Hint>
            {kind === "remote" ? t("forwards.sheet.bindHintRemote", values) : t("forwards.sheet.bindHint", values)}
          </Hint>
        </FormRow>
        {needsDestination && (
          <FormRow label={t("forwards.sheet.forwardTo")} htmlFor="rule-dest" top>
            <TextField
              id="rule-dest"
              mono
              className="min-w-[160px] flex-1"
              style={{ width: "auto" }}
              value={destHost}
              placeholder="127.0.0.1"
              onChange={(event) => setDestHost(event.target.value)}
            />
            <label htmlFor="rule-dest-port" className="text-[13px] text-ink2">
              {t("forwards.sheet.port")}
            </label>
            <TextField
              id="rule-dest-port"
              mono
              inputMode="numeric"
              style={{ width: 64 }}
              value={destPort}
              placeholder="5432"
              aria-invalid={destPort !== "" && !validPort(destPort) ? true : undefined}
              onChange={(event) => setDestPort(event.target.value)}
            />
            <Hint>{kind === "local" ? t("forwards.sheet.destHintLocal", values) : t("forwards.sheet.destHintRemote", values)}</Hint>
          </FormRow>
        )}

        <div className="pl-[114px]">
          <Checkbox label={t("forwards.sheet.startOnLaunch")} checked={startOnLaunch} onChange={setStartOnLaunch} />
        </div>

        <SheetRule />

        <p className="pl-[114px] text-[12px] leading-4 text-ink2">{explanation}</p>
        <Refusal className="pl-[114px]">{refusal}</Refusal>
      </SheetForm>
      <SheetFooter
        danger={
          forward && (
            <Button
              kind="danger"
              size="lg"
              onClick={() => {
                onClose();
                onDelete(forward);
              }}
            >
              {t("forwards.sheet.deleteEllipsis")}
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
