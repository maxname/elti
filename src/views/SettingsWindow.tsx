// The Settings window: a row of sections under the title, and a form for the
// one in front. Every change applies at once, in every window, and is kept by
// the core beside the vault; there is no Save button.

import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { ArrowLeftRight, type LucideIcon, Lock, SlidersHorizontal, SquareTerminal } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button, Checkbox, Popup, Refusal, Segmented, TextField, cx } from "../components/ui";
import { type Settings, type VaultLocation, api, errorMessage } from "../lib/api";
import { useStore } from "../lib/store";
import { TERMINAL_COLOURS, type TerminalColours, fontsFor, terminalColours, terminalFont } from "../lib/terminalLook";

type Pane = "general" | "terminal" | "connections" | "vault";

const PANES: { id: Pane; label: string; icon: LucideIcon; macOnly?: boolean }[] = [
  // Everything in General is about the menu bar and the Dock, so far.
  { id: "general", label: "General", icon: SlidersHorizontal, macOnly: true },
  { id: "terminal", label: "Terminal", icon: SquareTerminal },
  { id: "connections", label: "Connections", icon: ArrowLeftRight },
  { id: "vault", label: "Vault", icon: Lock },
];

const PANE_KEY = "settings-pane";

function rememberedPane(): string | null {
  try {
    return localStorage.getItem(PANE_KEY);
  } catch {
    return null;
  }
}

export function SettingsWindow() {
  const info = useStore((s) => s.info);
  const notice = useStore((s) => s.notice);
  const [chosen, setPane] = useState<string | null>(rememberedPane);
  const [failure, setFailure] = useState<string | null>(null);
  const mac = info ? info.capabilities.os === "macos" : navigator.userAgent.includes("Mac");
  const panes = PANES.filter((p) => mac || !p.macOnly);
  // The section last looked at, or the first one.
  const pane = (panes.find((p) => p.id === chosen) ?? panes[0]).id;

  useEffect(() => {
    let cancelled = false;
    const stops: (() => void)[] = [];
    const keep = (listening: Promise<() => void>) => void listening.then((stop) => (cancelled ? stop() : stops.push(stop)));
    const store = useStore.getState();
    keep(listen<Settings>("settings-changed", (event) => useStore.getState().receiveSettings(event.payload)));
    // Cmd+W comes from the menu bar to every window; this one closes when it is in front.
    keep(listen<string>("menu", (event) => event.payload === "close-tab" && document.hasFocus() && void getCurrentWindow().close()));
    // The vault changes in the main window; what this one shows of it is read again on coming forward.
    keep(getCurrentWindow().onFocusChanged(({ payload: focused }) => focused && void useStore.getState().refreshVault()));

    void (async () => {
      try {
        const loaded = await api.appInfo();
        if (cancelled) return;
        if (loaded.vaultError) throw new Error(loaded.vaultError);
        store.setSettings(await api.settings());
        await store.refreshVault();
        store.setInfo(loaded);
      } catch (error) {
        if (!cancelled) setFailure(errorMessage(error));
      }
    })();
    return () => {
      cancelled = true;
      for (const stop of stops) stop();
    };
  }, []);

  // The window's title follows the section, as in the system's own settings windows.
  const label = PANES.find((p) => p.id === pane)?.label ?? "";
  useEffect(() => {
    void getCurrentWindow().setTitle(`${label} Settings`);
    try {
      localStorage.setItem(PANE_KEY, pane);
    } catch {
      // Not worth a word.
    }
  }, [pane, label]);

  // Esc does not close a settings window; Cmd+W (from the menu, above) and Ctrl+W do.
  useEffect(() => {
    if (mac) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.shiftKey && !event.altKey && event.code === "KeyW") {
        event.preventDefault();
        void getCurrentWindow().close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mac]);

  return (
    <div className="window flex h-full flex-col overflow-hidden">
      <div className="sand" />
      <header data-tauri-drag-region className="bar flex-none px-3 pb-2">
        {mac ? (
          <div data-tauri-drag-region className="flex h-[38px] items-center justify-center">
            <h1 className="pointer-events-none text-[13px] leading-4 font-semibold">{label} Settings</h1>
          </div>
        ) : (
          <div className="h-2" />
        )}
        <nav aria-label="Settings sections" data-tauri-drag-region className="flex flex-wrap justify-center gap-1">
          {panes.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-current={p.id === pane ? "page" : undefined}
              className={cx("settings-tab", p.id === pane && "settings-tab-on")}
              onClick={() => setPane(p.id)}
            >
              <p.icon size={20} style={{ strokeWidth: 1.6 }} />
              <span>{p.label}</span>
            </button>
          ))}
        </nav>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[660px] flex-col gap-[9px] px-6 pt-[22px] pb-6">
          {failure ? (
            <Refusal className="flex-none !basis-auto">The settings could not be read: {failure}</Refusal>
          ) : (
            info && (
              <>
                {pane === "general" && <GeneralPane />}
                {pane === "terminal" && <TerminalPane />}
                {pane === "connections" && <ConnectionsPane />}
                {pane === "vault" && <VaultPane />}
                {notice?.tone === "error" && <Refusal className="flex-none !basis-auto">{notice.text}</Refusal>}
              </>
            )
          )}
        </div>
      </main>
    </div>
  );
}

