// Typed access to the Rust side. The shapes mirror the serde output of
// `sshterm-core` (camelCase); this file is the only place that names commands.

import { Channel, invoke } from "@tauri-apps/api/core";

import { type LanguageSetting, i18n } from "./i18n";
import type { AppearanceSetting } from "./theme";

export type Id = string;

export interface Capabilities {
  os: string;
  /** A phone or tablet (iOS, Android). Left out by cores from before phones. */
  mobile?: boolean;
  /** A shell on this device: not on iOS; on Android, the system's `sh`. */
  localTerminal: boolean;
  /** Environments to list: shells on this device (none on iOS) and containers on the saved hosts. Left out by cores from before them. */
  environments?: boolean;
  sshAgent: boolean;
  sshConfigImport: boolean;
  /** The `elti` command line and its MCP server come with the app (not on phones). */
  cli?: boolean;
  /**
   * Sessions and tunnels go on while Elti is in the background: Android keeps
   * them with a foreground service; iOS may drop them, and they reconnect
   * when Elti is back (src/lib/lifecycle.ts).
   */
  backgroundSessions?: boolean;
}

/**
 * An error from the core (`sshterm_core::error::Described`): a code the
 * interface finds its words for in `errors`, the values they take, and the
 * English message for a code it has no words for.
 */
export interface CoreError {
  code: string;
  args: Record<string, string>;
  message: string;
  /** The error underneath; its words stand for `{{reason}}`. */
  cause?: CoreError;
}

export interface AppInfo {
  version: string;
  capabilities: Capabilities;
  home: string;
  vaultError: CoreError | null;
  /** The system's preferred languages, most wanted first ("ru-RU"). */
  systemLanguages: string[];
}

/** Preferences, kept by the core beside the vault (`sshterm-core::settings`). */
/** What a terminal tab's name shows (`sshterm_core::settings::TabShows`). */
export interface TabShows {
  /** The folder the shell is in. */
  folder: boolean;
  /** The program running in it. */
  program: boolean;
  /** The Git branch there. */
  branch: boolean;
  /** The host, or the shell, container or profile on this computer. */
  environment: boolean;
}

export const ALL_OF_IT: TabShows = { folder: true, program: true, branch: true, environment: true };

export interface Settings {
  files?: FilesSettings;
  /** How the app sits on the desktop; only macOS has a use for the menu bar and keep-running. */
  general: {
    /** The language of the interface; "system" follows the system's. */
    language: LanguageSetting;
    /** Dark or light; "system" follows the system's. */
    appearance: AppearanceSetting;
    menuBar: boolean;
    keepRunning: boolean;
    /** The tabs of last time, with their panes and shares, come back at the start. */
    reopenTabs: boolean;
    /** Elti starts at login; the system's login item is the truth of it. */
    openAtLogin: boolean;
    /** The shell of a new local terminal, as a path; "" for the login shell. */
    localShell: string;
    askBeforeClosingTab: boolean;
    askBeforeQuitting: boolean;
    /** Look for a newer version when Elti starts and once a day. */
    checkUpdates: boolean;
    /** The size of the whole interface on a computer, in percent (src/lib/uiScale.ts); absent from a core before it. */
    uiScale?: number;
  };
  terminal: {
    /** A key of `TERMINAL_FONTS`. */
    font: string;
    fontSize: number;
    /** A key of `TERMINAL_COLOURS`, or "match" to follow the appearance (`MATCH_APPEARANCE`). */
    colours: string;
    themes?: Record<string, import("./themeFiles").Palette>;
    themeOverrides?: Record<string,string>;
    cursor: "block" | "bar" | "underline";
    cursorBlink: boolean;
    scrollback: number;
    optionIsMeta: boolean;
    askBeforeMultilinePaste: boolean;
    mobileKeys?: string[];
    copyOnSelect: boolean;
    /** Sequences such as `->` drawn joined, where the font has them. */
    ligatures: boolean;
    /** What the bell does: the tab flashes once, or nothing. */
    bell: BellSetting;
    /**
     * How the screen is drawn: "auto" lets the app choose for this device
     * (src/lib/renderer.ts). Not in the Settings window: set by hand in
     * settings.json, for support. Left out by cores from before it.
     */
    renderer?: RendererSetting;
    /** What a terminal tab's name shows, each where it is known. Left out by cores from before it: all of it. */
    tabShows?: TabShows;
    /** A terminal on a host starts bash, zsh or fish with Elti's hooks (folder, command, Git branch); each host can turn it off. */
    shellIntegration?: boolean;
  };
  connections: {
    keepAlive: boolean;
    keepAliveSeconds: number;
    keepAliveMax: number;
    reconnect: boolean;
    reconnectAttempts: number;
    connectTimeoutSeconds: number;
    useAgent: boolean;
    /** "perHost": off unless a host turns it on; "never": off for every host. */
    agentForwarding: AgentForwardingSetting;
    /** A host seen for the first time: show its key and ask, save it, or refuse. */
    newHostKey: NewHostKeySetting;
  };
  newHost: {
    user: string;
    port: number;
    keyId: Id | null;
  };
  /** When the vault locks by itself and what goes on while it is locked. */
  vault: {
    lockOnSleep: boolean;
    lockWhenIdle: boolean;
    /** 1 to 1440. */
    idleMinutes: number;
    /** On a Mac with Touch ID: offered before the account password. */
    touchId: boolean;
    /** Open sessions and tunnels go on while the vault is locked. */
    keepSessions: boolean;
  };
}

export interface FilesSettings {
  editor: "system" | "vsCode" | "zed" | "sublime" | "custom";
  editorCommand: string;
  diff: "builtin" | "vsCode" | "custom";
  diffCommand: string;
}

export interface FileTools {
  vsCode: boolean;
  zed: boolean;
  sublime: boolean;
}

export type EditAction = "replace" | "keepBoth" | "reload" | "retry";
export type EditEvent = { id: Id; path: string } & (
  | { state: "watching"; saved: boolean }
  | { state: "uploading" }
  | { state: "conflict"; local: FileEntry; remote: FileEntry | null }
  | { state: "failed"; error: CoreError }
);
export type CompareSource = { kind: "local"; path: string } | { kind: "remote"; id: Id; path: string };
export interface Comparison {
  left: string;
  right: string;
}

export type BellSetting = "flash" | "off";
/** How the terminal screen is drawn (`sshterm_core::settings::Renderer`). */
export type RendererSetting = "auto" | "webgl" | "dom";
export type AgentForwardingSetting = "perHost" | "never";
export type NewHostKeySetting = "ask" | "trust" | "refuse";

/** A variable a profile adds to the environment of what it starts. */
export interface EnvVar {
  name: string;
  /** May name others: `$HOME`, `${PATH}`, on Windows `%PATH%`. */
  value: string;
}

/** The groups of the Environments list (`sshterm_core::environments::Group`); containers have one for each engine. */
export type EnvironmentGroup = "local" | "wsl" | "visualStudio" | "unixTools" | "custom" | "container";

/** As Docker and Podman say it (`sshterm_core::containers::ContainerState`). */
export type ContainerState = "created" | "running" | "paused" | "restarting" | "removing" | "exited" | "dead";

/** A container of an engine on this computer (`sshterm_core::containers::Container`). */
export interface Container {
  id: string;
  name: string;
  image: string;
  state: ContainerState;
  exitCode: number | null;
  oomKilled: boolean;
  restarts: number;
  startedAt: number | null;
  finishedAt: number | null;
  /** `3000→3000`, or the container's port alone. */
  ports: string[];
  compose: { project: string; service: string; number: number } | null;
  /** The image's user and folder; empty where it sets none. */
  user: string;
  workdir: string;
  /** Asked of running containers only; `null` until known. */
  hasBash: boolean | null;
  /** The addresses it is reached at, where its engine says them (Proxmox LXC). */
  addresses?: string[];
  /** What holds it locked (Proxmox: `backup`, `migrate`, `snapshot`, …): nothing can be done to it until that is over. */
  lock?: string | null;
  /** What only a virtual machine has (Proxmox VM); absent or `null` for a container. */
  vm?: Machine | null;
}

