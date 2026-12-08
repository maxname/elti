// The Settings window: a row of sections under the title, and a form for the
// one in front. Every change applies at once, in every window, and is kept by
// the core beside the vault; there is no Save button.

import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { ArrowLeftRight, type LucideIcon, Lock, RefreshCw, ShieldCheck, SlidersHorizontal, SquareTerminal, UserRound, UsersRound, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ThemeScope } from "./ThemeScope";
import { exportTheme, importThemes } from "../lib/themeFiles";
import { AssistantSettings } from "../components/terminal/Assistant";
import { WindowButtons, useSystemMenu } from "../components/chrome";
import { Button, Checkbox, Confirm, Lamp, Popup, Refusal, Segmented, TextField, cx } from "../components/ui";
import {
  ALL_OF_IT,
  type AgentForwardingSetting,
  type BellSetting,
  type EnvironmentList,
  type NewHostKeySetting,
  type Settings,
  type VaultLocation,
  type VaultLock,
  api,
  errorMessage,
  isCancelled,
} from "../lib/api";
import { errorText } from "../lib/errors";
import { formatNumber, tildePath } from "../lib/format";
import { type LanguageSetting, punctuation, t as translate } from "../lib/i18n";
import { currentOs, drawsWindowButtons, hasTray, isPhone, onThisMachine } from "../lib/platform";
import { applyLock, biometryOf, idleChoices, idleLabel, importLine, isLockShortcut, lockLine, lockMoment, unlock, useLock, watchUse } from "../lib/lock";
import { commandOf, runCommand, useCommands } from "../lib/commands";
import { isShortcut, shortcutText, whichShortcut } from "../lib/shortcuts";
import { useStore } from "../lib/store";
import { UI_SCALES, uiScale } from "../lib/uiScale";
import {
  MATCHING,
  MATCH_APPEARANCE,
  TERMINAL_COLOURS,
  type TerminalColours,
  fontsFor,
  isTerminalColours,
  importedColours,
  terminalColours,
  terminalFont,
  terminalGround,
} from "../lib/terminalLook";
import { type AppearanceSetting, useTheme } from "../lib/theme";
import { type LastCheck, type UpdatePhase, checkForUpdate, installUpdate, useUpdates } from "../lib/updates";
import { ACCOUNT } from "../lib/features";
import { TeamPane } from "./TeamPane";
import { AccountPane } from "./AccountPane";
import { ShortcutsSheet } from "./ShortcutsSheet";
import { SyncPane } from "./SyncPane";
import { ExportSheet, ImportSheet, PasswordSheet, UnlockSheet, pickExport } from "./VaultSheets";

type Pane = "general" | "terminal" | "connections" | "vault" | "sync" | "account" | "team";

const ALL_PANES: { id: Pane; icon: LucideIcon }[] = [
  { id: "general", icon: SlidersHorizontal },
  { id: "terminal", icon: SquareTerminal },
  { id: "connections", icon: ArrowLeftRight },
  { id: "vault", icon: Lock },
  { id: "sync", icon: RefreshCw },
  { id: "account", icon: UserRound },
  { id: "team", icon: UsersRound },
];