// ---- the form ------------------------------------------------------------------

/** One line of the form: what it is about on the right of the gutter, the controls after it. */
function Row({ label, htmlFor, children }: { label?: string; htmlFor?: string; children: ReactNode }) {
  const Label = htmlFor ? "label" : "span";
  return (
    <div className="flex items-start gap-3">
      <Label htmlFor={htmlFor} className="flex-[0_0_196px] text-right text-[13px] leading-6 text-ink2">
        {label}
      </Label>
      <div className="flex min-h-6 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">{children}</div>
    </div>
  );
}

function Rule() {
  return <div aria-hidden className="my-[5px] h-px flex-none bg-edge shadow-[0_1px_0_var(--color-hair)]" />;
}

function Words({ children, quiet }: { children: ReactNode; quiet?: boolean }) {
  return <span className={cx("text-[13px]", quiet && "text-ink2")}>{children}</span>;
}

function Note({ children }: { children: ReactNode }) {
  return <span className="basis-full text-[11px] leading-[15px] text-ink3">{children}</span>;
}

/**
 * A whole number. It is kept when the field is left or Return is pressed;
 * what the core brings into range shows up here as it is kept.
 */
function NumberField({
  id,
  value,
  label,
  width,
  grouped,
  disabled,
  onCommit,
}: {
  id?: string;
  value: number;
  label: string;
  width: number;
  /** A count, shown with its thousands set apart ("10,000"); a port is not. Typed either way. */
  grouped?: boolean;
  disabled?: boolean;
  onCommit(value: number): void;
}) {
  const shown = grouped ? value.toLocaleString("en-GB") : String(value);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const parsed = Number.parseInt(text.replace(/[\s,]/g, ""), 10);
    if (Number.isFinite(parsed) && parsed !== value) onCommit(parsed);
    else setText(shown);
  };
  return (
    <TextField
      id={id}
      inputMode="numeric"
      aria-label={label}
      disabled={disabled}
      className="text-right tnum"
      style={{ width }}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        if (event.key === "Escape") setText(shown);
      }}
    />
  );
}

function useSettings() {
  const settings = useStore((s) => s.settings);
  const save = useStore((s) => s.saveSettings);
  return {
    settings,
    general: (patch: Partial<Settings["general"]>) => void save((s) => ({ ...s, general: { ...s.general, ...patch } })),
    terminal: (patch: Partial<Settings["terminal"]>) => void save((s) => ({ ...s, terminal: { ...s.terminal, ...patch } })),
    connections: (patch: Partial<Settings["connections"]>) =>
      void save((s) => ({ ...s, connections: { ...s.connections, ...patch } })),
    newHost: (patch: Partial<Settings["newHost"]>) => void save((s) => ({ ...s, newHost: { ...s.newHost, ...patch } })),
  };
}