/** What is known of a virtual machine besides what any container has (`sshterm_core::containers::Machine`). */
export interface Machine {
  /** Its config was read: without that, `serial`, `agent` and `template` say nothing. */
  configKnown: boolean;
  /** It has a serial port that is a socket: its console opens in a terminal. */
  serial: boolean;
  /** The guest agent is turned on in its config. */
  agent: boolean;
  /** Whether the agent answered when last asked for the addresses; `null`: not asked. */
  agentAnswers: boolean | null;
  template: boolean;
  /** Its memory and its boot disk, in MiB. */
  memoryMb: number | null;
  diskMb: number | null;
}

/** Something to do to a container from its list (`sshterm_core::containers::ContainerAction`). Which of them an engine offers is in `ContainerEngine.actions`. */
export type ContainerAction = "start" | "shutdown" | "restart" | "forceStop" | "suspend" | "resume";

/** Which shell a container profile opens. */
export type ContainerShell = { kind: "bashThenSh" } | { kind: "sh" } | { kind: "other"; command: string };

/** What a container profile follows and runs, and the container now there for it. */
export interface ContainerProfile {
  /** `compose:acme-api/api`, `name:redis`, or `id:101` where the engine numbers its containers (a Proxmox VMID). */
  target: string;
  project: string | null;
  service: string | null;
  current: Container | null;
  shell: ContainerShell;
  /** Empty for the image's. */
  user: string;
  root: boolean;
}

/** Something to do about an engine that did not answer. */
export type EngineAction = { kind: "openDockerDesktop" } | { kind: "tryAgain" } | { kind: "copyCommand"; command: string };

/** A container engine of this computer (`sshterm_core::environments::EngineView`). */
export interface ContainerEngine {
  /** `docker:desktop-linux`, `podman:rootless`. */
  id: string;
  kind: "docker" | "podman" | "proxmoxLxc" | "proxmoxVm";
  /** "Docker Desktop", "colima", "Docker", "Podman", "Proxmox LXC", "Proxmox VM". */
  name: string;
  context: string | null;
  connection: string | null;
  socket: string | null;
  rootless: boolean;
  machine: boolean;
  startWith: string | null;
  desktop: boolean;
  /** The saved host it runs on, over SSH; `null` on this computer. */
  host: Id | null;
  /** On a host: its command line runs with `sudo -n`. */
  sudo: boolean;
  version: string | null;
  /** Set when it did not list its containers. */
  problem: { reason: CoreError; actions: EngineAction[] } | null;
  running: number;
  stopped: number;
  /** What can be done to its containers. Left out by cores from before there was more than Start. */
  actions?: ContainerAction[];
  /** It tells of no changes itself: its list is asked again while it is on the screen (`containerLookAgain`). */
  askedAgain?: boolean;
  /** A shell in its containers runs as the container's own user only (Proxmox LXC: root). */
  ownUserOnly?: boolean;
  /** What opens in one of its containers is its console, not a shell run in it (a Proxmox VM's serial console): no shell, user or folder to choose. */
  console?: boolean;
}

/** Where a saved host stands for containers (`sshterm_core::containers::hosts::HostState`). */
export type HostContainersState =
  | { state: "notLooked" }
  | { state: "looking" }
  | { state: "looked"; checkedAt: number }
  | { state: "noEngine"; checkedAt: number }
  | { state: "failed"; checkedAt: number; problem: { reason: CoreError; actions: EngineAction[] } };

/** A saved host whose containers are listed, or could be (`sshterm_core::containers::hosts::HostLook`). Its engines are in `EnvironmentList.engines`. */
export type HostContainers = HostContainersState & {
  host: Id;
  label: string;
  /** A session to it is open: it is followed, and looked at again by itself. */
  session: boolean;
};

/** A profile as listed: something found on this computer with what the user changed about it, or one of the user's own. */
export interface EnvironmentProfile {
  id: Id;
  name: string;
  /** The name it was found under, when the user gave it another. */
  foundName: string | null;
  /** `null` for a profile of the user's own. */
  foundKey: string | null;
  group: EnvironmentGroup;
  /** Names a group the group alone does not: "Visual Studio 2022". */
  groupLabel: string | null;
  program: string;
  args: string;
  /** Empty for the home folder. */
  cwd: string;
  env: EnvVar[];
  version: string | null;
  /** `$SHELL`, `/etc/shells`, `registry`, `wsl.exe --list`, `vswhere`. */
  foundBy: string | null;
  hidden: boolean;
  /** Why it is hidden from the start: `dockerDesktop`. */
  hiddenWhy: string | null;
  inMenu: boolean;
  /** Found before and changed, but not found on the last look: removed since. */
  missing: boolean;
  firstChoice: boolean;
  wsl: { version: number | null; default: boolean } | null;
  lastOpenedAt: number | null;
  /** For a container: its engine's id. */
  engine: string | null;
  container: ContainerProfile | null;
}

export interface EnvironmentList {
  profiles: EnvironmentProfile[];
  /** What a new local tab opens; `null` when there is nothing to open. */
  defaultProfile: Id | null;
  checkedAt: number;
  /** `$SHELL` names something that is not there. */
  loginMissing: string | null;
  /** The container engines found, in the order they are listed. */
  engines: ContainerEngine[];
  /** The first look for containers is still going. */
  lookingForContainers: boolean;
  containersCheckedAt: number | null;
  /** The saved hosts whose containers are listed, or could be. */
  hosts: HostContainers[];
  /** Look on Hosts, while it is under way. */
  sweep: { done: number; total: number } | null;
}

/** What a profile starts (`sshterm_core::model::ProfileSource`). */
export type ProfileSource =
  | { kind: "found"; key: string }
  | { kind: "command"; program: string; args: string; cwd: string; env: EnvVar[] }
  | { kind: "container"; engine: string; target: string; shell: ContainerShell; user: string; root: boolean; cwd: string };

export interface ProfileInput {
  id?: Id;
  name: string;
  source: ProfileSource;
  /** `null` leaves it as found. */
  hidden: boolean | null;
  inMenu: boolean;
  makeDefault: boolean;
}

/** What the core starts with when there is no settings file. */
export const DEFAULT_SETTINGS: Settings = {
  general: {
    language: "system",
    appearance: "system",
    menuBar: true,
    keepRunning: true,
    reopenTabs: true,
    openAtLogin: false,
    localShell: "",
    askBeforeClosingTab: true,
    askBeforeQuitting: true,
    checkUpdates: true,
    uiScale: 100,
  },
  terminal: {
    font: "jetbrains-mono",
    fontSize: 13,
    colours: "match",
    cursor: "block",
    cursorBlink: false,
    scrollback: 10_000,
    optionIsMeta: false,
    askBeforeMultilinePaste: true,
    copyOnSelect: false,
    ligatures: false,
    bell: "flash",
    renderer: "auto",
    tabShows: { folder: true, program: true, branch: true, environment: true },
    shellIntegration: true,
  },
  connections: {
    keepAlive: true,
    keepAliveSeconds: 30,
    keepAliveMax: 3,
    reconnect: true,
    reconnectAttempts: 5,
    connectTimeoutSeconds: 15,
    useAgent: true,
    agentForwarding: "perHost",
    newHostKey: "ask",
  },
  newHost: { user: "", port: 22, keyId: null },
  vault: { lockOnSleep: true, lockWhenIdle: true, idleMinutes: 15, touchId: true, keepSessions: true },
};

export interface VaultLocation {
  file: string;
  keyKept: "keychain" | "credentialManager" | "secretService" | "androidKeystore" | "keyFile";
}

export interface Group {
  id: Id;
  name: string;
  updatedAt: number;
}

export interface HostSample {
  load: number | null;
  memoryPercent: number | null;
  uptimeSeconds: number | null;
  disk: { mount: string; percent: number } | null;
}

export type SerialConfig = {kind:"serial";baud:number;dataBits:number;stopBits:number;parity:"none"|"even"|"odd";flow:"none"|"hardware"|"software"};
export type HostTransport = {kind:"ssh"}|{kind:"telnet"}|SerialConfig;

/**
 * How a terminal on a host outlives a dropped connection (Host › Persistent
 * session): tmux or screen on the host, attached to again after a drop; Mosh
 * or Eternal Terminal, run on this computer, which reconnect and roam by themselves.
 */
export type PersistentSession = "off" | "tmux" | "screen" | "mosh" | "eternalTerminal";

