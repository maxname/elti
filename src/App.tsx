import { ACCOUNT } from "./lib/features";
import { TeamHosts } from "./views/TeamHosts";
// The window: a title bar, a strip of tabs, and whichever tab is in front.
// The first tab is the vault; the rest are sessions. On a phone (or a window
// as narrow as one) the same tabs go in the phone shell instead
// (src/views/phone/PhoneShell.tsx, chosen by src/lib/layout.ts).

import {useDiscoveryRefresh} from "./lib/discoveryRefresh";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Lock, PanelLeft } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Sidebar, TabStrip, Title, TitleLead, WindowChrome, tabLabel } from "./components/chrome";
import { CliInstall } from "./components/CliInstall";
import { usePaneToggle, usePaneSlide } from "./components/panes";
import { Prompts } from "./components/Prompts";
import { Palette } from "./components/Palette";
import { MessageHistory } from "./components/MessageHistory";
import { Button, Confirm, LayerProvider, Para, Refusal, TextField, ToolButton, cx } from "./components/ui";
import { type ForwardStatus, type Id, type Question, type Settings, type VaultLock, api } from "./lib/api";
import { errorText } from "./lib/errors";
import { loadTabs, restoreTabs, saveTabs, snapshotTabs } from "./lib/lastTabs";
import { i18n } from "./lib/i18n";
import { useShell } from "./lib/layout";
import { onForeground } from "./lib/lifecycle";
import { applyLock, isLockShortcut, isLocked, lockReason, unlock, useLock, watchUse } from "./lib/lock";
import { currentOs, hasTray, isPhone, showOs, useOs, usesCommandKey } from "./lib/platform";
import { commandOf, menuSpec, runCommand } from "./lib/commands";
import { isShellKey, isShortcut, whichShortcut } from "./lib/shortcuts";
import { tabKey } from "./lib/tabKeys";
import { HOME, type Section, notifyError, openSince, tabColor, useStore } from "./lib/store";
import { watchForUpdates } from "./lib/updates";
import { EnvironmentsView } from "./views/EnvironmentsView";
import { KubeLogsView } from "./views/KubeLogsView";
import { FilesView } from "./views/FilesView";
import { ForwardsView } from "./views/ForwardsView";
import { HostsView } from "./views/HostsView";
import { KeysView } from "./views/KeysView";
import { KnownHostsView } from "./views/KnownHostsView";
import { PhoneLock } from "./views/phone/PhoneLock";
import { HostSources } from "./views/SourcesSheet";
import { PhoneShell } from "./views/phone/PhoneShell";
import { PendingSnippetRun, SnippetsView } from "./views/SnippetsView";
import { ShortcutsSheet } from "./views/ShortcutsSheet";
import { SnippetRunView } from "./views/SnippetRunView";
import { TerminalView } from "./views/TerminalView";

/** A new local tab, with the profile new tabs open. */
function newLocalTerminal() {
  useStore.getState().openEnvironment(null);
}

/** Environments, in the vault's tab. */
function showEnvironments() {
  const store = useStore.getState();
  if (store.info?.capabilities.environments) store.setSection("environments");
}

/** Closes the tab in front; on the vault, which cannot be closed, the window. */
function closeFront() {
  const { activeTab, requestCloseTab, info } = useStore.getState();
  // A phone or a tablet has no window to close: with no tab in front the key does nothing.
  if (activeTab === HOME) void (isPhone(info?.capabilities.os) || getCurrentWindow().close());
  else requestCloseTab(activeTab);
}

/**
 * Brings back the tabs of last time, when the settings say so, and from then
 * on keeps them as they change. Until it has run nothing is kept, so that
 * the empty start does not take the place of what is to come back.
 */
function reopenLastTabs(): () => void {
  const store = useStore.getState();
  const saved = store.settings.general.reopenTabs ? loadTabs() : null;
  if (saved && store.tabs.length === 0) {
    const { tabs, activeTab } = restoreTabs(saved, store.vault, { localTerminal: store.info?.capabilities.localTerminal ?? false });
    if (tabs.length > 0) useStore.setState({ tabs, activeTab });
  }
  let last = saveTabs(snapshotTabs(useStore.getState().tabs, useStore.getState().activeTab));
  return useStore.subscribe((state, previous) => {
    if (state.tabs === previous.tabs && state.activeTab === previous.activeTab) return;
    last = saveTabs(snapshotTabs(state.tabs, state.activeTab), last);
  });
}

