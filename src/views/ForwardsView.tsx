// Port forwarding: the rules as a table, the selected rule and its route on the right.

import { Laptop, PanelRight, Plus, Server, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";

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
  TableHeader,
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
import { type ForwardKind, type ForwardStatus, type Host, type Id, type PortForward, api, errorMessage } from "../lib/api";
import { hostColor } from "../lib/colors";
import { hostTarget } from "../lib/format";
import { mutate, useStore } from "../lib/store";

const COLUMNS = {
  on: { label: "On", width: 52 },
  name: { label: "Name", flex: "1.25 1 150px", sorted: true },
  type: { label: "Type", width: 80 },
  listen: { label: "Listens on", flex: "1 1 126px" },
  through: { label: "Through", width: 124 },
  to: { label: "Forwards to", flex: "1 1 126px" },
  status: { label: "Status", width: 104 },
} satisfies Record<string, Column>;

const KIND: Record<ForwardKind, string> = { local: "Local", remote: "Remote", dynamic: "Dynamic" };
const STOPPED: ForwardStatus = { state: "stopped" };

const STATE = {
  stopped: { word: "Off", tone: "off", hollow: true, ink: "text-ink3" },
  starting: { word: "Starting", tone: "warn", hollow: true, ink: "text-warn" },
  active: { word: "Running", tone: "good", hollow: false, ink: "text-good" },
  failed: { word: "Failed", tone: "bad", hollow: false, ink: "text-bad" },
} as const;

function isOn(status: ForwardStatus): boolean {
  return status.state === "active" || status.state === "starting";
}

function bindOf(forward: PortForward): string {
  return `${forward.bindAddress}:${forward.bindPort}`;
}

function destinationOf(forward: PortForward): string {
  return `${forward.destHost}:${forward.destPort}`;
}

export function ForwardsView() {
  const vault = useStore((s) => s.vault);
  const statuses = useStore((s) => s.forwardStatus);
  const query = useStore((s) => s.query);
  const mac = useStore((s) => s.info?.capabilities.os === "macos");
  const inspector = useInspector();
  const setSection = useStore((s) => s.setSection);
  const notify = useStore((s) => s.notify);

  const [selected, setSelected] = useState<Id | null>(null);
  // A rule to edit, a new one, or a new one made from a copy of another.
  const [editing, setEditing] = useState<PortForward | "new" | { copyOf: PortForward } | null>(null);
  const [deleting, setDeleting] = useState<PortForward | null>(null);

  const rules = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return [...vault.forwards]
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((forward) => ({ forward, host: vault.hosts.find((h) => h.id === forward.hostId) }))
      .filter(
        ({ forward, host }) =>
          !needle ||
          [forward.label, bindOf(forward), destinationOf(forward), host?.label ?? ""].some((text) =>
            text.toLowerCase().includes(needle),
          ),
      );
  }, [vault, query]);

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
      notify(errorMessage(error), "error");
    }
  };

  const noHosts = vault.hosts.length === 0;
  const newRule = (
    <Button icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} disabled={noHosts} onClick={() => setEditing("new")}>
      New Rule
    </Button>
  );

  return (
    <>
      <Title>Port Forwarding</Title>
      <TitleTools>
        {newRule}
        <ToolButton label={inspector.open ? "Hide details" : "Show details"} pressed={inspector.open} onClick={inspector.toggle}>
          <PanelRight size={16} />
        </ToolButton>
        <SearchField placeholder="Search rules" />
      </TitleTools>

      <Panes>
        <main className="flex min-w-0 flex-1 flex-col">
          <List
            label="Port forwarding rules"
            ids={ids}
            selected={selected}
            onSelect={setSelected}
            onActivate={(id) => {
              const rule = rules.find((r) => r.forward.id === id);
              if (rule?.host) void turn(rule.forward, !isOn(statusOf(id)));
            }}
            onDelete={(id) => setDeleting(vault.forwards.find((forward) => forward.id === id) ?? null)}
            header={<TableHeader columns={Object.values(COLUMNS)} />}
            minWidth={760}
            focusOnMount
            empty={
              total === 0 ? (
                <EmptyState
                  title="No forwarding rules yet"
                  actions={
                    noHosts ? (
                      <Button kind="primary" size="lg" onClick={() => setSection("hosts")}>
                        Show Hosts
                      </Button>
                    ) : (
                      <Button kind="primary" size="lg" icon={<Plus size={13} style={{ strokeWidth: 1.9 }} />} onClick={() => setEditing("new")}>
                        New Rule
                      </Button>
                    )
                  }
                >
                  {noHosts
                    ? "A rule tunnels a port through one of your hosts, so add a host first."
                    : "A rule tunnels a port through one of your hosts: reach a database behind a server, show a local site to someone outside, or browse through a SOCKS proxy."}
                </EmptyState>
              ) : rules.length === 0 ? (
                <ListNote>No rule matches “{query.trim()}”.</ListNote>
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
                    onActivate={() => host && void turn(forward, !isOn(status))}
                  >
                    <Cell column={COLUMNS.on} row>
                      <Switch
                        label={`${forward.label}: ${isOn(status) ? "stop" : "start"}`}
                        on={isOn(status)}
                        disabled={!host}
                        onChange={(on) => void turn(forward, on)}
                      />
                    </Cell>
                    <Cell column={COLUMNS.name} className="font-medium">
                      {forward.label}
                    </Cell>
                    <Cell column={COLUMNS.type} className="r2">
                      {KIND[forward.kind]}
                    </Cell>
                    <Cell column={COLUMNS.listen} className="r2 font-mono text-[12px]">
                      {bindOf(forward)}
                    </Cell>
                    {host ? (
                      <Cell column={COLUMNS.through} row>
                        <HostMark color={hostColor(host)} />
                        <span className="truncate">{host.label}</span>
                      </Cell>
                    ) : (
                      <Cell column={COLUMNS.through} className="text-bad">
                        Deleted host
                      </Cell>
                    )}
                    {forward.kind === "dynamic" ? (
                      <Cell column={COLUMNS.to} className="r2 text-[12px]">
                        Any address
                      </Cell>
                    ) : (
                      <Cell column={COLUMNS.to} className="r2 font-mono text-[12px]">
                        {destinationOf(forward)}
                      </Cell>
                    )}
                    <Cell column={COLUMNS.status} row className={cx("!gap-1.5", state.ink)}>
                      <Lamp tone={state.tone} hollow={state.hollow} />
                      <span>{state.word}</span>
                    </Cell>
                  </Row>
                  {status.state === "failed" && (
                    <div className={cx("flex min-h-[30px] flex-none items-center gap-2 pr-2.5 pb-1 pl-[62px] text-[12px] leading-4 text-bad", alt && "bg-alt")}>
                      <TriangleAlert size={13} style={{ strokeWidth: 2 }} />
                      <span role="alert" className="selectable min-w-0 flex-1 break-words">
                        {status.error}
                      </span>
                      <Button size="sm" disabled={!host} onClick={() => void turn(forward, true)}>
                        Try Again
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </List>
          <PaneFooter>
            <AddRemove
              addLabel="New rule"
              removeLabel="Delete rule"
              onAdd={noHosts ? undefined : () => setEditing("new")}
              onRemove={current ? () => setDeleting(current.forward) : undefined}
            />
            <span className="flex-1" />
            <span>{footerText(total, running, failed)}</span>
          </PaneFooter>
        </main>

        {inspector.open && (
          <Inspector label={current ? `The rule ${current.forward.label}` : "Details"}>
            {current ? (
              <RuleDetails
                forward={current.forward}
                host={current.host}
                status={statusOf(current.forward.id)}
                mac={mac}
                onTurn={(on) => void turn(current.forward, on)}
                onEdit={() => setEditing(current.forward)}
                onDuplicate={() => setEditing({ copyOf: current.forward })}
              />
            ) : (
              <InspectorEmpty>{total === 0 ? "The selected rule and its route appear here." : "No rule selected"}</InspectorEmpty>
            )}
          </Inspector>
        )}
      </Panes>

      <StatusRow>
        <StatusBar
          left={[
            <StatusItem>{total === 0 ? "No rules" : `${total} ${total === 1 ? "rule" : "rules"}`}</StatusItem>,
            running > 0 && (
              <StatusItem>
                <Lamp tone="good" />
                <span>{running} running</span>
              </StatusItem>
            ),
            failed > 0 && (
              <StatusItem className="text-bad">
                <Lamp tone="bad" />
                <span>{failed} failed</span>
              </StatusItem>
            ),
          ]}
          right={[<VaultNote />]}
        />
      </StatusRow>

      {editing && (
        <RuleSheet
          forward={editing === "new" || "copyOf" in editing ? null : editing}
          template={editing !== "new" && "copyOf" in editing ? editing.copyOf : null}
          mac={mac}
          onSaved={(saved) => setSelected(saved.id)}
          onDelete={setDeleting}
          onClose={() => setEditing(null)}
        />
      )}
      {deleting && (
        <Confirm
          title={`Delete “${deleting.label}”?`}
          confirm="Delete Rule"
          onConfirm={() => mutate(() => api.forwardDelete(deleting.id))}
          onClose={() => setDeleting(null)}
        >
          The tunnel is stopped if it is running.
        </Confirm>
      )}
    </>
  );
}

function footerText(total: number, running: number, failed: number): string {
  if (total === 0) return "No rules";
  const parts = [`${running} of ${total} running`];
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.join(", ");
}

// ---- inspector -------------------------------------------------------------

/** One stop on a tunnel's way. */
function Stop({ mark, name, value }: { mark: ReactNode; name: string; value?: string }) {
  return (
    <div className="flex h-[30px] items-center gap-2 rounded-[5px] bg-well px-2.5 text-[12px] shadow-(--sunk)">
      {mark}
      <span className="min-w-0 flex-none truncate font-medium">{name}</span>
      {value && (
        <span className="selectable min-w-0 flex-1 truncate text-right font-mono text-[11.5px] text-ink2" title={value}>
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

function RuleDetails({
  forward,
  host,
  status,
  mac,
  onTurn,
  onEdit,
  onDuplicate,
}: {
  forward: PortForward;
  host: Host | undefined;
  status: ForwardStatus;
  mac: boolean;
  onTurn(on: boolean): void;
  onEdit(): void;
  onDuplicate(): void;
}) {
  const state = STATE[status.state];
  const on = isOn(status);
  const live = status.state === "active";
  const here = mac ? "This Mac" : "This computer";
  const through = host?.label ?? "Deleted host";
  const laptop = <Laptop size={14} className="text-ink2" style={{ strokeWidth: 1.8 }} />;
  const server = <Server size={14} className="text-ink2" style={{ strokeWidth: 1.8 }} />;
  const hostMark = <HostMark color={host ? hostColor(host) : "var(--color-ink3)"} hollow={!host} />;
  const hostValue = host ? hostTarget(host) : undefined;

  return (
    <>
      <InspectorHead
        title={forward.label}
        detail={
          <span className={cx("flex items-center gap-1.5", state.ink)}>
            <Lamp tone={state.tone} hollow={state.hollow} />
            <span>{state.word}</span>
          </span>
        }
      >
        <Button kind={on ? "secondary" : "primary"} size="lg" className="flex-1" disabled={!host} onClick={() => onTurn(!on)}>
          {on ? "Stop" : status.state === "failed" ? "Try Again" : "Start"}
        </Button>
        <Button size="lg" onClick={onEdit}>
          Edit…
        </Button>
        <Button size="lg" onClick={onDuplicate}>
          Duplicate
        </Button>
      </InspectorHead>
      {/* Refusal is made for wrapping rows; in the inspector's column it keeps its own height. */}
      {status.state === "failed" && <Refusal className="flex-none !basis-auto px-3.5 pb-3">{status.error}</Refusal>}

      <InspectorSection title="Route">
        <div className="flex flex-col px-3.5">
          {forward.kind === "remote" ? (
            <>
              <Stop mark={hostMark} name={through} value={bindOf(forward)} />
              <Leg live={live}>Back through the SSH session</Leg>
              <Stop mark={laptop} name={here} />
              <Leg live={live}>Connects from {mac ? "this Mac" : "this computer"}</Leg>
              <Stop mark={server} name="Destination" value={destinationOf(forward)} />
            </>
          ) : (
            <>
              <Stop mark={laptop} name={here} value={bindOf(forward)} />
              <Leg live={live}>SSH session to {through}</Leg>
              <Stop mark={hostMark} name={through} value={hostValue} />
              <Leg live={live}>Connects from {through}</Leg>
              <Stop mark={server} name="Destination" value={forward.kind === "dynamic" ? "Any address" : destinationOf(forward)} />
            </>
          )}
        </div>
      </InspectorSection>

      <InspectorSection title="Rule">
        <Fact label="Type">{forward.kind === "dynamic" ? "Dynamic (SOCKS5 proxy)" : KIND[forward.kind]}</Fact>
        <Fact label="Listens on" mono>
          {bindOf(forward)}
        </Fact>
        <Fact label="Through" faint={!host}>
          {through}
        </Fact>
        {forward.kind === "dynamic" ? (
          <Fact label="Forwards to">Any address</Fact>
        ) : (
          <Fact label="Forwards to" mono>
            {destinationOf(forward)}
          </Fact>
        )}
        <Fact label="Starts">{forward.startOnLaunch ? "When Elti opens" : "When you start it"}</Fact>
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
  mac,
  onSaved,
  onDelete,
  onClose,
}: {
  forward: PortForward | null;
  /** For a new rule: the one it starts as a copy of. */
  template: PortForward | null;
  mac: boolean;
  onSaved(forward: PortForward): void;
  /** Asks to delete the rule; the question is another sheet, so this one closes first. */
  onDelete(forward: PortForward): void;
  onClose(): void;
}) {
  const hosts = useStore((s) => s.vault.hosts);

  const from = forward ?? template;
  const [label, setLabel] = useState(forward?.label ?? (template ? `${template.label} copy` : ""));
  const [kind, setKind] = useState<ForwardKind>(from?.kind ?? "local");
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

  const here = mac ? "this Mac" : "this computer";
  const host = hosts.find((h) => h.id === hostId)?.label ?? "the host";
  const bind = `${bindAddress.trim() || "127.0.0.1"}:${bindPort || "port"}`;
  const destination = `${destHost.trim() || "address"}:${destPort || "port"}`;
  const explanation = {
    local: `Connections to ${bind} on ${here} go through ${host} and come out at ${destination}, as ${host} sees it.`,
    remote: `Connections to ${bind} on ${host} come back through the tunnel to ${destination}, as ${here} sees it.`,
    dynamic: `A SOCKS5 proxy on ${bind} of ${here}. Whatever uses it reaches the network from ${host}.`,
  }[kind];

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

  const title = forward ? `Edit ${forward.label}` : "New Rule";

  return (
    <Sheet label={title} refusal={refusal} onClose={onClose} onSubmit={save}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <FormRow label="Name" htmlFor="rule-name">
          <TextField
            id="rule-name"
            data-autofocus={forward ? undefined : true}
            value={label}
            placeholder="Defaults to the ports"
            onChange={(event) => setLabel(event.target.value)}
          />
        </FormRow>
        <FormRow label="Type">
          <Segmented<ForwardKind>
            label="Type"
            value={kind}
            onChange={setKind}
            options={[
              { value: "local", label: "Local" },
              { value: "remote", label: "Remote" },
              { value: "dynamic", label: "Dynamic" },
            ]}
          />
        </FormRow>
        <FormRow label="Through" htmlFor="rule-host">
          <Popup id="rule-host" value={hostId} onChange={(event) => setHostId(event.target.value)}>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.label}
              </option>
            ))}
          </Popup>
        </FormRow>

        <SheetRule />

        <FormRow label="Listen on" htmlFor="rule-bind" top>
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
            Port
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
            {kind === "remote"
              ? `An address of ${host}. The server decides whether anything but 127.0.0.1 is allowed.`
              : `An address of ${here}.`}
          </Hint>
        </FormRow>
        {needsDestination && (
          <FormRow label="Forward to" htmlFor="rule-dest" top>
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
              Port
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
            <Hint>{kind === "local" ? `An address as ${host} sees it.` : `An address as ${here} sees it.`}</Hint>
          </FormRow>
        )}

        <div className="pl-[114px]">
          <Checkbox label="Start when Elti opens" checked={startOnLaunch} onChange={setStartOnLaunch} />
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
              Delete Rule…
            </Button>
          )
        }
      >
        <Button size="lg" keys="esc" onClick={onClose}>
          Cancel
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!valid || saving}>
          Save
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