/** A tmux or screen session on a host, as the inspector lists it. */
export interface RemoteSession {
  name: string;
  /** How many windows it has (tmux only). */
  windows: number | null;
  /** Whether a client is attached to it now. */
  attached: boolean;
  /** When it was started (tmux only). */
  createdAt: number | null;
}

/** Whether the clients of Mosh and Eternal Terminal are on this computer, and whether it can run them at all. */
export interface PersistentTools {
  mosh: boolean;
  et: boolean;
  supported: boolean;
}

export interface QuickSshTarget {
  address: string;
  port: number;
  username: string;
}

export interface Host {
  id: Id;
  label: string;
  address: string;
  port: number;
  username: string;
  hasPassword: boolean;
  keyId: Id | null;
  groupId: Id | null;
  jumpHostId: Id | null;
  tags: string[];
  color: string | null;
  /** Whether the `elti` command line and its MCP server may use this host. */
  agentAccess: boolean;
  agentGrant?: AgentGrant | null;
  /** Whether a terminal on this host forwards the SSH agent of this computer (where the settings allow it). */
  forwardAgent?: boolean;
  agentSocket?: string | null;
  containersSudo?: boolean;
  /** Whether a terminal on this host starts the shell with Elti's hooks (where the settings allow it); on unless turned off. */
  shellIntegration?: boolean;
  /** Whether a terminal on this host keeps a journal of its commands, as the shell's hooks report them; off unless turned on. */
  journal?: boolean;
  monitorOff?: boolean;
  transport?: HostTransport;
  persistentSession?: PersistentSession;
  lastConnectedAt: number | null;
  updatedAt: number;
}

export interface AgentGrant {
  id: Id;
  issuedAt: number;
  expiresAt: number;
  recordingFolder: string | null;
}

export interface TimedAgentAccess {
  grant: AgentGrant | null;
  events: { at: number; hostId: Id; grantId: Id; action: "granted" | "revoked" | "expired" }[];
}

export interface SshKey {
  enclave?: boolean;
  certificate?: { validAfter: number; validBefore: number | null; principals: string[] } | null;
  id: Id;
  name: string;
  publicKey: string;
  algorithm: string;
  fingerprint: string;
  hasPassphrase: boolean;
  updatedAt: number;
  /** When the key came into the vault; null for keys saved before this was kept. */
  addedAt: number | null;
  /** The private key needs a passphrase, saved in the vault or not. */
  encrypted: boolean;
  /** The size of an RSA key; null for kinds with a fixed size. */
  bits: number | null;
  /** The file the private key is read from each time; null when the vault keeps the key. */
  file: string | null;
}

/** The kinds of key Elti makes. */
export type KeyKind = "ed25519" | "rsa4096" | "secureEnclave";

export interface KeyGenerateOptions {
  kind?: KeyKind;
  passphrase?: string | null;
  /** Whether the vault keeps the passphrase; it does unless told not to. */
  savePassphrase?: boolean;
}

/** Where a snippet runs: the session in front (or a host picked each time), or its chosen hosts all at once. */
export type SnippetTarget = "currentTerminal" | "chosenHosts";

export interface SnippetParameter {
  defaultValue: string;
  hint: string;
}

export interface RecipeStep {
  script: string;
  requiresSuccess: boolean;
}

export interface SnippetPlan {
  parameters: Record<string, SnippetParameter>;
  steps: RecipeStep[];
}

export type RecipeHostState = "succeeded" | "failed" | "notReached" | "stopped" | "skipped";
export interface RecipeHostResult {
  hostId: Id;
  label: string;
  state: RecipeHostState;
  exitCode: number | null;
  outputTail?: string;
}

export interface RecipeResult {
  id: Id;
  startedAt: number;
  finishedAt: number | null;
  stopped: boolean;
  steps: RecipeHostResult[][];
}

export interface RecipeRequest {
  runId: Id;
  snippetId: Id;
  revision: number;
  hostIds: Id[];
  values: Record<string, string>;
}

export type RecipeEvent =
  | { type: "stepStarted"; index: number; hostIds: Id[] }
  | { type: "step"; index: number; event: RunEvent }
  | { type: "done"; ms: number };

export interface Snippet {
  id: Id;
  name: string;
  script: string;
  plan?: SnippetPlan | null;
  parameterValues?: Record<string, string>;
  recipeHistory?: RecipeResult[];
  runsOn: SnippetTarget;
  /** The hosts for "chosenHosts", in the order they were ticked. */
  hostIds: Id[];
  askBeforeRunning: boolean;
  /** When it was last started, in milliseconds. */
  lastRunAt: number | null;
  /** Where it was last started; empty for a local terminal. */
  lastRunHostIds: Id[];
  updatedAt: number;
}

export interface SnippetInput {
  id?: Id;
  name: string;
  script: string;
  plan?: SnippetPlan | null;
  runsOn: SnippetTarget;
  hostIds: Id[];
  askBeforeRunning: boolean;
}

export type ForwardKind = "local" | "remote" | "dynamic" | "kubernetes";

export interface KubeTarget {
  context: string;
  namespace: string;
  pod: string;
  container?: string;
}

export interface KubeContext {
  name: string;
  cluster: string;
  namespace: string;
}

export interface KubePod {
  name: string;
  phase: string;
  containers: { name: string; image: string; running: boolean }[];
  ports: number[];
}

export type KubeChange<T> =
  | { kind: "snapshot"; items: T[] }
  | { kind: "applied"; item: T }
  | { kind: "deleted"; name: string };

export type KubeEvent =
  | { type: "namespaces"; change: KubeChange<string> }
  | { type: "pods"; change: KubeChange<KubePod> }
  | { type: "failure"; scope: "namespaces" | "pods"; error: CoreError };

export type KubeLogEvent = { type: "ready" } | ArrayBuffer;

export interface PortForward {
  id: Id;
  label: string;
  hostId: Id;
  kind: ForwardKind;
  kubernetes?: KubeTarget;
  bindAddress: string;
  bindPort: number;
  destHost: string;
  destPort: number;
  /** Started by the app as it opens. */
  startOnLaunch: boolean;
  updatedAt: number;
}

export interface KnownHost {
  id: Id;
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
  publicKey: string;
  addedAt: number;
  /** When the host last showed a key of this type, checked against this one. */
  lastCheckedAt?: number | null;
  /** How many connections found this very key. */
  matched?: number;
  /** When the host last answered with a different key of this type; null once it shows this one again. */
  changedAt?: number | null;
  /** When the user last put a presented key in place of the saved one. */
  replacedAt?: number | null;
}

export interface Vault {
  discoveryLabels?: Record<Id,string>;
  /** Host id → the id of the source it came from. */
  discoveryOrigins?: Record<Id, Id>;
  groups: Group[];
  hosts: Host[];
  keys: SshKey[];
  snippets: Snippet[];
  forwards: PortForward[];
  knownHosts: KnownHost[];
}

export type SecretChange = { action: "keep" } | { action: "clear" } | { action: "set"; value: string };

export interface HostInput {
  id?: Id;
  label: string;
  address: string;
  port: number;
  username: string;
  password: SecretChange;
  keyId: Id | null;
  groupId: Id | null;
  jumpHostId: Id | null;
  tags: string[];
  color: string | null;
  agentAccess: boolean;
  /** Left out, the host keeps what it had. */
  forwardAgent?: boolean;
  agentSocket?: string | null;
  containersSudo?: boolean;
  shellIntegration?: boolean;
  journal?: boolean;
  monitorOff?: boolean;
  transport?: HostTransport;
  persistentSession?: PersistentSession;
}

export interface ForwardInput {
  id?: Id;
  label: string;
  hostId?: Id;
  kind: ForwardKind;
  kubernetes?: KubeTarget;
  bindAddress: string;
  bindPort: number;
  destHost: string;
  destPort: number;
  startOnLaunch: boolean;
}

/** A terminal tab of the main window, as the menu bar item's panel lists it. */
/** One line of the View or Help menu of the macOS menu bar (src/lib/commands.ts makes them, src-tauri/src/menu_commands.rs reads them). */
export type MenuEntry =
  | { kind: "item"; id: string; label: string; accelerator?: string }
  | { kind: "separator" }
  /** The system's own Enter Full Screen. */
  | { kind: "fullScreen"; label: string };

/** The View and Help menus, as the main window says them. */
export interface MenuSpec {
  view: { title: string; items: MenuEntry[] };
  help: { title: string; items: MenuEntry[] };
}