// ---- General --------------------------------------------------------------------

function GeneralPane() {
  const { settings, general } = useSettings();
  const g = settings.general;
  return (
    <>
      <Row label="Menu bar">
        <Checkbox label="Show the tunnels in the menu bar" checked={g.menuBar} onChange={(menuBar) => general({ menuBar })} />
      </Row>
      <Row>
        <Checkbox
          label="Keep the tunnels running after the window is closed"
          checked={g.keepRunning}
          onChange={(keepRunning) => general({ keepRunning })}
        />
        <Note>
          Closing the window then only hides it: tunnels and open sessions go on, and the Dock or the menu bar brings it back.
          Quitting Elti stops them.
        </Note>
      </Row>
    </>
  );
}

// ---- Terminal -------------------------------------------------------------------

function TerminalPane() {
  const { settings, terminal } = useSettings();
  const os = useStore((s) => s.info?.capabilities.os);
  const look = settings.terminal;
  const fonts = fontsFor(os);
  const fontKnown = fonts.some(([key]) => key === look.font);

  return (
    <>
      <Row label="Font" htmlFor="set-font">
        <Popup id="set-font" className="!w-[200px] flex-none" value={fontKnown ? look.font : "jetbrains-mono"} onChange={(e) => terminal({ font: e.target.value })}>
          {fonts.map(([key, font]) => (
            <option key={key} value={key}>
              {font.label}
            </option>
          ))}
        </Popup>
        <NumberField value={look.fontSize} label="Font size" width={44} onCommit={(fontSize) => terminal({ fontSize })} />
        <Words quiet>pt</Words>
      </Row>
      <Row label="Colours">
        <div role="radiogroup" aria-label="Colours" className="flex flex-wrap gap-3 pt-[3px] pl-[3px]">
          {Object.entries(TERMINAL_COLOURS).map(([key, colours]) => (
            <ColoursTile key={key} colours={colours} on={terminalColours(look.colours) === colours} onPick={() => terminal({ colours: key })} />
          ))}
        </div>
      </Row>
      <Row>
        <Sample settings={settings} />
      </Row>
      <Row label="Cursor">
        <Segmented
          label="Cursor shape"
          value={look.cursor}
          onChange={(cursor) => terminal({ cursor })}
          options={[
            { value: "block", label: "Block" },
            { value: "bar", label: "Bar" },
            { value: "underline", label: "Underline" },
          ]}
        />
        <Checkbox label="Blink" checked={look.cursorBlink} onChange={(cursorBlink) => terminal({ cursorBlink })} />
      </Row>
      <Rule />
      <Row label="Scrollback" htmlFor="set-scrollback">
        <NumberField id="set-scrollback" value={look.scrollback} label="Lines of scrollback" width={72} grouped onCommit={(scrollback) => terminal({ scrollback })} />
        <Words quiet>lines for each session</Words>
      </Row>
      {os === "macos" && (
        <Row label="Keyboard">
          <Checkbox label="Use Option as the Meta key" checked={look.optionIsMeta} onChange={(optionIsMeta) => terminal({ optionIsMeta })} />
          <Note>Option then sends Esc and the key, as shells and editors expect, instead of the character your keyboard layout puts there.</Note>
        </Row>
      )}
      <Row label="Pasting">
        <Checkbox
          label="Ask before pasting several lines"
          checked={look.askBeforeMultilinePaste}
          onChange={(askBeforeMultilinePaste) => terminal({ askBeforeMultilinePaste })}
        />
        <Note>Only where each line would run as it arrives. A shell that takes a paste as text is never asked about.</Note>
      </Row>
      <Row label="Selecting">
        <Checkbox label="Copy what I select" checked={look.copyOnSelect} onChange={(copyOnSelect) => terminal({ copyOnSelect })} />
      </Row>
    </>
  );
}