// Account and Team only in a build that has them (src/lib/features.ts).
const PANES = ALL_PANES.filter((p) => (p.id !== "account" && p.id !== "team") || ACCOUNT);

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
  const { t } = useTranslation();
  const os = currentOs(info);
  const mac = os === "macos";
  // On Windows the page draws the title bar, Close and the system menu included (window_chrome.rs).
  const frame = drawsWindowButtons(os);
  const menu = useSystemMenu(frame);
  // The section last looked at, or the first one.
  const pane = (PANES.find((p) => p.id === chosen) ?? PANES[0]).id;

  useEffect(() => {
    let cancelled = false;
    const stops: (() => void)[] = [];
    const keep = (listening: Promise<() => void>) => void listening.then((stop) => (cancelled ? stop() : stops.push(stop)));
    const store = useStore.getState();
    keep(listen<Settings>("settings-changed", (event) => useStore.getState().receiveSettings(event.payload)));
    // Cmd+W comes from the menu bar to every window; this one closes when it is in front.
    keep(listen<string>("menu", (event) => event.payload === "close-tab" && document.hasFocus() && void getCurrentWindow().close()));
    // A command of View or Help, sent here because this window is in front: it does what it can
    // (the size of the interface, the shortcuts, the links of Help).
    keep(
      listen<string>("menu", (event) => {
        const command = commandOf(event.payload);
        if (command) runCommand(command.id, "settings");
      }),
    );
    // The vault changes in the main window; what this one shows of it is read again on coming forward.
    keep(getCurrentWindow().onFocusChanged(({ payload: focused }) => focused && void useStore.getState().refreshVault()));
    keep(listen<VaultLock>("vault-lock", (event) => applyLock(event.payload, "settings")));
    keep(listen("vault-changed", () => void useStore.getState().refreshVault()));
    const stopWatching = watchUse();
    stops.push(stopWatching);

    void (async () => {
      try {
        const loaded = await api.appInfo();
        if (cancelled) return;
        if (loaded.vaultError) throw loaded.vaultError;
        store.setSettings(await api.settings());
        useLock.getState().setLock(await api.vaultLockStatus());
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
  const title = t("settings.windowTitle", { pane: t(`settings.panes.${pane}`) });
  useEffect(() => {
    void getCurrentWindow().setTitle(title);
    try {
      localStorage.setItem(PANE_KEY, pane);
    } catch {
      // Not worth a word.
    }
  }, [pane, title]);

  // Esc does not close a settings window; Cmd+W (from the menu, above) and Ctrl+W do.
  // Ctrl+Shift+L locks the vault, as ⌃⌘L does from the menu bar on a Mac.
  useEffect(() => {
    if (mac) return;
    const onKey = (event: KeyboardEvent) => {
      if (isLockShortcut(event, mac)) {
        event.preventDefault();
        void api.vaultLock().catch(() => undefined);
        return;
      }
      if (isShortcut(event, "closeSettings", mac)) {
        event.preventDefault();
        void getCurrentWindow().close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mac]);

  // The size of the interface from the keyboard here too: Ctrl+Shift with + − 0, and ⇧⌘ on a
  // Mac until the View menu is up and carries them.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const zoom = whichShortcut(event, ["zoomIn", "zoomOut", "zoomReset"], mac);
      if (zoom && runCommand(zoom, "settings")) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mac]);

  return (
    <div className="window flex h-full flex-col overflow-hidden">
      <div className="sand" />
      <header ref={menu.bar} data-tauri-drag-region className="bar flex-none pb-2" onContextMenu={menu.onContextMenu}>
        {mac ? (
          <div data-tauri-drag-region className="flex h-[38px] items-center justify-center px-3">
            <h1 className="pointer-events-none text-[13px] leading-4 font-semibold">{title}</h1>
          </div>
        ) : frame ? (
          // As the main window's bar: the title at the left, the window's own button at the right.
          <div data-tauri-drag-region className="flex h-10 items-center pl-3.5">
            <h1 className="pointer-events-none min-w-0 flex-1 truncate text-[13px] leading-4 font-semibold">{title}</h1>
            <WindowButtons closeOnly />
          </div>
        ) : (
          <div className="h-2" />
        )}
        <nav aria-label={t("settings.sections")} data-tauri-drag-region className="flex flex-wrap justify-center gap-1 px-3">
          {PANES.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-current={p.id === pane ? "page" : undefined}
              className={cx("settings-tab", p.id === pane && "settings-tab-on")}
              onClick={() => setPane(p.id)}
            >
              <p.icon size={20} style={{ strokeWidth: 1.6 }} />
              <span>{t(`settings.panes.${p.id}`)}</span>
            </button>
          ))}
        </nav>
      </header>

      {/* As in the mockups: the 24px margins are outside the 660px column, not inside it. */}
      <main className="min-h-0 flex-1 overflow-y-auto px-6">
        <div className="mx-auto flex w-full max-w-[660px] flex-col gap-[9px] pt-[22px] pb-6">
          {failure ? (
            <div className="flex flex-col items-start gap-2.5">
              <Refusal className="flex-none !basis-auto">{t("settings.notRead", { reason: failure })}</Refusal>
              <Button onClick={() => window.location.reload()}>{t("common.tryAgain")}</Button>
            </div>
          ) : (
            info && (
              <>
                {pane === "general" && <GeneralPane />}
                {pane === "terminal" && <TerminalPane />}
                {pane === "connections" && <ConnectionsPane />}
                {pane === "vault" && <VaultPane />}
                {pane === "sync" && <SyncPane />}
                {ACCOUNT && pane === "account" && <AccountPane />}
                {ACCOUNT && pane === "team" && <TeamPane />}
                {/* It stays until it is closed: no timer takes an error away. */}
                {notice?.tone === "error" && (
                  <div className="flex flex-none items-start gap-2">
                    <Refusal className="min-w-0 flex-1 !basis-auto">{notice.text}</Refusal>
                    <button type="button" aria-label={t("common.dismiss")} className="flex-none text-ink3 hover:text-ink" onClick={() => useStore.getState().dismissNotice(notice.id)}>
                      <X size={12} style={{ strokeWidth: 2 }} />
                    </button>
                  </div>
                )}
              </>
            )
          )}
        </div>
      </main>
      {/* Sheets are drawn here, over the whole window. */}
      <div id="overlay" className="pointer-events-none absolute inset-0 z-40" />
      <ShortcutsSheet />
    </div>
  );
}

// ---- the form ------------------------------------------------------------------

/** One line of the form: what it is about on the right of the gutter, the controls after it. */
export function Row({ label, htmlFor, children }: { label?: string; htmlFor?: string; children: ReactNode }) {
  const Label = htmlFor ? "label" : "span";
  return (
    <div className="form-row flex items-start gap-3">
      <Label htmlFor={htmlFor} className="form-label flex-[0_0_196px] text-right text-[13px] leading-6 whitespace-nowrap text-ink2">
        {label}
      </Label>
      <div className="flex min-h-6 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        {/* The first line is a form line, 24px tall, whatever is in it (as in the mockups). */}
        <span aria-hidden className="-mr-2 block h-6 w-0" />
        {children}
      </div>
    </div>
  );
}

export function Rule() {
  return <div aria-hidden className="my-[5px] h-px flex-none bg-edge shadow-[0_1px_0_var(--color-lit)]" />;
}

export function Words({ children, quiet }: { children: ReactNode; quiet?: boolean }) {
  return <span className={cx("text-[13px]", quiet && "text-ink2")}>{children}</span>;
}

export function Note({ children }: { children: ReactNode }) {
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
  const shown = grouped ? formatNumber(value) : String(value);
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
    vault: (patch: Partial<Settings["vault"]>) => void save((s) => ({ ...s, vault: { ...s.vault, ...patch } })),
  };
}

// ---- General --------------------------------------------------------------------

export function GeneralPane() {
  const { settings, general } = useSettings();
  const mac = useStore((s) => s.info?.capabilities.os === "macos");
  const os = useStore((s) => s.info?.capabilities.os);
  const localTerminal = useStore((s) => s.info?.capabilities.localTerminal ?? false);
  const { t } = useTranslation();
  const g = settings.general;
  // A login item is a desktop's.
  const desktop = os === "macos" || os === "windows" || os === "linux";
  return (
    <>
      <Row label={t("settings.general.appearance")}>
        <Segmented<AppearanceSetting>
          label={t("settings.general.appearance")}
          value={g.appearance}
          onChange={(appearance) => general({ appearance })}
          options={[
            { value: "system", label: t("settings.general.matchSystem") },
            { value: "dark", label: t("settings.general.dark") },
            { value: "light", label: t("settings.general.light") },
          ]}
        />
      </Row>
      <Row label={t("settings.general.language")}>
        <Segmented<LanguageSetting>
          label={t("settings.general.language")}
          value={g.language}
          onChange={(language) => general({ language })}
          options={[
            { value: "system", label: t("settings.general.system") },
            // Each language is named in itself, so that it can be found whatever is shown now.
            { value: "en", label: "English" },
            { value: "ru", label: "Русский" },
            { value: "zh-Hans", label: "简体中文" },
          ]}
        />
        <Note>{t("settings.general.languageNote")}</Note>
      </Row>
      {/* A phone follows the system's text size instead. */}
      {desktop && (
        <Row label={t("settings.general.uiScale")} htmlFor="set-ui-scale">
          <Popup id="set-ui-scale" className="!w-[96px] flex-none" value={String(uiScale(g.uiScale))} onChange={(e) => general({ uiScale: uiScale(Number(e.target.value)) })}>
            {UI_SCALES.map((percent) => (
              <option key={percent} value={percent}>
                {t("settings.general.uiScalePercent", { percent })}
              </option>
            ))}
          </Popup>
          <Note>
            {t("settings.general.uiScaleNote", {
              bigger: shortcutText("zoomIn", !!mac),
              smaller: shortcutText("zoomOut", !!mac),
              reset: shortcutText("zoomReset", !!mac),
            })}
          </Note>
        </Row>
      )}
      {/* The keys are a keyboard's. */}
      {desktop && (
        <Row label={t("settings.general.keyboard")}>
          <Button onClick={() => useCommands.getState().setShortcutsOpen(true)}>{t("settings.general.showShortcuts")}</Button>
        </Row>
      )}
      <Rule />
      <Row label={t("settings.general.whenStarts")} htmlFor="set-start">
        <Popup
          id="set-start"
          className="!w-[270px] flex-none"
          value={g.reopenTabs ? "tabs" : "hosts"}
          onChange={(e) => general({ reopenTabs: e.target.value === "tabs" })}
        >
          <option value="tabs">{t("settings.general.reopenTabs")}</option>
          <option value="hosts">{t("settings.general.showHosts")}</option>
        </Popup>
      </Row>
      {desktop && (
        <Row>
          <Checkbox label={t("settings.general.openAtLogin")} checked={g.openAtLogin} onChange={(openAtLogin) => general({ openAtLogin })} />
        </Row>
      )}
      {localTerminal && (
        <Row label={t("settings.general.newLocalTerminal")} htmlFor="set-shell">
          <ProfilePopup />
        </Row>
      )}
      {hasTray(os ?? "") && (
        <>
          <Rule />
          <Row label={mac ? t("settings.general.menuBar") : t("settings.general.trayWindows")}>
            <Checkbox
              label={mac ? t("settings.general.showTunnels") : t("settings.general.showTunnelsWindows")}
              checked={g.menuBar}
              onChange={(menuBar) => general({ menuBar })}
            />
          </Row>
          <Row>
            <Checkbox
              label={t("settings.general.keepRunning")}
              checked={g.keepRunning && (mac || g.menuBar)}
              disabled={!mac && !g.menuBar}
              onChange={(keepRunning) => general({ keepRunning })}
            />
            <Note>
              {mac
                ? t("settings.general.keepRunningNote")
                : g.menuBar
                  ? t(os === "linux" ? "settings.general.keepRunningNoteLinux" : "settings.general.keepRunningNoteWindows")
                  : t("settings.general.keepRunningNeedsTray")}
            </Note>
          </Row>
        </>
      )}
      <Rule />
      <Row label={t("settings.general.closing")}>
        <Checkbox
          label={t("settings.general.askBeforeClosingTab")}
          checked={g.askBeforeClosingTab}
          onChange={(askBeforeClosingTab) => general({ askBeforeClosingTab })}
        />
      </Row>
      <Row>
        <Checkbox
          label={t("settings.general.askBeforeQuitting")}
          checked={g.askBeforeQuitting}
          onChange={(askBeforeQuitting) => general({ askBeforeQuitting })}
        />
        {desktop && !hasTray(os ?? "") && <Note>{t("settings.general.closingQuitsNote")}</Note>}
      </Row>
      {/* Phones are updated by their stores. */}
      {desktop && (
        <>
          <Rule />
          <UpdatesRows checked={g.checkUpdates} onChange={(checkUpdates) => general({ checkUpdates })} />
        </>
      )}
    </>
  );
}

/**
 * The profile new local tabs open: the one Environments has for them, picked
 * here as well. Before the list comes, the popup waits; one that cannot be
 * listed (a locked vault) leaves it empty.
 */
function ProfilePopup() {
  const [list, setList] = useState<EnvironmentList | null>(null);
  const { t } = useTranslation();
  useEffect(() => {
    let cancelled = false;
    api.environments().then(
      (found) => cancelled || setList(found),
      () => cancelled || setList({ profiles: [], defaultProfile: null, checkedAt: 0, loginMissing: null, engines: [], lookingForContainers: false, containersCheckedAt: null, hosts: [], sweep: null }),
    );
    return () => {
      cancelled = true;
    };
  }, []);
  const choose = (id: string) => {
    setList((previous) => previous && { ...previous, defaultProfile: id });
    // The main window lists the profiles too (the + menu, ⌘T): it hears of the change.
    api.profileSetDefault(id).then(
      () => emit("environments-changed").catch(() => undefined),
      () => undefined,
    );
  };
  const profiles = (list?.profiles ?? []).filter((p) => !p.missing && (!p.hidden || p.id === list?.defaultProfile));
  return (
    <Popup
      id="set-shell"
      className="!w-[270px] flex-none"
      value={list?.defaultProfile ?? ""}
      disabled={list === null || profiles.length === 0}
      onChange={(e) => choose(e.target.value)}
    >
      {profiles.length === 0 && <option value="">{t("environments.none")}</option>}
      {profiles.map((profile) => (
        <option key={profile.id} value={profile.id}>
          {profile.name}
        </option>
      ))}
    </Popup>
  );
}

/** Updates, as in the mockup: the setting, then what the last check found and what can be done now. */
function UpdatesRows({ checked, onChange }: { checked: boolean; onChange(checked: boolean): void }) {
  const { t } = useTranslation();
  const current = useStore((s) => s.info?.version ?? "");
  const { phase, version, downloaded, total, error, last } = useUpdates();
  const busy = phase === "checking" || phase === "downloading" || phase === "installing";
  // A newer version found here, or by a check in the other window or an earlier run.
  const newer = phase === "available" || phase === "downloading" || phase === "installing" ? version : phase === "idle" ? (last?.newer ?? null) : null;
  return (
    <>
      <Row label={t("settings.general.updates")}>
        <Checkbox label={t("settings.general.checkUpdates")} checked={checked} onChange={onChange} />
      </Row>
      <Row>
        <span role="status" className="text-[13px] text-ink2">
          {updateLine({ phase, newer, current, downloaded, total, error, last })}
        </span>
        {newer && phase !== "downloading" && phase !== "installing" ? (
          <Button size="sm" kind="primary" onClick={() => void installUpdate()}>
            {t("settings.general.installRestart")}
          </Button>
        ) : (
          <Button size="sm" disabled={busy} onClick={() => void checkForUpdate()}>
            {t("settings.general.checkNow")}
          </Button>
        )}
      </Row>
    </>
  );
}

/** "Version 0.1.0 is the newest. Checked today at 09:12." and the other states of the line. */
export function updateLine({
  phase,
  newer,
  current,
  downloaded,
  total,
  error,
  last,
  now = Date.now(),
}: {
  phase: UpdatePhase;
  newer: string | null;
  current: string;
  downloaded: number;
  total: number;
  error: string | null;
  last: LastCheck | null;
  now?: number;
}): string {
  const checked = last ? ` ${translate("settings.general.checkedAt", { when: lockMoment(last.at, now) })}` : "";
  switch (phase) {
    case "checking":
      return translate("settings.general.checking");
    case "downloading":
      return total > 0
        ? translate("settings.general.downloadingPercent", { version: newer, percent: Math.min(100, Math.floor((downloaded / total) * 100)) })
        : translate("settings.general.downloading", { version: newer });
    case "installing":
      return translate("settings.general.installing", { version: newer });
    case "failed":
      return translate("settings.general.checkFailed", { reason: error ?? "" });
    default:
      if (newer) return translate("settings.general.available", { version: newer, current }) + checked;
      if (last) return translate("settings.general.newest", { version: current }) + checked;
      return translate("settings.general.notChecked", { version: current });
  }
}

// ---- Terminal -------------------------------------------------------------------

export function TerminalPane() {
  const [editingAssistant, setEditingAssistant] = useState(false);
  const { settings, terminal } = useSettings();
  const os = useStore((s) => s.info?.capabilities.os);
  const look = settings.terminal;
  const shows = look.tabShows ?? ALL_OF_IT;
  const fonts = fontsFor(os);
  const fontKnown = fonts.some(([key]) => key === look.font);
  const { t } = useTranslation();

  const [scope,setScope]=useState("");
  const [themeError,setThemeError]=useState("");
  const [busy,setBusy]=useState(false);
  const scheme=useTheme(s=>s.scheme);
  const selected=scope ? look.themeOverrides?.[scope] : look.colours;
  const preview=terminalColours(selected??look.colours,scheme,look.themes);
  const pick=(value:string)=>{
    if(!scope) {terminal({colours:value});return;}
    const themeOverrides={...look.themeOverrides};
    if(value)themeOverrides[scope]=value;else delete themeOverrides[scope];
    terminal({themeOverrides});
  };
  const loadThemes=async()=>{
    setThemeError("");setBusy(true);
    try {
      const input=await api.themePick();if(!input)return;
      const palettes=importThemes(input.name,input.text);
      const themes={...look.themes};
      if(Object.keys(themes).length+palettes.length>128)throw new Error("limit");
      for(const palette of palettes)themes[`custom:${crypto.randomUUID()}`]=palette;
      terminal({themes});
    } catch {setThemeError(t("settings.terminal.gallery.invalid"));} finally {setBusy(false);}
  };
  const saveTheme=async()=>{
    setThemeError("");setBusy(true);
    try {await api.themeExport(exportTheme(preview));}catch(error){setThemeError(errorText(error));}finally{setBusy(false);}
  };
  return (
    <>
      <Row label={t("settings.terminal.font")} htmlFor="set-font">
        <Popup id="set-font" className="!w-[200px] flex-none" value={fontKnown ? look.font : "jetbrains-mono"} onChange={(e) => terminal({ font: e.target.value })}>
          {fonts.map(([key, font]) => (
            <option key={key} value={key}>
              {font.label}
            </option>
          ))}
        </Popup>
        <NumberField value={look.fontSize} label={t("settings.terminal.fontSize")} width={44} onCommit={(fontSize) => terminal({ fontSize })} />
        <Words quiet>{t("settings.terminal.points")}</Words>
        <Checkbox label={t("settings.terminal.ligatures")} checked={look.ligatures} onChange={(ligatures) => terminal({ ligatures })} />
      </Row>
      <Row label={t("settings.terminal.gallery.scope")}><ThemeScope value={scope} onChange={setScope} />
        {scope && <Button size="sm" disabled={!selected} onClick={()=>pick("")}>{t("settings.terminal.gallery.inherit")}</Button>}
      </Row>
      <Row label={t("settings.terminal.colours")}>
        <div role="radiogroup" aria-label={t("settings.terminal.colours")} className="flex flex-wrap gap-[10px] pt-[3px] pl-[3px]">
          {/* Following the appearance is the default; a key this version does not know follows it too. */}
          <MatchTile on={!!selected && !isTerminalColours(selected) && !look.themes?.[selected]} onPick={() => pick(MATCH_APPEARANCE)} />
          {Object.entries({...TERMINAL_COLOURS, ...Object.fromEntries(Object.entries(look.themes??{}).map(([k,p])=>[k,importedColours(p)]))}).map(([key, colours]) => (
            <ColoursTile key={key} colours={colours} on={selected === key} onPick={() => pick(key)} />
          ))}
        </div>
      </Row>
      <Row>
        <Button size="sm" disabled={busy} onClick={()=>void loadThemes()}>{t("settings.terminal.gallery.import")}</Button>
        <Button size="sm" disabled={busy} onClick={()=>void saveTheme()}>{t("settings.terminal.gallery.export")}</Button>
        <Refusal>{themeError}</Refusal>
        <Sample settings={settings} colours={preview} />
      </Row>
      <Row label={t("settings.terminal.cursor")}>
        <Segmented
          label={t("settings.terminal.cursorShape")}
          value={look.cursor}
          onChange={(cursor) => terminal({ cursor })}
          options={[
            { value: "block", label: t("settings.terminal.block") },
            { value: "bar", label: t("settings.terminal.bar") },
            { value: "underline", label: t("settings.terminal.underline") },
          ]}
        />
        <Checkbox label={t("settings.terminal.blink")} checked={look.cursorBlink} onChange={(cursorBlink) => terminal({ cursorBlink })} />
      </Row>
      <Rule />
      <Row label={t("settings.terminal.scrollback")} htmlFor="set-scrollback">
        <NumberField
          id="set-scrollback"
          value={look.scrollback}
          label={t("settings.terminal.scrollbackLines")}
          width={72}
          grouped
          onCommit={(scrollback) => terminal({ scrollback })}
        />
        <Words quiet>{t("settings.terminal.linesPerSession", { count: look.scrollback })}</Words>
      </Row>
      {os === "macos" && (
        <Row label={t("settings.terminal.keyboard")}>
          <Checkbox label={t("settings.terminal.optionIsMeta")} checked={look.optionIsMeta} onChange={(optionIsMeta) => terminal({ optionIsMeta })} />
          <Note>{t("settings.terminal.optionIsMetaNote")}</Note>
        </Row>
      )}
      <Row label={t("settings.terminal.pasting")}>
        <Checkbox
          label={t("settings.terminal.askBeforePaste")}
          checked={look.askBeforeMultilinePaste}
          onChange={(askBeforeMultilinePaste) => terminal({ askBeforeMultilinePaste })}
        />
        <Note>{t("settings.terminal.askBeforePasteNote")}</Note>
      </Row>
      <Row label={t("settings.terminal.selecting")}>
        <Checkbox label={t("settings.terminal.copyOnSelect")} checked={look.copyOnSelect} onChange={(copyOnSelect) => terminal({ copyOnSelect })} />
      </Row>
      <Row label={t("assistant.title")}>
        <Button onClick={() => setEditingAssistant(true)}>{t("assistant.settings")}</Button>
      </Row>
      <Row label={t("settings.terminal.bell")} htmlFor="set-bell">
        <Popup id="set-bell" className="!w-[200px] flex-none" value={look.bell} onChange={(e) => terminal({ bell: e.target.value as BellSetting })}>
          <option value="flash">{t("settings.terminal.bellFlash")}</option>
          <option value="off">{t("settings.terminal.bellOff")}</option>
        </Popup>
      </Row>
      <Rule />
      <Row label={t("settings.terminal.tabName")}>
        <div role="group" aria-label={t("settings.terminal.tabName")} className="flex flex-wrap gap-x-4 gap-y-1">
          {(["folder", "program", "branch", "environment"] as const).map((part) => (
            <Checkbox
              key={part}
              label={t(`settings.terminal.tab${part[0].toUpperCase()}${part.slice(1)}` as "settings.terminal.tabFolder")}
              checked={shows[part]}
              onChange={(on) => terminal({ tabShows: { ...shows, [part]: on } })}
            />
          ))}
        </div>
        <Note>{t("settings.terminal.tabNameNote")}</Note>
      </Row>
      <Row label={t("settings.terminal.shellIntegration")}>
        <Checkbox
          label={t("settings.terminal.shellIntegrationOn")}
          checked={look.shellIntegration ?? true}
          onChange={(shellIntegration) => terminal({ shellIntegration })}
        />
        <Note>{t("settings.terminal.shellIntegrationNote")}</Note>
      </Row>
      {editingAssistant && <AssistantSettings onClose={() => setEditingAssistant(false)} />}
    </>
  );
}

function ColoursTile({ colours, on, onPick }: { colours: TerminalColours; on: boolean; onPick(): void }) {
  const t = colours.theme;
  return (
    <button type="button" role="radio" aria-checked={on} className="group flex flex-none flex-col items-center gap-[5px]" onClick={onPick}>
      <span
        className={cx("flex h-[50px] w-20 flex-col justify-between rounded-[6px] px-[7px] pt-[7px] pb-2", on ? "colours-tile-on" : "colours-tile")}
        style={{ background: colours.swatch }}
      >
        <span className="text-left font-mono text-[12px] leading-[14px]" style={{ color: t.foreground }}>
          $ ssh
        </span>
        <span className="flex gap-1">
          {[t.green, t.yellow, t.blue, t.cyan, t.red].map((colour, index) => (
            <span key={index} className="block h-1.5 w-2.5 rounded-[1.5px]" style={{ background: colour }} />
          ))}
        </span>
      </span>
      <TileLabel on={on}>{colours.label}</TileLabel>
    </button>
  );
}

/** Colours that follow the appearance: the dark set and the light one, side by side. */
function MatchTile({ on, onPick }: { on: boolean; onPick(): void }) {
  const { t } = useTranslation();
  return (
    <button type="button" role="radio" aria-checked={on} className="group flex flex-none flex-col items-center gap-[5px]" onClick={onPick}>
      <span className={cx("flex h-[50px] w-20 overflow-hidden rounded-[6px]", on ? "colours-tile-on" : "colours-tile")}>
        {[TERMINAL_COLOURS[MATCHING.dark], TERMINAL_COLOURS[MATCHING.light]].map((colours) => (
          <span
            key={colours.label}
            className="flex flex-1 flex-col justify-between pt-[7px] pb-2 pl-[7px]"
            style={{ background: colours.swatch }}
          >
            <span className="text-left font-mono text-[12px] leading-[14px]" style={{ color: colours.theme.foreground }}>
              $
            </span>
            <span className="flex gap-1">
              {[colours.theme.green, colours.theme.blue].map((colour, index) => (
                <span key={index} className="block h-1.5 w-2.5 rounded-[1.5px]" style={{ background: colour }} />
              ))}
            </span>
          </span>
        ))}
      </span>
      <TileLabel on={on}>{t("settings.terminal.matchAppearance")}</TileLabel>
    </button>
  );
}

function TileLabel({ on, children }: { on: boolean; children: string }) {
  return <span title={children} className={cx("line-clamp-2 min-h-7 w-full max-w-20 wrap-break-word text-center text-[11px] leading-[14px]", on ? "font-semibold text-ink" : "text-ink2")}>{children}</span>;
}

/** A few lines of output in the chosen face, size, colours and cursor. */
function Sample({ settings, colours }: { settings: Settings; colours:TerminalColours }) {
  const look = settings.terminal;
  const scheme = useTheme((s) => s.scheme);

  const ground = terminalGround(colours, scheme);
  const t = colours.theme;
  const { t: say } = useTranslation();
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
      aria-label={say("settings.terminal.sample")}
      className="terminal-settings-sample w-full overflow-hidden rounded-[6px] px-[11px] py-2 whitespace-pre shadow-(--sunk)"
      style={{
        // Through the veil as in a terminal, or on the set's own ground.
        background: ground ?? "var(--color-term)",
        color: t.foreground,
        fontFamily: terminalFont(look.font).family,
        fontSize: look.fontSize,
        lineHeight: 1.45,
        fontVariantLigatures: look.ligatures ? "normal" : "none",
        fontFeatureSettings: look.ligatures ? '"calt" on' : '"calt" off',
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

export function ConnectionsPane() {
  const { settings, connections, newHost } = useSettings();
  const info = useStore((s) => s.info);
  const keys = useStore((s) => s.vault.keys);
  const c = settings.connections;
  const fresh = settings.newHost;
  const keyKnown = keys.some((k) => k.id === fresh.keyId);
  const { t } = useTranslation();

  return (
    <>
      <Row label={t("settings.connections.keepAlive")}>
        <Checkbox label={t("settings.connections.keepAliveBefore")} checked={c.keepAlive} onChange={(keepAlive) => connections({ keepAlive })} />
        <NumberField
          value={c.keepAliveSeconds}
          label={t("settings.connections.keepAliveSeconds")}
          width={46}
          disabled={!c.keepAlive}
          onCommit={(keepAliveSeconds) => connections({ keepAliveSeconds })}
        />
        <Words>{t("settings.connections.keepAliveAfter", { count: c.keepAliveSeconds })}</Words>
      </Row>
      <Row>
        <Words quiet={!c.keepAlive}>{t("settings.connections.lostBefore")}</Words>
        <NumberField
          value={c.keepAliveMax}
          label={t("settings.connections.lostCount")}
          width={46}
          disabled={!c.keepAlive}
          onCommit={(keepAliveMax) => connections({ keepAliveMax })}
        />
        <Words quiet={!c.keepAlive}>{t("settings.connections.lostAfter", { count: c.keepAliveMax })}</Words>
      </Row>
      <Row label={t("settings.connections.whenLost")}>
        <Checkbox label={t("settings.connections.reconnectBefore")} checked={c.reconnect} onChange={(reconnect) => connections({ reconnect })} />
        <NumberField
          value={c.reconnectAttempts}
          label={t("settings.connections.reconnectAttempts")}
          width={46}
          disabled={!c.reconnect}
          onCommit={(reconnectAttempts) => connections({ reconnectAttempts })}
        />
        <Words>{t("settings.connections.reconnectAfter", { count: c.reconnectAttempts })}</Words>
      </Row>
      <Row label={t("settings.connections.connecting")} htmlFor="set-timeout">
        <Words>{t("settings.connections.timeoutBefore")}</Words>
        <NumberField
          id="set-timeout"
          value={c.connectTimeoutSeconds}
          label={t("settings.connections.timeoutSeconds")}
          width={46}
          onCommit={(connectTimeoutSeconds) => connections({ connectTimeoutSeconds })}
        />
        <Words>{t("settings.connections.timeoutAfter", { count: c.connectTimeoutSeconds })}</Words>
      </Row>
      <Rule />
      <Row label={t("settings.connections.newHostUser")} htmlFor="set-user">
        <UserField value={fresh.user} onCommit={(user) => newHost({ user })} />
      </Row>
      <Row label={t("settings.connections.port")} htmlFor="set-port">
        <NumberField id="set-port" value={fresh.port} label={t("settings.connections.newHostPort")} width={58} onCommit={(port) => newHost({ port })} />
      </Row>
      <Row label={t("settings.connections.key")} htmlFor="set-key">
        <Popup id="set-key" className="!w-[220px] flex-none" value={keyKnown ? (fresh.keyId ?? "") : ""} onChange={(e) => newHost({ keyId: e.target.value || null })}>
          <option value="">{t("common.none")}</option>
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
          <Row label={t("settings.connections.agent")}>
            <Checkbox
              label={onThisMachine(info.capabilities.os, { mac: t("settings.connections.useAgentMac"), windows: t("settings.connections.useAgentWindows"), other: t("settings.connections.useAgent") })}
              checked={c.useAgent}
              onChange={(useAgent) => connections({ useAgent })}
            />
          </Row>
          <Row label={t("settings.connections.agentForwarding")} htmlFor="set-forwarding">
            <Popup
              id="set-forwarding"
              className="!w-[280px] flex-none"
              value={c.agentForwarding}
              onChange={(e) => connections({ agentForwarding: e.target.value as AgentForwardingSetting })}
            >
              <option value="perHost">{t("settings.connections.forwardingPerHost")}</option>
              <option value="never">{t("settings.connections.forwardingNever")}</option>
            </Popup>
          </Row>
        </>
      )}
      <Rule />
      <Row label={t("settings.connections.newHostKey")} htmlFor="set-new-key">
        <Popup
          id="set-new-key"
          className="!w-[280px] flex-none"
          value={c.newHostKey}
          onChange={(e) => connections({ newHostKey: e.target.value as NewHostKeySetting })}
        >
          <option value="ask">{t("settings.connections.newKeyAsk")}</option>
          <option value="trust">{t("settings.connections.newKeyTrust")}</option>
          <option value="refuse">{t("settings.connections.newKeyRefuse")}</option>
        </Popup>
        {c.newHostKey !== "ask" && <Note>{t(c.newHostKey === "trust" ? "settings.connections.newKeyTrustNote" : "settings.connections.newKeyRefuseNote")}</Note>}
      </Row>
      <Row label={t("settings.connections.changedHostKey")}>
        <ShieldCheck aria-hidden size={14} className="flex-none text-ink2" style={{ strokeWidth: 1.7 }} />
        <Words quiet>{t("settings.connections.changedHostKeyText")}</Words>
      </Row>
      <Row>
        <Note>{t("settings.connections.cliToo")}</Note>
      </Row>
    </>
  );
}

function UserField({ value, onCommit }: { value: string; onCommit(user: string): void }) {
  const [text, setText] = useState(value);
  const { t } = useTranslation();
  useEffect(() => setText(value), [value]);
  const commit = () => text.trim() !== value && onCommit(text.trim());
  return (
    <TextField
      id="set-user"
      mono
      className="!w-[220px]"
      placeholder={t("settings.connections.userPlaceholder")}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => event.key === "Enter" && commit()}
    />
  );
}

// ---- Vault --------------------------------------------------------------------------

/** Unlock it: With Touch ID, With Face ID, With a fingerprint, With face unlock. */
const BIOMETRY_SETTING = {
  touchId: "settings.vault.withTouchId",
  faceId: "settings.vault.withFaceId",
  fingerprint: "settings.vault.withFingerprint",
  face: "settings.vault.withFace",
} as const;

type VaultSheet = { kind: "export" } | { kind: "import"; path: string } | { kind: "erase" } | { kind: "password" } | { kind: "removePassword" } | { kind: "unlock" };

export function VaultPane() {
  const vault = useStore((s) => s.vault);
  const os = useStore((s) => s.info?.capabilities.os);
  const home = useStore((s) => s.info?.home ?? "");
  const refreshVault = useStore((s) => s.refreshVault);
  const lock = useLock((s) => s.lock);
  const { settings, vault: change } = useSettings();
  const [location, setLocation] = useState<VaultLocation | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // What Try Again beside the failure does: the action that failed, once more.
  const [retry, setRetry] = useState<{ run(): void } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [sheet, setSheet] = useState<VaultSheet | null>(null);
  const [busy, setBusy] = useState(false);
  const { t } = useTranslation();
  const mac = os === "macos";
  /** The words for this machine: "this Mac", "this PC", "this computer". */
  const here = (texts: { mac: string; windows: string; other: string; phone?: string }) => onThisMachine(os ?? "", texts);
  const v = settings.vault;
  const locked = lock?.locked ?? false;
  const system = lock?.unlockWith === "system";

  useEffect(() => {
    void run(async () => setLocation(await api.vaultLocation()));
  }, []);

  const run = async (action: () => Promise<unknown>) => {
    setFailure(null);
    setRetry(null);
    setDone(null);
    try {
      await action();
    } catch (error) {
      // Closing the system's dialog (asked before erasing) is not a failure.
      if (isCancelled(error)) return;
      setFailure(errorText(error));
      setRetry({ run: () => void run(action) });
    }
  };

  const lockOrUnlock = async () => {
    if (busy) return;
    setFailure(null);
    setRetry(null);
    setDone(null);
    if (!locked) return run(api.vaultLock);
    if (!system) return setSheet({ kind: "unlock" });
    setBusy(true);
    setFailure(await unlock());
    setBusy(false);
  };

  const pickImport = () =>
    run(async () => {
      const path = await pickExport(home, t("settings.vault.import"), t("settings.vault.exportSheet.filter"));
      if (path) setSheet({ kind: "import", path });
    });

  return (
    <>
      <Row label={t("settings.vault.now")}>
        {lock && (
          <>
            <Lamp tone={locked ? "warn" : "good"} hollow={locked} />
            <Words>{lockLine(lock, Date.now(), os)}</Words>
            <div className="min-w-0 flex-[1_1_0]" />
            <Button keys={locked ? undefined : shortcutText("lockVault", mac)} disabled={busy || (!locked && !lock.canLock)} onClick={lockOrUnlock}>
              {locked ? t("settings.vault.unlock") : t("settings.vault.lockNow")}
            </Button>
          </>
        )}
      </Row>
      <Rule />
      <Row label={t("settings.vault.lockTheVault")}>
        <Checkbox
          label={here({ mac: t("settings.vault.onSleepMac"), windows: t("settings.vault.onSleepWindows"), other: t("settings.vault.onSleep"), phone: t("settings.vault.onSleepPhone") })}
          checked={v.lockOnSleep}
          onChange={(lockOnSleep) => change({ lockOnSleep })}
        />
      </Row>
      <Row>
        <Checkbox label={t("settings.vault.after")} checked={v.lockWhenIdle} onChange={(lockWhenIdle) => change({ lockWhenIdle })} />
        <Popup
          aria-label={t("settings.vault.idleTime")}
          className="!w-[120px] flex-none"
          value={v.idleMinutes}
          disabled={!v.lockWhenIdle}
          onChange={(event) => change({ idleMinutes: Number(event.target.value) })}
        >
          {idleChoices(v.idleMinutes).map((minutes) => (
            <option key={minutes} value={minutes}>
              {idleLabel(minutes)}
            </option>
          ))}
        </Popup>
        <Words quiet={!v.lockWhenIdle}>{t("settings.vault.withoutUse")}</Words>
      </Row>
      {system ? (
        <>
          <Row label={t("settings.vault.unlockIt")}>
            <Checkbox
              label={t(BIOMETRY_SETTING[lock ? biometryOf(lock, os ?? "") : "touchId"])}
              checked={v.touchId && !!lock?.touchId}
              disabled={!lock?.touchId}
              onChange={(touchId) => change({ touchId })}
            />
          </Row>
          <Row>
            <Words quiet>
              {lock?.touchId
                ? here({ mac: t("settings.vault.otherwiseMac"), windows: t("settings.vault.otherwiseMac"), other: t("settings.vault.otherwiseMac"), phone: t("settings.vault.otherwisePhone") })
                : t(os === "ios" ? "settings.vault.noBiometryIphone" : os === "android" ? "settings.vault.noBiometryAndroid" : "settings.vault.noTouchId")}
            </Words>
          </Row>
        </>
      ) : (
        lock && (
          <Row label={t("settings.vault.unlockIt")}>
            <Words quiet={!lock.passwordSet}>{lock.passwordSet ? t("settings.vault.withPassword") : t("settings.vault.noPassword")}</Words>
            <Button size="sm" disabled={locked} onClick={() => setSheet({ kind: "password" })}>
              {lock.passwordSet ? t("settings.vault.changePassword") : t("settings.vault.setPassword")}
            </Button>
            {lock.passwordSet && (
              <Button size="sm" disabled={locked} onClick={() => setSheet({ kind: "removePassword" })}>
                {t("settings.vault.removePassword")}
              </Button>
            )}
            <Note>{lock.passwordSet ? t("settings.vault.passwordNote") : t("settings.vault.noPasswordNote")}</Note>
          </Row>
        )
      )}
      <Row label={t("settings.vault.whileLocked")}>
        <Checkbox label={t("settings.vault.keepSessions")} checked={v.keepSessions} onChange={(keepSessions) => change({ keepSessions })} />
        <Note>{v.keepSessions ? t("settings.vault.keepNote") : t("settings.vault.closeNote")}</Note>
      </Row>
      <Rule />
      <Row label={t("settings.vault.file")}>
        {location && (
          <>
            <span className="selectable min-w-0 font-mono text-[12px] break-all" title={location.file}>
              {tildePath(location.file, home)}
            </span>
            {/* A phone has no file manager to show it in. */}
            {!isPhone(os) && (
              <Button size="sm" onClick={() => void run(() => revealItemInDir(location.file))}>
                {mac ? t("settings.vault.showInFinder") : t("settings.vault.showInExplorer")}
              </Button>
            )}
            <Note>
              {locked
                ? t("settings.vault.lockedContents")
                : t("settings.vault.contents", {
                    hosts: t("settings.vault.hosts", { count: vault.hosts.length }),
                    keys: t("settings.vault.keys", { count: vault.keys.length }),
                    snippets: t("settings.vault.snippets", { count: vault.snippets.length }),
                  })}
              {punctuation().gap}
              {t(`settings.vault.keyKept.${location.keyKept}`)}
            </Note>
          </>
        )}
      </Row>
      <Row label={t("settings.vault.backup")}>
        <Button disabled={locked} onClick={() => setSheet({ kind: "export" })}>
          {t("settings.vault.export")}
        </Button>
        <Button disabled={locked} onClick={pickImport}>
          {t("settings.vault.import")}
        </Button>
        <Note>{t("settings.vault.backupNote")}</Note>
        {done && (
          <span role="status" className="selectable basis-full text-[12px] leading-4 break-words text-ink2">
            {done}
          </span>
        )}
      </Row>
      <Rule />
      <Row>
        <Button kind="danger" disabled={locked} onClick={() => setSheet({ kind: "erase" })}>
          {t("settings.vault.erase")}
        </Button>
        <Note>{here({ mac: t("settings.vault.eraseNoteMac"), windows: t("settings.vault.eraseNoteWindows"), other: t("settings.vault.eraseNote"), phone: t("settings.vault.eraseNotePhone") })}</Note>
      </Row>
      {failure && (
        <Row>
          <Refusal>{failure}</Refusal>
          {retry && (
            <Button size="sm" className="flex-none" onClick={retry.run}>
              {t("common.tryAgain")}
            </Button>
          )}
        </Row>
      )}

      {sheet?.kind === "export" && (
        <ExportSheet
          home={home}
          onClose={() => setSheet(null)}
          onDone={(path) => {
            setSheet(null);
            setDone(t("lock.backup.exported", { path }));
          }}
        />
      )}
      {sheet?.kind === "import" && (
        <ImportSheet
          path={sheet.path}
          onClose={() => setSheet(null)}
          onDone={(summary) => {
            setSheet(null);
            setDone(importLine(summary));
            void refreshVault();
          }}
        />
      )}
      {sheet?.kind === "erase" && (
        <Confirm
          title={t("settings.vault.eraseSheet.title")}
          confirm={t("settings.vault.eraseSheet.confirm")}
          onClose={() => setSheet(null)}
          onConfirm={() =>
            run(async () => {
              await api.vaultErase();
              await refreshVault();
            })
          }
        >
          {here({ mac: t("settings.vault.eraseSheet.textMac"), windows: t("settings.vault.eraseSheet.textWindows"), other: t("settings.vault.eraseSheet.text"), phone: t("settings.vault.eraseSheet.textPhone") })}{" "}
          {t("common.cannotBeUndone")}
        </Confirm>
      )}
      {sheet?.kind === "password" && <PasswordSheet replacing={!!lock?.passwordSet} onClose={() => setSheet(null)} />}
      {sheet?.kind === "removePassword" && (
        <Confirm
          title={t("settings.vault.removeSheet.title")}
          confirm={t("settings.vault.removeSheet.confirm")}
          onClose={() => setSheet(null)}
          onConfirm={() => run(() => api.vaultUnlockPassword(null))}
        >
          {t("settings.vault.removeSheet.text")}
        </Confirm>
      )}
      {sheet?.kind === "unlock" && <UnlockSheet onClose={() => setSheet(null)} />}
    </>
  );
}