export interface TraySession {
  tabId: string;
  title: string;
  /** The colour label of the host in front; `null` for this computer. */
  color: string | null;
  /** When it opened, in milliseconds since the epoch. */
  since: number | null;
}

/** What the menu bar item's panel asks the shell to do: go to a tab, connect to a host, open a place, quit. */
export type TrayAction = "tab" | "host" | "open" | "forwards" | "settings" | "quit";

export type ForwardStatus =
  | { state: "stopped" }
  | { state: "starting" }
  /** `since`: when it started, in milliseconds since the epoch. */
  | { state: "active"; since: number }
  | { state: "failed"; error: CoreError };

export interface ImportCandidate {
  alias: string;
  /** `user@address`, with `:port` when it is not 22; empty for a pattern. */
  target: string;
  jump: string | null;
  keyFile: string | null;
  state: "ready" | "gitRemote" | "exists" | "pattern";
}

export interface ImportChoice {
  aliases: string[];
  copyKeys: boolean;
  group: string | null;
}

export interface ImportReport {
  imported: number;
  skipped: number;
  keys: number;
  notes: CoreError[];
}

export type ClientImportSource = "termius" | "putty" | "mobaXterm" | "secureCrt" | "royalTsx" | "iTerm2";
export interface ClientImportLocation {
  source: ClientImportSource;
  path: string | null;
}

export interface ClientImportRow {
  name: string;
  address: string;
  user: string;
  port: number;
  group: string;
  jump: string;
  jumpIndex: number | null;
  key: string | null;
  forwards: number;
  duplicate: boolean;
}

export interface ClientImportPreview {
  revision: string;
  hosts: ClientImportRow[];
  snippets: { name: string; duplicate: boolean }[];
  skipped: number;
}

export interface ClientImportChoice {
  revision: string;
  hosts: number[];
  snippets: number[];
  copyKeys: boolean;
  passphrases: Record<string, string>;
}

export interface ClientImportReport {
  imported: number;
  keys: number;
  snippets: number;
  forwards: number;
  skipped: number;
}

/** One entry of `~/.ssh/known_hosts`, as the import would take it. */
export interface KnownHostCandidate {
  /** Line in the file, from 1. */
  line: number;
  /** The address, or the vault address a hashed name stands for; empty for a hashed name that matches none. */
  host: string;
  port: number;
  hashed: boolean;
  /** Empty when the key cannot be read. */
  algorithm: string;
  fingerprint: string;
  state: "ready" | "known" | "differs" | "conflict" | "revoked" | "hashed" | "pattern" | "marker" | "unreadable";
}

export interface KnownHostPick {
  host: string;
  port: number;
  fingerprint: string;
}

export interface KnownHostsReport {
  imported: number;
  /** Picked but no longer there to import: the file or the vault changed since the preview. */
  skipped: number;
}

export interface FileEntry {
  name: string;
  path: string;
  kind: "dir" | "file" | "symlink" | "other";
  isLink: boolean;
  size: number;
  modified: number | null;
  permissions: number | null;
}

export interface TransferProgress {
  id: Id;
  state: "running" | "done" | "failed" | "cancelled";
  transferred: number;
  total: number;
  current: string;
  error: CoreError | null;
  /** When a transfer stopped part way through a file: the `.part` file that keeps what arrived of it. */
  partial: string | null;
  /** How much of `transferred` an earlier attempt had copied, so was not moved now. */
  resumed?: number;
  /** The free name the copy got when it keeps both; `null` when it has its own name. */
  savedAs?: string | null;
}

/**
 * What a transfer does where its name is already taken: write over it, or
 * copy under the first free name of "name 2", "name 3", … and never replace.
 */
export type OnExisting = "replace" | "keepBoth";

/**
 * What a download does with a file that lands on the same name here as an
 * earlier file of the same download (README and Readme on a disk that does
 * not tell case apart): leave it out, number it, or copy it over the first.
 */
export type Collision = "skip" | "keepBoth" | "replace";

/** A file of a download that lands on the same name here as an earlier one of it. */
export interface BatchClash {
  /** The later file, on the server. */
  path: string;
  /** The earlier file it lands on, on the server. */
  landsOn: string;
  /** Where the earlier file goes here. */
  target: string;
  entry: FileEntry;
  other: FileEntry;
}

export interface HostKeyRequest {
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
  knownWithOtherKey: boolean;
}

/** A host answered with another key than the one saved for it. Nothing has been sent to it yet. */
export interface HostKeyChangedRequest {
  host: string;
  port: number;
  /** The vault's name for the host. */
  label: string;
  algorithm: string;
  knownHostId: Id;
  savedFingerprint: string;
  /** When the saved key was trusted. */
  savedAt: number;
  offeredFingerprint: string;
}

export interface AuthPrompt {
  /** The same for every round of one question; the sheet stays open until the question closes. */
  question: Id;
  target: string;
  /** The vault's name for the host. */
  host: string;
  user: string;
  /** A password (again, after a wrong one), the server's own questions, or the passphrase of the host's key (again, after a wrong one). */
  kind: "touch" | "password" | "passwordAgain" | "server" | "serverAgain" | "passphrase" | "passphraseAgain";
  /** For a password: tries left, this one included. */
  triesLeft: number | null;
  /** For the server's questions: the key it accepted before asking, if it did. */
  afterKey: string | null;
  /** For the server's questions, its name for them; may be empty. */
  title: string;
  instructions: string;
  fields: { label: string; secret: boolean }[];
  canRemember: boolean;
  /** For a passphrase: the vault's name for the key it unlocks. */
  keyName: string | null;
  /** For a passphrase: the file the key is read from, when the vault does not keep it. */
  keyFile: string | null;
}

/**
 * What a sign-in question is answered with. `remember` saves the password or
 * passphrase in the vault; `keep` keeps a key unlocked in memory until Elti
 * quits or the vault locks.
 */
export interface AuthReply {
  values: string[];
  remember: boolean;
  keep?: boolean;
}

/** A question from the core that blocks a connection attempt until answered. */
export type Question =
  | { kind: "hostKey"; id: Id; request: HostKeyRequest }
  | { kind: "auth"; id: Id; prompt: AuthPrompt }
  | { kind: "hostKeyChanged"; id: Id; request: HostKeyChangedRequest };

export type Answer =
  | { kind: "hostKey"; accept: boolean; remember: boolean }
  | { kind: "auth"; reply: AuthReply | null }
  | { kind: "hostKeyChanged"; replace: boolean };

/** Terminal output arrives as raw bytes, everything else as an object. */
export interface CastData { header: { width: number; height: number }; events: [number, string, string][] }

/** Where in a recording something happened (`sshterm_core::journal::CastMoment`): its segment, and the seconds into it. */
export interface CastMoment {
  path: string;
  at: number;
}

/**
 * A command in a session's journal (`sshterm_core::journal::Entry`), as the shell's hooks reported it: sent when it
 * starts and again when it ends. Times are milliseconds since 1970; `exitCode` `null` while it runs, or when the session
 * ended under it.
 */
export interface JournalEntry {
  journal: string;
  id: number;
  command: string;
  /** The line was longer than the journal keeps: `command` is its start, ending in "…", and is never run again. */
  truncated?: boolean;
  startedAt: number;
  endedAt: number | null;
  exitCode: number | null;
  folder: string | null;
  host: string;
  cast: CastMoment | null;
  /** The journal's file. */
  file: string | null;
}

export type TerminalMessage =
  | ArrayBuffer
  /**
   * `withoutStatus`: the server closed the session without an exit status while the connection held; `signal`, the
   * signal that ended the shell, when the server said.
   */
  | { type: "closed"; exitCode: number | null; error: CoreError | null; withoutStatus?: boolean; signal?: string | null }
  /** A line of Elti's own before the output: `noBash`. */
  | { type: "note"; note: CoreError }
  /** What runs in a local terminal changed: the program in its foreground (`null` at the prompt), and its folder where known. */
  | { type: "process"; program: string | null; cwd: string | null }
  /** A command of the session's journal, when the host keeps one. */
  | { type: "journal"; entry: JournalEntry }
  | ConnectEvent;

/** Where a repository's HEAD points (`sshterm_core::git::GitHead`): a branch, or the short commit of a detached HEAD. */
export interface GitHead {
  name: string;
  detached: boolean;
}