function ColoursTile({ colours, on, onPick }: { colours: TerminalColours; on: boolean; onPick(): void }) {
  const t = colours.theme;
  return (
    <button type="button" role="radio" aria-checked={on} className="group flex flex-none flex-col items-center gap-[5px]" onClick={onPick}>
      <span
        className={cx("flex h-[50px] w-24 flex-col justify-between rounded-[6px] px-[9px] pt-[7px] pb-2", on ? "colours-tile-on" : "colours-tile")}
        style={{ background: colours.swatch }}
      >
        <span className="text-left font-mono text-[12px] leading-[14px]" style={{ color: t.foreground }}>
          $ ssh
        </span>
        <span className="flex gap-1">
          {[t.green, t.yellow, t.blue, t.cyan, t.red].map((colour, index) => (
            <span key={index} className="block h-1.5 w-3 rounded-[1.5px]" style={{ background: colour }} />
          ))}
        </span>
      </span>
      <span className={cx("text-[11px] leading-[14px]", on ? "font-semibold text-ink" : "text-ink2")}>{colours.label}</span>
    </button>
  );
}

/** A few lines of output in the chosen face, size, colours and cursor. */
function Sample({ settings }: { settings: Settings }) {
  const look = settings.terminal;
  const colours = terminalColours(look.colours);
  const t = colours.theme;
  const prompt = (
    <>
      <b style={{ color: t.green }}>deploy@db-primary</b>:<b style={{ color: t.blue }}>~</b>${" "}
    </>
  );
  const cursor =
    look.cursor === "block" ? (
      <span className="inline-block h-[1.1em] w-[0.6em] translate-y-[0.15em]" style={{ background: t.cursor }} />
    ) : look.cursor === "bar" ? (
      <span className="inline-block h-[1.1em] w-[2px] translate-y-[0.15em]" style={{ background: t.cursor }} />
    ) : (
      <span className="inline-block h-[2px] w-[0.6em]" style={{ background: t.cursor }} />
    );
  return (
    <div
      role="img"
      aria-label="A sample of terminal text in the chosen font, size and colours"
      className="w-full overflow-hidden rounded-[6px] px-[11px] py-2 whitespace-pre shadow-(--sunk)"
      style={{
        background: colours.ground ?? colours.swatch,
        color: t.foreground,
        fontFamily: terminalFont(look.font).family,
        fontSize: look.fontSize,
        lineHeight: 1.45,
        fontVariantLigatures: "none",
      }}
    >
      <div>
        {prompt}systemctl is-active postgresql
      </div>
      <div style={{ color: t.green }}>active</div>
      <div>
        {prompt}ls -l /srv/orders
      </div>
      <div>
        lrwxrwxrwx  deploy  <b style={{ color: t.cyan }}>current</b> -&gt; releases/2026-11-28
      </div>
      <div>
        {prompt}
        {cursor}
      </div>
    </div>
  );
}

// ---- Connections ------------------------------------------------------------------