/**
 * Starts the rules marked to start with Elti, one after another, so that a
 * question about a host key or a password comes one at a time. One that
 * fails says so in its own row. A vault locked at launch starts them once it
 * is first unlocked.
 */
async function startLaunchRules(cancelled: () => boolean) {
  const statuses = await api.forwardStatuses();
  useStore.getState().setForwardStatuses(statuses);
  for (const rule of useStore.getState().vault.forwards) {
    if (cancelled()) return;
    const state = statuses[rule.id]?.state ?? "stopped";
    if (rule.kind === "kubernetes" || !rule.startOnLaunch || state === "active" || state === "starting") continue;
    await api.forwardStart(rule.id).catch(() => undefined);
  }
}

export function App() {
  const info = useStore((s) => s.info);
  const tabs = useStore((s) => s.tabs);
  const activeTab = useStore((s) => s.activeTab);
  const locked = useLock((s) => s.lock?.locked ?? false);
  useDiscoveryRefresh(!!info && !locked);
  const [startError, setStartError] = useState<string | null>(null);
  const { t: said, i18n: shown } = useTranslation();

  useEffect(() => {
    let cancelled = false;
    const stops: (() => void)[] = [];
    const keep = (listening: Promise<() => void>) =>
      void listening.then((stop) => (cancelled ? stop() : stops.push(stop)));

    keep(listen<Question>("prompt", (event) => useStore.getState().ask(event.payload)));
    // A question the core stopped waiting for (the attempt was cancelled) closes its sheet.
    keep(listen<Id>("prompt-closed", (event) => useStore.getState().answered(event.payload)));
    keep(
      listen<{ id: Id; status: ForwardStatus }>("forward-status", (event) =>
        useStore.getState().setForwardStatus(event.payload.id, event.payload.status),
      ),
    );
    keep(listen<Settings>("settings-changed", (event) => useStore.getState().receiveSettings(event.payload)));
    // Locked and unlocked from anywhere: the menu bar, Settings, by itself.
    let launchRulesWaiting = false;
    // The tabs of last time come back once the vault is open: they need its hosts.
    let tabsWaiting = false;
    const reopen = () => stops.push(reopenLastTabs());
    keep(
      listen<VaultLock>("vault-lock", (event) => {
        const unlocked = applyLock(event.payload, "main");
        // The + menu and the palette list the profiles kept in the vault.
        if (unlocked) void useStore.getState().refreshEnvironments();
        if (unlocked && tabsWaiting) {
          tabsWaiting = false;
          void useStore
            .getState()
            .refreshVault()
            .then(() => cancelled || reopen());
        }
        if (unlocked && launchRulesWaiting) {
          launchRulesWaiting = false;
          void (async () => {
            await useStore.getState().refreshVault();
            await startLaunchRules(() => cancelled);
          })();
        }
      }),
    );
    // Imported or erased in Settings.
    keep(
      listen("vault-changed", () => {
        const store = useStore.getState();
        void store.refreshVault();
        void api.forwardStatuses().then(store.setForwardStatuses, () => undefined);
      }),
    );
    // The default profile chosen in Settings.
    keep(listen("environments-changed", () => void useStore.getState().refreshEnvironments()));
    // A phone gave Elti the screen back: sessions the system dropped meanwhile reconnect.
    keep(listen("app-foreground", () => onForeground()));
    stops.push(watchUse());
    // Updates: looked for a little after start and once a day, while the setting is on.
    stops.push(
      watchForUpdates(
        () => {
          const { info, settings } = useStore.getState();
          return Boolean(info && !info.vaultError && info.capabilities.localTerminal) && settings.general.checkUpdates;
        },
        (version) =>
          useStore.getState().notify(i18n.t("settings.general.updateNotice", { version }), "info", {
            label: i18n.t("settings.general.updateShow"),
            run: () => {
              try {
                localStorage.setItem("settings-pane", "general");
              } catch {
                // The Settings window opens on its last section instead.
              }
              void api.settingsOpen();
            },
          }),
      ),
    );
    // Clicks in the menu bar item's menu that need this window.
    keep(
      listen<{ action: "tab" | "connect" | "forwards"; id?: string }>("tray", ({ payload }) => {
        // Locked, there is nothing behind the lock screen to go to.
        if (isLocked()) return;
        const store = useStore.getState();
        if (payload.action === "tab" && payload.id) store.activate(payload.id);
        if (payload.action === "connect") {
          const host = store.vault.hosts.find((h) => h.id === payload.id);
          if (host) store.openTerminal(host);
        }
        if (payload.action === "forwards") store.setSection("forwards");
      }),
    );
    keep(
      listen<string>("menu", (event) => {
        // Quit, from the menu bar, the menu bar item or the window's close
        // button, when the settings ask to be asked: locked or not.
        if (event.payload === "quit") {
          useStore.getState().requestQuit();
          return;
        }
        // A command of the View or Help menu (src/lib/commands.ts): locked, only what shows nothing of the vault.
        const command = commandOf(event.payload);
        if (command) {
          runCommand(command.id);
          return;
        }
        // Locked, Close Tab closes the window (there is no tab in sight), and nothing opens.
        if (isLocked()) {
          if (event.payload === "close-tab" && document.hasFocus()) void getCurrentWindow().close();
          return;
        }
        if (event.payload === "new-local-terminal") newLocalTerminal();
        if (event.payload === "show-environments") showEnvironments();

        // The Settings window may be the one in front: then it is the one that closes.
        if (event.payload === "close-tab" && document.hasFocus()) closeFront();
      }),
    );

    void (async () => {
      try {
        const loaded = await api.appInfo();
        if (cancelled) return;
        const store = useStore.getState();
        store.setInfo(loaded);
        if (loaded.vaultError) return;
        store.setSettings(await api.settings());
        const lock = await api.vaultLockStatus();
        useLock.getState().setLock(lock);
        await store.refreshVault();
        if (cancelled) return;
        if (lock.locked) tabsWaiting = true;
        else {
          void store.refreshEnvironments();
          reopen();
        }
        if (lock.locked) {
          launchRulesWaiting = true;
          store.setForwardStatuses(await api.forwardStatuses());
        } else {
          await startLaunchRules(() => cancelled);
        }
      } catch (error) {
        setStartError(errorText(error));
      }
    })();

    return () => {
      cancelled = true;
      for (const stop of stops) stop();
    };
  }, []);

  // The menu bar item (macOS) or the icon in the system tray (Windows) lists
  // the open sessions and reads the vault itself: it hears when either changes.
  const menuBar = !!info && hasTray(info.capabilities.os) && !info.vaultError;
  useEffect(() => {
    if (!menuBar) return;
    let timer = 0;
    const push = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        const sessions = useStore
          .getState()
          // A split tab is one line, named after its hosts.
          .tabs.filter((tab) => tab.kind === "terminal" && tab.panes.some((pane) => pane.status === "open"))
          .map((tab) => ({ tabId: tab.id, title: tabLabel(tab), color: tabColor(tab), since: openSince(tab) }));
        void api.trayUpdate(sessions).catch(() => undefined);
      }, 150);
    };
    push();
    const stop = useStore.subscribe((state, previous) => {
      if (state.tabs !== previous.tabs || state.vault !== previous.vault) push();
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [menuBar]);

  // Tab shortcuts. They are caught before a terminal sees the keys.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const system = useStore.getState().info?.capabilities.os;
      // An iPad's keyboard has a Mac's keys (⌘), and no menu bar to carry any of them.
      const mac = usesCommandKey(system);
      const menuBar = system === "macos";
      // Keys the menu bar carries on a Mac (src/lib/shortcuts.ts, `menu`) are
      // caught here only elsewhere: on a Mac the menu acts on them.
      // Lock Now: ⌃⌘L comes from the menu bar on a Mac, Ctrl+Shift+L elsewhere.
      if (isLockShortcut(event, mac)) {
        event.preventDefault();
        event.stopPropagation();
        const lockNow = () => void api.vaultLock().catch((error) => notifyError(error, { tryAgain: lockNow }));
        lockNow();
        return;
      }
      // The size of the interface, locked or not: ⇧⌘+ ⇧⌘− ⇧⌘0 come from the View menu on a
      // Mac once it is up, Ctrl+Shift elsewhere. Not on a phone, where the key is not Elti's.
      // Ctrl+_ in a terminal is the shell's undo, and goes on to it.
      const shells = isShellKey(event, mac) && event.target instanceof Element && event.target.closest(".xterm") !== null;
      const zoom = shells ? null : whichShortcut(event, ["zoomIn", "zoomOut", "zoomReset"], mac);
      if (zoom && runCommand(zoom)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // A locked vault takes no shortcuts: there is nothing to go to.
      if (isLocked()) return;
      // The palette: Cmd+K on a Mac; Ctrl+Shift+P elsewhere, as in Windows
      // Terminal, since Ctrl+K belongs to the shell. Not over a sheet.
      if (isShortcut(event, "palette", mac)) {
        event.preventDefault();
        event.stopPropagation();
        const store = useStore.getState();
        if (store.paletteOpen) store.setPaletteOpen(false);
        else if (!document.querySelector('[role="dialog"][aria-modal]')) store.setPaletteOpen(true);
        return;
      }
      // Settings: Ctrl+, elsewhere, as in other Windows apps; on a Mac Cmd+, is in the menu bar.
      if (!menuBar && isShortcut(event, "settings", mac)) {
        event.preventDefault();
        event.stopPropagation();
        void api.settingsOpen();
        return;
      }
      // Environments: ⇧⌘E comes from the menu bar on a Mac, Ctrl+Shift+M elsewhere.
      if (!menuBar && isShortcut(event, "showEnvironments", mac)) {
        event.preventDefault();
        event.stopPropagation();
        showEnvironments();
        return;
      }

      let handled = true;
      if (tabKey(event, mac)) handled = true;
      // On macOS these come from the menu bar instead.
      else if (!menuBar && isShortcut(event, "newLocalTerminal", mac)) newLocalTerminal();
      else if (!menuBar && isShortcut(event, "closeTab", mac)) closeFront();
      else handled = false;

      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // The View and Help menus of a Mac's menu bar are made from the commands here, in the
  // language shown: handed to the shell once the core has answered, and again in another language.
  const onMac = info?.capabilities.os === "macos";
  const language = shown.language;
  useEffect(() => {
    if (!onMac) return;
    // Without them the bar keeps its four menus, and every key still reaches the page.
    void api.menuCommands(menuSpec(said)).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onMac, language]);

  const failure = startError ?? (info?.vaultError ? errorText(info.vaultError) : null);
  // Until the core has answered, the bar is laid out for the platform the web view says it is on.
  const os = currentOs(info);
  useEffect(() => showOs(os), [os]);
  const shell = useShell(os);

  // Sheets are drawn over the whole window, whichever shell it is.
  const overlays = (
    <>
      <div id="overlay" className="pointer-events-none absolute inset-0 z-40" />
      <Prompts />
      <CloseQuestionSheet />
      <CliInstall />
      <Palette />
      <ShortcutsSheet />
      <HostSources />
      <PendingSnippetRun />
      <MessageHistory locked={locked} />
    </>
  );

  // A phone and a tablet are one shell, in one column or two: going between them keeps every session open.
  if (shell !== "desktop") {
    return (
      <PhoneShell
        tablet={shell === "tablet"}
        ready={!!info}
        locked={locked}
        lockScreen={<PhoneLock />}
        failure={failure && <VaultFailure error={failure} onTryAgain={startError ? () => window.location.reload() : undefined} />}
      >
        {overlays}
      </PhoneShell>
    );
  }

  return (
    <div className="window flex h-full flex-col overflow-hidden">
      <div className="sand" />
      <WindowChrome os={os}>
        {/* A start that failed on the way can be run again; a vault that would not open needs Elti opened again. */}
        {failure ? (
          <VaultFailure error={failure} onTryAgain={startError ? () => window.location.reload() : undefined} />
        ) : (
          info && (
            <div className="relative flex min-h-0 flex-1 flex-col">
              {/* Locked, the tabs stay where they are, out of sight and out of reach: the sessions in them go on. */}
              <div inert={locked} aria-hidden={locked || undefined} className={cx("flex min-h-0 flex-1 flex-col", locked && "invisible")}>
                <TabStrip />
                <main className="relative min-h-0 flex-1">
                  <Layer active={!locked && activeTab === HOME}>
                    <Vault />
                  </Layer>
                  {tabs.map((tab) => (
                    <Layer key={tab.id} active={!locked && activeTab === tab.id}>
                      {tab.kind === "terminal" ? (
                        <TerminalView tab={tab} active={!locked && activeTab === tab.id} />
                      ) : tab.kind === "run" ? (
                        <SnippetRunView tab={tab} />
                      ) : tab.kind === "kubeLogs" ? (
                        <KubeLogsView tab={tab} />
                      ) : (
                        <FilesView tab={tab} active={!locked && activeTab === tab.id} />
                      )}
                    </Layer>
                  ))}
                </main>
              </div>
              {locked && <LockScreen />}
            </div>
          )
        )}
        {overlays}
      </WindowChrome>
    </div>
  );
}

/** One tab's view. All of them stay mounted; the one in front is the one you see. */
function Layer({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <LayerProvider value={active}>
      <div aria-hidden={!active} className={cx("absolute inset-0 flex flex-col", !active && "invisible")}>
        {children}
      </div>
    </LayerProvider>
  );
}

/** The vault: the source list on the left, and the section it points at. */
function Vault() {
  const section = useStore((s) => s.section);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const toggleSidebar = useStore((s) => s.toggleSidebar);
  const { t } = useTranslation();
  usePaneToggle("sidebar", sidebarOpen);

  return (
    <>
      <TitleLead>
        <ToolButton label={sidebarOpen ? t("app.hideSidebar") : t("app.showSidebar")} onClick={toggleSidebar}>
          <PanelLeft size={16} />
        </ToolButton>
      </TitleLead>
      {/* The first column is as wide as the sidebar in it, and narrows to nothing as it goes. */}
      <div className="grid min-h-0 flex-1 overflow-hidden" style={{ gridTemplateColumns: "auto minmax(0, 1fr)", gridTemplateRows: "minmax(0, 1fr) auto" }}>
        <div className="flex min-h-0 overflow-hidden">{sidebarOpen && <SidebarPane />}</div>
        <SectionView section={section} />
      </div>
    </>
  );
}

/** The source list, which slides in from the left edge when shown and back out when hidden. */
function SidebarPane() {
  const pane = useRef<HTMLDivElement>(null);
  usePaneSlide(pane, "sidebar", "left");
  return (
    <div ref={pane} className="grid w-[212px] flex-none grid-rows-[minmax(0,1fr)]">
      <Sidebar />
    </div>
  );
}

function SectionView({ section }: { section: Section }) {
  const filter = useStore((state) => state.hostFilter);
  switch (section) {
    case "hosts":
      return ACCOUNT && filter.kind === "team" ? <TeamHosts /> : <HostsView />;
    case "forwards":
      return <ForwardsView />;
    case "snippets":
      return <SnippetsView />;
    case "keys":
      return <KeysView />;
    case "knownHosts":
      return <KnownHostsView />;
    case "environments":
      return <EnvironmentsView />;
  }
}

/** What the main window shows while the vault is locked: why, and the way back in. */
export function LockScreen() {
  const lock = useLock((s) => s.lock);
  const settings = useStore((s) => s.settings.vault);
  const os = useOs();
  const [password, setPassword] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const { t } = useTranslation();

  // A refusal makes the form flinch, as a sheet does.
  useEffect(() => {
    const node = form.current;
    if (!refusal || !node) return;
    node.classList.remove("sheet-refused");
    void node.offsetWidth;
    node.classList.add("sheet-refused");
  }, [refusal]);

  if (!lock) return null;
  const withPassword = lock.unlockWith === "password";
  const touchId = lock.touchId && settings.touchId;

  const submit = async () => {
    if (busy || (withPassword && !password)) return;
    setBusy(true);
    setRefusal(null);
    const refused = await unlock(withPassword ? password : null);
    setBusy(false);
    setRefusal(refused);
    if (refused) setPassword("");
  };

  return (
    <>
      <Title>Elti</Title>
      <div className="absolute inset-0 flex flex-col items-center justify-center px-8 pb-16 text-center">
        <Lock aria-hidden size={28} className="text-ink2" style={{ strokeWidth: 1.5 }} />
        <h1 className="mt-3 text-[17px] leading-[22px] font-semibold">{t("lock.screen.title")}</h1>
        <Para className="mt-2 max-w-[440px]">
          {lockReason(lock, settings.idleMinutes, os)} {settings.keepSessions ? t("lock.screen.keep") : t("lock.screen.closed")}
        </Para>
        <form
          ref={form}
          className="mt-4 flex max-w-[360px] flex-wrap items-center justify-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {withPassword && (
            <TextField
              type="password"
              autoFocus
              aria-label={t("lock.screen.password")}
              placeholder={t("lock.screen.password")}
              aria-invalid={refusal ? true : undefined}
              className="!w-[220px]"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
          <Button kind="primary" size="lg" type="submit" keys="↵" autoFocus={!withPassword} disabled={busy || (withPassword && !password)}>
            {withPassword ? t("lock.screen.unlock") : touchId ? t("lock.screen.unlockTouchId") : t("lock.screen.unlockSystem")}
          </Button>
          <Refusal className="text-center">{refusal}</Refusal>
        </form>
      </div>
    </>
  );
}

function VaultFailure({ error, onTryAgain }: { error: string; onTryAgain?: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <Title>Elti</Title>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
        <h1 className="text-[17px] leading-[22px] font-semibold">{t("app.vaultFailed")}</h1>
        <p className="field field-mono selectable mt-3 h-auto max-w-[520px] px-3 py-2 text-left leading-[18px] break-words">
          {error}
        </p>
        <Para className="mt-3 max-w-[460px]">{t("app.vaultFailedText")}</Para>
        <div className="mt-4 flex gap-2">
          {onTryAgain && (
            <Button kind="primary" onClick={onTryAgain}>
              {t("common.tryAgain")}
            </Button>
          )}
          <Button kind={onTryAgain ? "secondary" : "primary"} onClick={() => void api.appQuit()}>
            {t("app.quit")}
          </Button>
        </div>
      </div>
    </>
  );
}

/** Closing a tab, a pane or Elti itself while sessions are open waits for a yes (Settings › General › Closing). */
function CloseQuestionSheet() {
  const closing = useStore((s) => s.closing);
  const settle = useStore((s) => s.settleClose);
  const tab = useStore((s) => (closing?.kind === "tab" || closing?.kind === "files" ? s.tabs.find((t) => t.id === closing.tabId) : undefined));
  const pane = useStore((s) =>
    closing?.kind === "pane" ? s.tabs.flatMap((t) => (t.kind === "terminal" ? t.panes : [])).find((p) => p.id === closing.paneId) : undefined,
  );
  const { t } = useTranslation();
  if (!closing) return null;
  // What it was about went away meanwhile: nothing to ask.
  if (((closing.kind === "tab" || closing.kind === "files") && !tab) || (closing.kind === "pane" && !pane)) {
    queueMicrotask(() => useStore.getState().closing === closing && settle(false));
    return null;
  }
  const question =
    closing.kind === "files"
      ? { title: t("closing.tabTitle", { name: tab ? tabLabel(tab) : "" }), text: t("fileEditor.closePending"), confirm: t("closing.closeTab") }
      : closing.kind === "quit"
      ? { title: t("closing.quitTitle"), text: t("closing.quitText", { count: closing.sessions }), confirm: t("closing.quit") }
      : closing.kind === "tab"
        ? {
            title: t("closing.tabTitle", { name: tab ? tabLabel(tab) : "" }),
            text: t("closing.tabText", { count: closing.sessions }),
            confirm: t("closing.closeTab"),
          }
        : {
            title: t("closing.paneTitle", { name: pane ? pane.title || t("tabs.local") : "" }),
            text: t("closing.paneText"),
            confirm: t("closing.closePane"),
          };
  return (
    <Confirm title={question.title} confirm={question.confirm} onConfirm={() => settle(true)} onClose={() => useStore.getState().closing === closing && settle(false)}>
      {question.text}
    </Confirm>
  );
}