/** A step of connecting (`sshterm_core::ssh::progress::Step`). */
export type ConnectStepKind = "reach" | "hostKey" | "signIn" | "question" | "shell" | "files";
export type ConnectStepState = "pending" | "running" | "done" | "failed";
export type ConnectOutcome =
  | { kind: "matched" }
  | { kind: "trusted" }
  | { kind: "trustedOnce" }
  | { kind: "key"; name: string }
  | { kind: "password" }
  | { kind: "agent" }
  | { kind: "keyThenQuestion"; name: string }
  | { kind: "replaced" };

export interface ConnectStep {
  kind: ConnectStepKind;
  /** The vault's name for the host the step is about. */
  host: string;
  address: string;
  port: number;
  user: string;
  /** The jump host this one is reached through. */
  via: string | null;
  /** About the host the tab is for, not one of its jump hosts. */
  target: boolean;
  state: ConnectStepState;
  /** How long it took, once over. */
  ms: number | null;
  outcome: ConnectOutcome | null;
  error: CoreError | null;
}

/** A line of the connection log: what happened (`connect.log.<code>`) and when. */
export interface ConnectLogLine {
  /** Milliseconds since the epoch. */
  at: number;
  code: string;
  args: Record<string, string>;
  error?: CoreError;
}

/** What the core says while connecting, and how quickly an open connection answers. */
export type ConnectEvent =
  | { type: "steps"; steps: ConnectStep[] }
  | { type: "log"; line: ConnectLogLine }
  | { type: "latency"; ms: number }
  | { type: "noReply"; seconds: number };

/** What "Install Command-Line Tool…" did, or what has the name `elti` already. */
export type CliInstall =
  | {
      state: "installed";
      /** The link: what to type, and what MCP clients are given. */
      path: string;
      /** The binary inside this copy of the app that the link points at. */
      target: string;
      change: "created" | "repointed" | "replaced" | "unchanged";
      /** How to put the link's directory on the PATH; null when it is there. */
      pathHint: {
        /** False when the shell did not answer and the hint is a precaution. */
        checked: boolean;
        dir: string;
        line: string;
        file: string | null;
        /** A command to run once, not a line for a start-up file. */
        once: boolean;
      } | null;
    }
  | { state: "occupied"; path: string; linksTo: string | null };

/** What last locked or unlocked the vault (`sshterm_core::vault::lock::LockEvent`). */
export type LockEvent = "opened" | "touchId" | "password" | "manual" | "sleep" | "idle";

/** Touch ID (a Mac, an iPhone with a home button), Face ID, or Android's fingerprint or face unlock. */
export type Biometry = "touchId" | "faceId" | "fingerprint" | "face";

/** The vault's lock (`src-tauri/src/lock.rs`), also the payload of the `vault-lock` event. */
export interface VaultLock {
  locked: boolean;
  /** Milliseconds since the Unix epoch. */
  since: number;
  how: LockEvent;
  /** "system": macOS asks (Touch ID, the account password); "password": the vault's own. */
  unlockWith: "system" | "password";
  /** The Mac has Touch ID ready; a phone, Face ID, Touch ID or a fingerprint. */
  touchId: boolean;
  /** Which, when `touchId` (`src-tauri/src/lock.rs`): the words a phone shows depend on it. Absent from older cores. */
  biometry?: Biometry | null;
  /** The vault has a password of its own. */
  passwordSet: boolean;
  /** There is a way back in, so the vault may be locked. */
  canLock: boolean;
  /** In the event: locking closed the sessions and stopped the tunnels. */
  closedSessions: boolean;
}

/** What importing an export added to the vault or brought up to date. */
export interface ImportSummary {
  groups: number;
  hosts: number;
  keys: number;
  snippets: number;
  forwards: number;
  /** Environment profiles of the user's own. */
  profiles: number;
  knownHosts: number;
  /** Records the vault had already. */
  unchanged: number;
  /** Host keys in the file for hosts known here by another key; the vault's own were kept. */
  knownHostConflicts: number;
}

/** How a run went on one host (`sshterm_core::exec::HostOutcome`). */
export type HostOutcome =
  /** The command ended: with an exit code, by a signal, or (neither) without the server saying how. */
  | {
      kind: "exited";
      exitCode: number | null;
      signal: string | null;
      /** It failed the way a command does that wanted a password, or a terminal to ask on (`sshterm_core::exec::WantedInput`). */
      wantedInput: "password" | "terminal" | null;
    }
  /** No connection: the command was not sent. */
  | { kind: "notReached"; error: CoreError }
  /** The command was sent, then the connection was lost or the server refused it. */
  | { kind: "failed"; error: CoreError }
  /** The run was stopped; `sent`: the command may still be running on the host. */
  | { kind: "stopped"; sent: boolean };

/** What a run on several hosts says as it goes, by host id (`sshterm_core::exec::RunEvent`). */
export type RunEvent =
  | { type: "running"; host: Id }
  /** The output has stood still on what reads like a question: the command may be waiting for an answer. */
  | { type: "waiting"; host: Id }
  /** More output; with `reset`, the whole kept tail in place of what came before. */
  | { type: "output"; host: Id; text: string; reset: boolean }
  /** `ms` since the run started. */
  | { type: "finished"; host: Id; ms: number; outcome: HostOutcome }
  /** Every host is done: always the last event. */
  | { type: "done"; ms: number };

export { Channel };