function ConnectionsPane() {
  const { settings, connections, newHost } = useSettings();
  const info = useStore((s) => s.info);
  const keys = useStore((s) => s.vault.keys);
  const c = settings.connections;
  const fresh = settings.newHost;
  const keyKnown = keys.some((k) => k.id === fresh.keyId);
  const computer = info?.capabilities.os === "macos" ? "Mac" : "computer";

  return (
    <>
      <Row label="Keep-alive">
        <Checkbox label="Ask the server for a reply every" checked={c.keepAlive} onChange={(keepAlive) => connections({ keepAlive })} />
        <NumberField value={c.keepAliveSeconds} label="Seconds between keep-alives" width={46} disabled={!c.keepAlive} onCommit={(keepAliveSeconds) => connections({ keepAliveSeconds })} />
        <Words>seconds</Words>
      </Row>
      <Row>
        <Words quiet={!c.keepAlive}>Call the connection lost after</Words>
        <NumberField value={c.keepAliveMax} label="Unanswered keep-alives" width={46} disabled={!c.keepAlive} onCommit={(keepAliveMax) => connections({ keepAliveMax })} />
        <Words quiet={!c.keepAlive}>{c.keepAliveMax === 1 ? "goes" : "go"} unanswered</Words>
      </Row>
      <Row label="When a connection is lost">
        <Checkbox label="Reconnect, up to" checked={c.reconnect} onChange={(reconnect) => connections({ reconnect })} />
        <NumberField value={c.reconnectAttempts} label="Reconnect attempts" width={46} disabled={!c.reconnect} onCommit={(reconnectAttempts) => connections({ reconnectAttempts })} />
        <Words>{c.reconnectAttempts === 1 ? "time" : "times"}</Words>
      </Row>
      <Row label="Connecting" htmlFor="set-timeout">
        <Words>Give up after</Words>
        <NumberField id="set-timeout" value={c.connectTimeoutSeconds} label="Seconds before giving up" width={46} onCommit={(connectTimeoutSeconds) => connections({ connectTimeoutSeconds })} />
        <Words>seconds without an answer</Words>
      </Row>
      <Rule />
      <Row label="User for a new host" htmlFor="set-user">
        <UserField value={fresh.user} onCommit={(user) => newHost({ user })} />
      </Row>
      <Row label="Port" htmlFor="set-port">
        <NumberField id="set-port" value={fresh.port} label="Port for a new host" width={58} onCommit={(port) => newHost({ port })} />
      </Row>
      <Row label="Key" htmlFor="set-key">
        <Popup id="set-key" className="!w-[220px] flex-none" value={keyKnown ? (fresh.keyId ?? "") : ""} onChange={(e) => newHost({ keyId: e.target.value || null })}>
          <option value="">None</option>
          {keys.map((key) => (
            <option key={key.id} value={key.id}>
              {key.name}
            </option>
          ))}
        </Popup>
      </Row>
      {info?.capabilities.sshAgent && (
        <>
          <Rule />
          <Row label="SSH agent">
            <Checkbox label={`Offer the keys held by the agent of this ${computer}`} checked={c.useAgent} onChange={(useAgent) => connections({ useAgent })} />
          </Row>
        </>
      )}
      <Row>
        <Note>The elti command line connects with these settings too.</Note>
      </Row>
    </>
  );
}

function UserField({ value, onCommit }: { value: string; onCommit(user: string): void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => text.trim() !== value && onCommit(text.trim());
  return (
    <TextField
      id="set-user"
      mono
      className="!w-[220px]"
      placeholder="Typed in for each host"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => event.key === "Enter" && commit()}
    />
  );
}

// ---- Vault --------------------------------------------------------------------------

const KEY_KEPT: Record<VaultLocation["keyKept"], string> = {
  keychain: "The key to the file is kept in Keychain.",
  credentialManager: "The key to the file is kept in Windows Credential Manager.",
  keyFile: "This is a development build: the key to the file is kept beside it, in master.key.",
};

function VaultPane() {
  const vault = useStore((s) => s.vault);
  const os = useStore((s) => s.info?.capabilities.os);
  const [location, setLocation] = useState<VaultLocation | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    api.vaultLocation().then(setLocation, (error) => setFailure(errorMessage(error)));
  }, []);

  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const contents = [
    count(vault.hosts.length, "host", "hosts"),
    count(vault.keys.length, "key", "keys"),
    count(vault.snippets.length, "snippet", "snippets"),
  ];

  return (
    <>
      <Row label="Vault file">
        {location && (
          <>
            <span className="selectable min-w-0 font-mono text-[12px] break-all">{location.file}</span>
            <Button
              size="sm"
              onClick={() => revealItemInDir(location.file).catch((error) => setFailure(errorMessage(error)))}
            >
              {os === "macos" ? "Show in Finder" : "Show in Explorer"}
            </Button>
            <Note>
              {contents[0]}, {contents[1]} and {contents[2]}, encrypted. {KEY_KEPT[location.keyKept]}
            </Note>
          </>
        )}
        {failure && <Refusal className="flex-none !basis-auto">{failure}</Refusal>}
      </Row>
    </>
  );
}