export const api = {
  appInfo: () => invoke<AppInfo>("app_info"),
  promptAnswer: (id: Id, answer: Answer) => invoke<void>("prompt_answer", { id, answer }),
  cliInstall: (replace: boolean) => invoke<CliInstall>("cli_install", { replace }),

  settings: () => invoke<Settings>("settings_get"),
  themePick: () => invoke<{name:string;text:string}|null>("theme_pick"),
  themeExport: (text:string) => invoke<void>("theme_export",{text}),
  settingsSave: (settings: Settings) => invoke<Settings>("settings_set", { settings }),
  settingsOpen: () => invoke<void>("settings_open"),
  /** Quits Elti, tunnels and all. */
  appQuit: () => invoke<void>("app_quit"),
  /** Every environment profile; with `again` the computer is looked at anew (Refresh). */
  environments: (again = false) => invoke<EnvironmentList>("environments_list", { again }),
  profileSave: (input: ProfileInput) => invoke<Id>("profile_save", { input }),
  /** `foundKey` names a found profile that has no record yet. */
  profileHide: (id: Id, foundKey: string | null, hidden: boolean) => invoke<void>("profile_hide", { id, foundKey, hidden }),
  /** Deletes a profile of the user's own; for a found one, forgets what was changed about it. */
  profileDelete: (id: Id) => invoke<void>("profile_delete", { id }),
  /** `null` goes back to the profile found first. */
  profileSetDefault: (id: Id | null) => invoke<void>("profile_set_default", { id }),
  /** Starts the stopped container a profile follows (Start and Reopen). */
  containerStart: (profile: Id) => invoke<void>("container_start", { profile }),
  /** Does `action` to the container a profile follows: only what its engine offers. Returns when it is done, which a shutdown may take a minute for. */
  containerAction: (profile: Id, action: ContainerAction) => invoke<void>("container_action", { profile, action }),
  /** Asks a host again for what its engines do not tell by themselves, over a connection open to it anyway; nothing without one. */
  containerLookAgain: (host: Id) => invoke<void>("container_look_again", { host }),
  /** Look on <host> / Look Again: over an open session, or a connection of its own. */
  containerLookHost: (host: Id) => invoke<void>("container_look_host", { host }),
  /** Look on Hosts: every saved host, four at a time; how far it got comes with the list. */
  containerLookHosts: () => invoke<void>("container_look_hosts"),
  containerLookCancel: () => invoke<void>("container_look_cancel"),
  kubeContexts: () => invoke<{ current: string | null; contexts: KubeContext[] }>("kube_contexts"),
  kubeWatch: (context: string, namespace: string, attempt: Id, events: Channel<KubeEvent>) =>
    invoke<void>("kube_watch", { context, namespace, attempt, events }),
  kubeLogs: (target: KubeTarget, previous: boolean, attempt: Id, events: Channel<KubeLogEvent>) =>
    invoke<void>("kube_logs", { target, previous, attempt, events }),
  terminalOpenKube: (target: KubeTarget, cols: number, rows: number, events: Channel<TerminalMessage>, attempt: Id) =>
    invoke<Id>("terminal_open_kube", { target, cols, rows, events, attempt }),
  dockerDesktopOpen: () => invoke<void>("docker_desktop_open"),
  /** Snap Layouts for the main window, from the Maximize button the page draws on Windows 11. */
  windowSnapLayouts: () => invoke<void>("window_snap_layouts"),
  /** The window's system menu (Restore, Move, Size, Minimize, Maximize, Close) at a point of the page, on Windows. */
  windowSystemMenu: (x: number, y: number) => invoke<void>("window_system_menu", { x, y }),
  vaultLocation: () => invoke<VaultLocation>("vault_location"),
  /** The terminal tabs the menu bar item's panel lists; it reads the vault itself, again when this is said. */
  /** The View and Help menus of the macOS menu bar; nothing happens elsewhere. */
  menuCommands: (spec: MenuSpec) => invoke<void>("menu_commands", { spec }),
  /** Draws this window's page at `percent` of its size (90 to 125); the window's smallest size follows. */
  windowScale: (percent: number) => invoke<void>("window_scale", { percent }),
  /** Puts this window on the whole screen, or back. */
  windowFullScreen: () => invoke<void>("window_full_screen"),
  trayUpdate: (sessions: TraySession[]) => invoke<void>("tray_update", { sessions }),
  /** The menu bar item's panel: the sessions the main window last said were open. */
  traySessions: () => invoke<TraySession[]>("tray_sessions"),
  /** Something chosen in the panel; the panel goes, and the shell does it. */
  trayPanelAct: (action: TrayAction, id: string | null = null) => invoke<void>("tray_panel_act", { action, id }),
  /** Esc in the panel. */
  trayPanelHide: () => invoke<void>("tray_panel_hide"),
  /** How tall the panel's page is, in CSS pixels: the window takes that. */
  trayPanelResize: (height: number) => invoke<void>("tray_panel_resize", { height }),

  vault: () => invoke<Vault>("vault_snapshot"),
  hostMonitor: (id: Id) => invoke<HostSample | null>("host_monitor", { id }),
  serialPorts: () => invoke<string[]>("serial_ports"),
  terminalBreak: (id:Id) => invoke<void>("terminal_break",{id}),
  discoverySources: () => invoke<import("./discovery").Source[]>("sources"),
  sourceSave: (source:import("./discovery").Source & {token:string}) => invoke<void>("source_save", {source}),
  /** Forgets a source; with `removeHosts`, the hosts it brought are deleted too. */
  sourceForget: (id:Id, removeHosts = false) => invoke<void>("source_forget",{id, removeHosts}),
  /** Changes a saved source; a token left out stays as saved. */
  sourceUpdate: (id: Id, edit: import("./discovery").SourceEdit) => invoke<void>("source_update", { id, edit }),
  /**
   * Asks a source for its hosts and says how many it shows; no source and no
   * host is saved. With `source` (a form) nothing at all is written, and its
   * empty token stands for the saved one, which goes to another address than
   * the saved one only with `sendSavedToken`; with `id` alone the saved source is
   * asked and how it ended is noted on it. `attempt` stops it ([`sourceCheckCancel`]).
   */
  sourceCheck: (attempt: Id, id: Id | null, source: import("./discovery").SourceDraft | null, sendSavedToken = false) =>
    invoke<import("./discovery").Checked>("source_check", { attempt, id, source, sendSavedToken }),
  /** Stops a check or a preview under way: it then fails with `discoveryCancelled`. */
  sourceCheckCancel: (attempt: Id) => invoke<void>("source_check_cancel", { attempt }),
  /** What a source not saved yet would bring. It stays unsaved until its hosts are imported ([`sourceApply`]). */
  sourcePreviewDraft: (source: import("./discovery").SourceDraft, attempt: Id) =>
    invoke<import("./discovery").Batch>("source_preview_draft", { source, attempt }),
  sourcePeriodic: (id:Id,on:boolean) => invoke<void>("source_periodic",{id,on}),
  sourcePreview: (id:Id, attempt?: Id) => invoke<import("./discovery").Batch>("source_preview",{id, attempt}),
  sourceApply: (id:Id,nonce:Id,selected:string[],remove:string[]) => invoke<void>("source_apply",{id,nonce,selected,remove}),
  awsProfiles: () => invoke<string[]>("aws_profiles"),
  hostSave: (input: HostInput) => invoke<Host>("host_save", { input }),
  hostDelete: (id: Id) => invoke<void>("host_delete", { id }),
  agentAccessGet: (host: Id) => invoke<TimedAgentAccess>("agent_access_get", { host }),
  agentAccessGrant: (host: Id, minutes: number, recordingFolder: string | null) =>
    invoke<TimedAgentAccess>("agent_access_grant", { host, minutes, recordingFolder }),
  agentAccessRevoke: (host: Id) => invoke<TimedAgentAccess>("agent_access_revoke", { host }),
  groupSave: (input: { id?: Id; name: string }) => invoke<Group>("group_save", { input }),
  groupDelete: (id: Id) => invoke<void>("group_delete", { id }),
  /** With `savePassphrase` false the passphrase is checked and not kept: Elti asks for it at sign-in. */
  keyImport: (input: { name: string; privateKey: string; passphrase: string | null; savePassphrase?: boolean }) =>
    invoke<SshKey>("key_import", { input }),
  /** With `keepInFile` the vault keeps only where the key is, and reads it from there each time. */
  keyImportFile: (path: string, passphrase: string | null, options: { savePassphrase?: boolean; keepInFile?: boolean } = {}) =>
    invoke<SshKey>("key_import_file", { path, passphrase, ...options }),
  /** Ed25519 by default; with a passphrase the key is encrypted, and the vault keeps the passphrase unless told not to. */
  keyGenerate: (name: string, options: KeyGenerateOptions = {}) =>
    invoke<SshKey>("key_generate", { name, ...options }),
  readCertificate: (path: string) => invoke<string>("read_certificate", { path }),
  knownAgentSockets: () => invoke<string[]>("known_agent_sockets"),
  keyCertificate: (id: Id, certificate: string | null) => invoke<SshKey>("key_certificate", { id, certificate }),
  keyRename: (id: Id, name: string) => invoke<SshKey>("key_rename", { id, name }),
  keyDelete: (id: Id) => invoke<void>("key_delete", { id }),
  /** Signs in to the host and adds the public key to its `authorized_keys`. */
  keyInstall: (keyId: Id, hostId: Id) => invoke<"added" | "alreadyThere">("key_install", { keyId, hostId }),
  /** Writes the private key to `path` and the public key to `path`.pub. */
  keyExport: (id: Id, path: string) => invoke<void>("key_export", { id, path }),
  snippetSave: (input: SnippetInput) => invoke<Snippet>("snippet_save", { input }),
  /** Notes that a snippet was just started on these hosts; none for a local terminal. */
  recipeRun: (request: RecipeRequest, events: Channel<RecipeEvent>) => invoke<void>("recipe_run", { request, events }),
  snippetRanWithParameters: (id: Id, hostIds: Id[], values: Record<string, string>) =>
    invoke<Snippet>("snippet_ran_with_parameters", { id, hostIds, values }),
  snippetRan: (id: Id, hostIds: Id[]) => invoke<Snippet>("snippet_ran", { id, hostIds }),
  snippetDelete: (id: Id) => invoke<void>("snippet_delete", { id }),
  forwardSave: (input: ForwardInput) => invoke<PortForward>("forward_save", { input }),
  forwardDelete: (id: Id) => invoke<void>("forward_delete", { id }),
  knownHostDelete: (id: Id) => invoke<void>("known_host_delete", { id }),
  /** Imports everything, or with `choice` only the hosts picked from the preview. */
  clientImportPreview: (location: ClientImportLocation) => invoke<ClientImportPreview>("client_import_preview", { location }),
  clientImportApply: (location: ClientImportLocation, choice: ClientImportChoice) =>
    invoke<ClientImportReport>("client_import_apply", { location, choice }),
  sshConfigImport: (choice?: ImportChoice) => invoke<ImportReport>("ssh_config_import", { choice: choice ?? null }),
  sshConfigPreview: () => invoke<ImportCandidate[]>("ssh_config_preview"),
  /** What `~/.ssh/known_hosts` holds; the file is only read. */
  knownHostsPreview: () => invoke<KnownHostCandidate[]>("known_hosts_preview"),
  knownHostsImport: (picks: KnownHostPick[]) => invoke<KnownHostsReport>("known_hosts_import", { picks }),

  /** `attempt` names the attempt for `connectCancel`. */
  castRead: (path: string) => invoke<CastData>("cast_read", { path }),
  castExport: (path: string, destination: string) => invoke<void>("cast_export", { path, destination }),
  /** The journal's commands to a file: CSV or JSON, as its name ends. */
  journalExport: (entries: JournalEntry[], destination: string) => invoke<void>("journal_export", { entries, destination }),
  castStart: (id: Id, folder: string, cols: number, rows: number, input: boolean) => invoke<void>("cast_start", { id, folder, size:{cols,rows}, input }),
  castStop: (id: Id) => invoke<void>("cast_stop", { id }),
  castActive: (id: Id) => invoke<boolean>("cast_active", { id }),
  /** `recordFolder`: record from the first byte there. `session`: the tmux or screen session to attach to on a host with one (`null`: the default one). */
  terminalOpenQuickSsh: (target: QuickSshTarget, cols: number, rows: number, events: Channel<TerminalMessage>, attempt: Id) =>
    invoke<Id>("terminal_open_quick_ssh", { target, cols, rows, events, attempt }),
  terminalOpenSsh: (hostId: Id, cols: number, rows: number, events: Channel<TerminalMessage>, attempt?: string, recordFolder?: string, session?: string | null) =>
    invoke<Id>("terminal_open_ssh", { hostId, cols, rows, events, attempt: attempt ?? null, ...(recordFolder ? { recordFolder } : {}), session: session ?? null }),
  /** The tmux or screen sessions on a host, as its persistent session is set; none for the other kinds. */
  persistentSessions: (hostId: Id) => invoke<RemoteSession[]>("persistent_sessions", { hostId }),
  persistentTools: () => invoke<PersistentTools>("persistent_tools"),
  /** Gives up on a connection still being made: its command fails with `cancelled`, its questions close. */
  connectCancel: (attempt: string) => invoke<void>("connect_cancel", { attempt }),
  /** `profile` `null`: the one new local tabs open. */
  terminalOpenLocal: (profile: Id | null, cols: number, rows: number, events: Channel<TerminalMessage>) =>
    invoke<Id>("terminal_open_local", { profile, cols, rows, events }),
  terminalWrite: (id: Id, data: string) => invoke<void>("terminal_write", { id, data }),
  terminalResize: (id: Id, cols: number, rows: number) => invoke<void>("terminal_resize", { id, cols, rows }),
  terminalClose: (id: Id) => invoke<void>("terminal_close", { id }),
  /** The Git branch a folder on this computer is on, read from the repository's HEAD; `null` outside a repository. */
  gitHead: (path: string) => invoke<GitHead | null>("git_head", { path }),

  localList: (path: string) => invoke<FileEntry[]>("local_list", { path }),
  phoneFilesRoot: () => invoke<string>("phone_files_root"),
  phoneFilesImport: (tab: Id) => invoke<FileEntry[]>("phone_files_import", { tab }),
  phoneFilesExport: (path: string) => invoke<void>("phone_files_export", { path }),
  phoneFilesCleanup: (tab: Id) => invoke<void>("phone_files_cleanup", { tab }),
  /** On a phone: the journal's commands to a document the system's save dialog places, CSV or JSON as `name` ends; false when cancelled. */
  phoneJournalExport: (entries: JournalEntry[], name: string) => invoke<boolean>("phone_journal_export", { entries, name }),
  /** On Android: Elti out of the way, its sessions and tunnels still open (the system's Back from its first screen). */
  phoneToBackground: () => invoke<void>("phone_to_background"),
  /**
   * For each of `names`, what in the local folder `path` it would land on: the same name, or
   * one its file system takes as the same ("Readme" for "README" on APFS or NTFS, NFC for NFD).
   */
  localClashes: (path: string, names: string[]) => invoke<(FileEntry | null)[]>("local_clashes", { path, names }),
  /** The steps of connecting arrive on `progress` as they go. */
  sftpOpen: (hostId: Id, progress: Channel<ConnectEvent> = new Channel<ConnectEvent>(), attempt?: string) =>
    invoke<{ id: Id; home: string }>("sftp_open", { hostId, progress, attempt: attempt ?? null }),
  sftpClose: (id: Id) => invoke<void>("sftp_close", { id }),
  fileToolsAvailable: () => invoke<FileTools>("file_tools_available"),
  fileEditOpen: (id: Id, path: string, watchId: Id, events: Channel<EditEvent>) =>
    invoke<void>("file_edit_open", { id, path, watchId, events }),
  fileEditAction: (id: Id, watchId: Id, action: EditAction) =>
    invoke<void>("file_edit_action", { id, watchId, action }),
  fileEditStop: (id: Id, watchId: Id) => invoke<void>("file_edit_stop", { id, watchId }),
  fileCompare: (id: Id, path: string, other: CompareSource, attempt: Id) =>
    invoke<Comparison | null>("file_compare", { id, path, other, attempt }),
  sftpList: (id: Id, path: string) => invoke<FileEntry[]>("sftp_list", { id, path }),
  sftpMkdir: (id: Id, path: string) => invoke<void>("sftp_mkdir", { id, path }),
  sftpRename: (id: Id, from: string, to: string) => invoke<void>("sftp_rename", { id, from, to }),
  /** Sets the read, write and run bits (`mode & 0o777`) of a file on the server. */
  sftpChmod: (id: Id, path: string, mode: number) => invoke<void>("sftp_chmod", { id, path, mode }),
  sftpRemove: (id: Id, path: string) => invoke<void>("sftp_remove", { id, path }),
  sftpUpload: (
    id: Id,
    transferId: Id,
    localPath: string,
    remoteDir: string,
    progress: Channel<TransferProgress>,
    /** A stopped upload of the same thing to carry on from. */
    resumeFrom: Id | null = null,
    /** What happens where the name is taken; replacing, unless it says to keep both. */
    onExisting: OnExisting = "replace",
  ) => invoke<void>("sftp_upload", { id, transferId, localPath, remoteDir, resumeFrom, progress, onExisting }),
  sftpDownload: (
    id: Id,
    transferId: Id,
    remotePath: string,
    localDir: string,
    progress: Channel<TransferProgress>,
    /** A stopped download of the same thing to carry on from. */
    resumeFrom: Id | null = null,
    onExisting: OnExisting = "replace",
    /** What to do with files that land on an earlier one's name, by their path on the server. */
    collisions: Record<string, Collision> = {},
  ) =>
    invoke<void>("sftp_download", { id, transferId, remotePath, localDir, resumeFrom, progress, onExisting, collisions }),
  /** Files of a download that land on the same name here as an earlier one of it, in the order they are copied. */
  sftpDownloadClashes: (id: Id, remotePaths: string[], localDir: string) =>
    invoke<BatchClash[]>("sftp_download_clashes", { id, remotePaths, localDir }),
  sftpCancel: (transferId: Id) => invoke<void>("sftp_cancel", { transferId }),
  /** Deletes the `.part` file a stopped transfer left behind. */
  sftpDiscard: (transferId: Id) => invoke<void>("sftp_discard", { transferId }),
  /** Bytes free for this user where `path` is on the server; `null` when the server cannot say. */
  sftpSpace: (id: Id, path: string) => invoke<number | null>("sftp_space", { id, path }),

  /** Runs `command` on every host at once, without a terminal; it resolves after the `done` event. */
  execRun: (run: string, hostIds: Id[], command: string, events: Channel<RunEvent>) =>
    invoke<void>("exec_run", { run, hostIds, command, events }),
  /** Stops a run: connections being made are given up on, their questions withdrawn, commands cut off. */
  execStop: (run: string) => invoke<void>("exec_stop", { run }),

  forwardStart: (id: Id) => invoke<void>("forward_start", { id }),
  forwardStop: (id: Id) => invoke<void>("forward_stop", { id }),
  forwardStatuses: () => invoke<Record<Id, ForwardStatus>>("forward_statuses"),

  vaultLockStatus: () => invoke<VaultLock>("vault_lock_status"),
  vaultLock: () => invoke<VaultLock>("vault_lock"),
  /** On macOS the system asks for Touch ID or the account password; elsewhere `password` is the vault's own. */
  vaultUnlock: (password: string | null = null) => invoke<VaultLock>("vault_unlock", { password }),
  /** A window was used: the time without use starts again. */
  vaultTouch: () => invoke<void>("vault_touch"),
  /** Sets the vault's own unlock password, or with `null` removes it. */
  vaultUnlockPassword: (password: string | null) => invoke<VaultLock>("vault_unlock_password", { password }),
  /** Writes the whole vault to `path`, encrypted with `password`. */
  vaultExport: (path: string, password: string) => invoke<void>("vault_export", { path, password }),
  vaultImport: (path: string, password: string) => invoke<ImportSummary>("vault_import", { path, password }),
  vaultErase: () => invoke<void>("vault_erase"),

  // Sync (Settings › Sync, `sshterm_core::sync`).
  syncStatus: () => invoke<SyncStatus>("sync_status"),
  /** Folders of cloud drives found on this device, to offer first. */
  syncCloudFolders: () => invoke<CloudFolder[]>("sync_cloud_folders"),
  /** Whether a storage holds Elti's sync already (join it) or not (start one). */
  syncInspect: (storage: SyncStorage) => invoke<SyncInspection>("sync_inspect", { storage }),
  /** Starts a new sync from this device; returns the recovery phrase, shown once. */
  syncStart: (storage: SyncStorage, name: string) => invoke<string[]>("sync_start", { storage, name }),
  syncJoinPhrase: (storage: SyncStorage, name: string, phrase: string) => invoke<void>("sync_join_phrase", { storage, name, phrase }),
  /** The new device's side: a code to show on it; `syncPairWait` resolves once the other device says yes. */
  syncPairBegin: (storage: SyncStorage, name: string) => invoke<SyncPairingStart>("sync_pair_begin", { storage, name }),
  syncPairWait: () => invoke<void>("sync_pair_wait"),
  /** Stops waiting for the other device, on either side. */
  syncPairCancel: () => invoke<void>("sync_pair_cancel"),
  /** The side of a device that syncs: finds the new device by the code it shows. */
  syncPairLookup: (code: string) => invoke<SyncPairingAsk>("sync_pair_lookup", { code }),
  /** Says yes to the device last looked up; a Mac or phone asks its owner first. */
  syncPairApprove: () => invoke<void>("sync_pair_approve"),
  syncNow: () => invoke<SyncStatus>("sync_now"),
  syncRename: (name: string) => invoke<SyncStatus>("sync_rename", { name }),
  syncRemoveDevice: (id: string) => invoke<SyncStatus>("sync_remove_device", { id }),
  /** A new recovery phrase in place of the old one, which stops working. */
  syncNewPhrase: () => invoke<string[]>("sync_new_phrase"),
  syncClearConflicts: () => invoke<SyncStatus>("sync_clear_conflicts"),
  syncTurnOff: () => invoke<SyncStatus>("sync_turn_off"),
};

/**
 * Where sync goes: a folder of a cloud drive, a folder on a WebDAV server, a
 * bucket of S3 or a storage that speaks its API, or a branch of a Git
 * repository (on this device, or on a saved SSH host). The password or
 * secret key goes along when sync is turned on and is kept in the vault from
 * then on; the status never carries it back.
 */
export type SyncStorage = SyncFolder | SyncWebDav | SyncS3 | SyncGit;
export type SyncFolder = { kind: "folder"; path: string };
export type SyncWebDav = { kind: "webdav"; url: string; username: string; password?: string };
/** `endpoint` is empty for Amazon S3 itself; `prefix` empty for "elti-sync". */
export type SyncS3 = { kind: "s3"; endpoint: string; region: string; bucket: string; prefix: string; accessKey: string; secretKey?: string };
/** `host` null for a path on this device; `branch` empty for "elti-sync". */
export type SyncGit = { kind: "git"; repo: string; host: string | null; branch: string };
export type SyncStorageKind = SyncStorage["kind"];

/**
 * What the storage promises about a write made over the version read: a Git
 * push, or a server that checks `If-Match`, refuses one over a file that
 * changed; one that does not (`unchecked`) takes every write as it comes.
 */
export type SyncWrites = "checked" | "unchecked";

export type SyncPhase = "off" | "idle" | "syncing" | "failed" | "locked" | "removed";

export interface SyncDevice {
  id: string;
  name: string;
  /** "macos", "windows", "linux", "ios", "android". */
  platform: string;
  lastSyncAt: number | null;
  thisDevice: boolean;
}

/** One entry of the conflict journal; values of passwords and keys are left out. */
export interface SyncConflict {
  id: string;
  noticedAt: number;
  /** "host", "key", "settings"… */
  kind: string;
  label: string | null;
  /** The field; "~deleted" where a deletion met an edit (then `edited` names the field). */
  field: string;
  edited: string | null;
  kept: string | null;
  lost: string | null;
  keptBy: string | null;
  lostBy: string | null;
  keptAt: number;
  lostAt: number;
  secret: boolean;
}

export interface SyncStatus {
  phase: SyncPhase;
  storage: SyncStorage | null;
  /** The "Elti Sync" folder itself. */
  place: string | null;
  device: string;
  deviceName: string;
  platform: string;
  lastSyncAt: number | null;
  error: CoreError | null;
  devices: SyncDevice[];
  conflicts: SyncConflict[];
  /** `null` for a folder, where it does not apply. */
  writes?: SyncWrites | null;
}

export interface CloudFolder {
  name: string;
  path: string;
}

export interface SyncInspection {
  inUse: boolean;
  place: string;
  writes?: SyncWrites | null;
}

export interface SyncPairingStart {
  /** Five groups of four: "7KQ2-…". */
  code: string;
  /** The code as a QR code: rows of modules, dark as true. */
  qr: boolean[][];
  expiresAt: number;
}

export interface SyncPairingAsk {
  name: string;
  platform: string;
  askedAt: number;
}

function isCoreError(error: unknown): error is CoreError {
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as CoreError).code === "string" &&
    typeof (error as CoreError).message === "string"
  );
}

/** The names a catalogue sentence asks for: `{{path}}`, `{{ size, number }}`. */
function placeholders(template: string): string[] {
  return [...template.matchAll(/\{\{\s*([^},\s]+)[^}]*\}\}/g)].map((match) => match[1]);
}

/**
 * The catalogue's sentence for the most specific part of `code` it has one
 * for: `io.timedOut`, else `io` when that is a sentence rather than a family
 * of them. A family, a key it does not know or a sentence that asks for a
 * value it was not given never stands for an error: its key, or a gap,
 * would show as text.
 */
function knownWords(code: string, values: Record<string, string>): string | null {
  const parts = code.split(".");
  for (let length = parts.length; length > 0; length -= 1) {
    const key = `errors.${parts.slice(0, length).join(".")}`;
    if (!i18n.exists(key)) continue;
    // The sentence as written, before anything is put in (a value may itself hold braces).
    const template: unknown = i18n.t(key as never, { returnObjects: true } as never);
    if (typeof template !== "string" || template === key) continue;
    if (placeholders(template).some((name) => values[name] === undefined)) continue;
    const text: unknown = i18n.t(key as never, values as never);
    if (typeof text === "string") return text;
  }
  return null;
}

/**
 * An error from the core in the language spoken now: the most specific words
 * the interface has for its code, else the English message the core sent,
 * else a plain "something went wrong". Never a catalogue key.
 */
function describe(error: CoreError): string {
  if (error.code !== "invalid") {
    const values: Record<string, string> = { ...error.args };
    if (error.cause) values.reason = describe(error.cause);
    const words = knownWords(error.code, values);
    if (words !== null) return words;
  }
  return error.message.trim() || i18n.t("errors.unknown");
}

/** Commands reject with a core error; anything else is a bug worth seeing. */
export function errorMessage(error: unknown): string {
  if (isCoreError(error)) return describe(error);
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Any failure as a core error, for what keeps one to show later; a plain message gets no code. */
export function asCoreError(error: unknown): CoreError {
  return isCoreError(error) ? error : { code: "invalid", args: {}, message: errorMessage(error) };
}

/** Whether a command failed only because someone said no (closed a system dialog). */
export function isCancelled(error: unknown): boolean {
  return isCoreError(error) && error.code === "cancelled";
}
