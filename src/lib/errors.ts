// What an error says and what can be done about it, by its code (ui-rules §10):
// an error stands next to what broke and carries its action — `Try Again`
// under a stopped tunnel, `Edit Host…` beside a refused sign-in.
//
// The words of every code are in `errors` of the catalogue; this file decides,
// code by code, which actions go with them. Each screen offers those of them it
// can carry out (a sheet's own button is its action, a note in the status bar
// gets the first one), so a code says what helps and a screen says what it can.

import { type CoreError, asCoreError, errorMessage } from "./api";
import { sentence, t } from "./i18n";

/** Something the person can do about an error, named the same on every screen (ui-rules §11). */
export type ErrorAction = "tryAgain" | "editHost" | "showInKnownHosts" | "unlock" | "editRule";

export const ERROR_ACTIONS: readonly ErrorAction[] = ["tryAgain", "editHost", "showInKnownHosts", "unlock", "editRule"];

/**
 * The actions of each code, the most useful first. An empty list means the
 * place that shows the error carries the fix itself: a field in a sheet whose
 * own button tries again, a note that only informs, a refusal of the person's
 * own choosing. `family.*` stands for every code of a family without its own entry.
 */
export const REMEDIES: Readonly<Record<string, readonly ErrorAction[]>> = {
  teamRecordInUse: [],
  teamRecordUnavailable: [],
  teamShareDependency: [],
  teamSnapshotInvalid: ["tryAgain"],
  teamSnapshotTooLarge: [],
  snippetParametersInvalid: [],
  recipeLimits: [],
  recipeChanged: [],
  clientImportFormat: [],
  clientImportLimit: [],
  clientImportRegistry: [],
  clientImportChanged: ["tryAgain"],
  clientImportJump: [],
  clientImportKey: [],
  clientImportPhrase: [],
  // Reaching the host. The address, the port or the jump host may be wrong.
  timeout: ["tryAgain", "editHost"],
  "io.connectionRefused": ["tryAgain", "editHost"],
  "io.hostUnreachable": ["tryAgain", "editHost"],
  "io.networkUnreachable": ["tryAgain"],
  "io.timedOut": ["tryAgain", "editHost"],
  "io.connectionReset": ["tryAgain"],
  "io.addressNotAvailable": ["editHost", "editRule"],
  "ssh.channelRefused": ["tryAgain", "editHost"],
  "ssh.channelProhibited": ["editHost"],
  "ssh.channelFailed": ["tryAgain"],
  "ssh.timeout": ["tryAgain", "editHost"],
  "ssh.disconnected": ["tryAgain"],
  "ssh.keepalive": ["tryAgain"],
  "ssh.kex": ["editHost"],
  "ssh.version": ["editHost"],
  "ssh.integrity": ["tryAgain"],
  "ssh.requestDenied": ["tryAgain"],
  "ssh.*": ["tryAgain"],
  connectionLost: ["tryAgain"],
  terminalConnectionLost: ["tryAgain"],
  commandConnectionLost: ["tryAgain"],
  // Signing in: the user name, the key or the password is not the one.
  authFailed: ["editHost", "tryAgain"],
  "ssh.noAuthMethod": ["editHost"],
  "key.encrypted": ["editHost"],
  "key.unsupported": ["editHost"],
  "key.unreadable": ["editHost"],
  "key.agent": ["tryAgain", "editHost"],
  "key.other": ["editHost"],
  "notFound.key": ["editHost"],
  // A key kept in its file: the file moved, went, or holds another key now.
  keyFileUnreadable: ["tryAgain", "editHost"],
  keyFileChanged: ["editHost"],
  "notFound.jumpHost": ["editHost"],
  jumpLoop: ["editHost"],
  // The host's key.
  hostKeyChanged: ["showInKnownHosts"],
  hostKeyRejected: ["tryAgain"],
  // Refused by the settings: its key goes into Known Hosts first.
  hostKeyNewRefused: ["showInKnownHosts"],
  // The vault.
  locked: ["unlock"],
  // Tunnels.
  portInUse: ["tryAgain", "editRule"],
  portInUseMac: ["tryAgain", "editRule"],
  portInUseWindows: ["tryAgain", "editRule"],
  cannotListen: ["tryAgain", "editRule"],
  "io.addressInUse": ["tryAgain", "editRule"],
  remoteListenRefused: ["tryAgain", "editRule"],
  listenerFailed: ["tryAgain"],
  "notFound.portForwardingRule": [],
  // Files, here and on the server.
  cannotList: ["tryAgain"],
  cannotRead: ["tryAgain"],
  cannotWrite: ["tryAgain"],
  cannotReadFile: ["tryAgain"],
  cannotWriteFile: ["tryAgain"],
  atPath: ["tryAgain"],
  phoneFileAccess: ["tryAgain"],
  phoneBackground: ["tryAgain"],
  transferBusy: ["tryAgain"],
  nameTaken: ["tryAgain"],
  // Too many copies already: the way out is to tidy them, not to try again.
  noFreeName: [],
  partNotConnected: ["tryAgain"],
  "io.permissionDenied": ["tryAgain"],
  "io.diskFull": ["tryAgain"],
  "io.quotaExceeded": ["tryAgain"],
  "io.readOnlyFilesystem": ["tryAgain"],
  "io.unexpectedEof": ["tryAgain"],
  "io.other": ["tryAgain"],
  "io.*": [],
  "sftp.*": ["tryAgain"],
  "sftp.unsupported": [],
  "notFound.sftpSession": ["tryAgain"],
  "notFound.terminalSession": ["tryAgain"],
  // Keys put on a server, commands run there.
  keyInstallTimeout: ["tryAgain"],
  keyInstallFailed: ["tryAgain"],
  keyInstallFailedWhy: ["tryAgain"],
  commandRefused: ["tryAgain"],
  authorizedKeysFolder: [],
  keyGenerateFailed: ["tryAgain"],
  // Settings and the vault file.
  settingsNotWritten: ["tryAgain"],
  accountLicenseInvalid: ["tryAgain"],
  accountClock: [],
  accountStorage: ["tryAgain"],
  accountUnavailable: ["tryAgain"],
  accountOffline: ["tryAgain"],
  accountInput: [],
  accountInvalidCode: [],
  accountExpiredCode: [],
  accountCancelled: [],
  accountAttemptExpired: [],
  accountLinkRequired: [],
  accountVerificationRequired: [],
  accountPortalUnavailable: [],
  accountRateLimited: [],
  accountSignInRequired: [],
  aiInput: [],
  aiResponse: [],
  aiProvider: [],
  aiConfig: [],
  aiEndpoint: [],
  aiHosted: [],
  aiNetwork: [],
  aiHostOff: [],
  aiBusy: [],
  aiPreviewExpired: [],
  aiCancelled: [],
  aiCredentials: [],
  aiRate: [],
  aiInterrupted: [],
  aiCopy: [],
  agentAccessDuration: [],
  agentAccessSsh: [],
  localTerminal: ["tryAgain"],
  // Environments: a program or folder that went, a shell that failed at once.
  cannotStart: ["tryAgain"],
  exitedAtOnce: ["tryAgain"],
  environmentGone: ["tryAgain"],
  commandNotFound: ["tryAgain"],
  folderMissing: ["tryAgain"],
  noEnvironment: [],
  profileNoCommand: [],
  // Persistent sessions (Host › Session): the host editor is where the kind is
  // changed or turned off; a tool installed meanwhile is tried again.
  persistentNameInvalid: [],
  persistentMissingOnHost: ["editHost", "tryAgain"],
  persistentListTimedOut: ["tryAgain"],
  moshServerFailed: ["tryAgain", "editHost"],
  moshMissing: ["tryAgain", "editHost"],
  moshMissingMac: ["tryAgain", "editHost"],
  moshMissingWindows: ["editHost"],
  etMissing: ["tryAgain", "editHost"],
  etMissingMac: ["tryAgain", "editHost"],
  etMissingWindows: ["editHost"],
  persistentThroughJump: ["editHost"],
  persistentResolve: ["tryAgain", "editHost"],
  persistentClientFailed: ["tryAgain", "editHost"],
  persistentNotHere: ["editHost"],
  // Containers: the banner of a stopped one carries Start and Reopen; an
  // engine's note carries its own actions (Open Docker Desktop, Copy Command).
  containerNotRunning: [],
  containerStopped: [],
  containerRemoved: [],
  containerEngineLost: [],
  containerGone: [],
  containerCliMissing: [],
  containerStartFailed: ["tryAgain"],
  containerStartTimeout: ["tryAgain"],
  // What the user asked a container's engine to do: a locked one waits for
  // what holds it; one that would not shut down is stopped by its own action.
  containerShutdownFailed: ["tryAgain"],
  containerShutdownTimeout: ["tryAgain"],
  containerRestartFailed: ["tryAgain"],
  containerRestartTimeout: ["tryAgain"],
  containerStopFailed: ["tryAgain"],
  containerStopTimeout: ["tryAgain"],
  containerLocked: ["tryAgain"],
  containerStillRunning: [],
  containerSuspendFailed: ["tryAgain"],
  containerSuspendTimeout: ["tryAgain"],
  containerResumeFailed: ["tryAgain"],
  containerResumeTimeout: ["tryAgain"],
  // A virtual machine: one whose guest did not shut down is only said so
  // (Force Stop is the user's own to choose); a console that is taken, or
  // that the machine has no port for, is explained where it was asked for.
  vmStillRunning: [],
  vmConsoleBusy: ["tryAgain"],
  vmNoSerial: [],
  vmConsoleNote: [],
  containerLockedNote: [],
  noBash: [],
  shellIntegrationDidNotStart: [],
  dockerDesktopNotOpened: ["tryAgain"],
  dockerDesktopNotRunning: [],
  engineNotRunning: [],
  engineNotRunningStart: [],
  engineNoAccessGroup: [],
  engineNoAccess: [],
  engineNotAnswering: [],
  engineFailed: [],
  engineSudoRefused: [],
  // Containers on a host: the host's group says what helps (Copy Command,
  // Look Again); a look that could not be made is tried again from there.
  hostNoAccessGroup: [],
  hostEngineNotRunning: [],
  hostSudoRefused: [],
  hostNeedsRoot: [],
  hostLookTimeout: ["tryAgain"],
  hostLookFailed: ["tryAgain"],
  "notFound.profile": [],
  keyStoreFailed: ["tryAgain"],
  keyStoreMissing: ["tryAgain"],
  vault: ["tryAgain"],
  encryptFailed: ["tryAgain"],
  keyDerivationFailed: ["tryAgain"],
  keyDerivationRange: [],
  masterKeyDamaged: [],
  json: [],
  unlockFailed: ["tryAgain"],

  // Sync (Settings › Sync). A folder that went away, or devices writing at
  // once, is worth another go; the rest is said in the sheet or the pane,
  // with what to do in its own words.
  syncFolderMissing: ["tryAgain"],
  syncFolderFailed: ["tryAgain"],
  syncBusy: ["tryAgain"],
  syncUnreadable: [],
  syncBadDeviceKey: [],
  syncPhraseLength: [],
  syncPhraseWord: [],
  syncPhraseChecksum: [],
  syncCodeInvalid: [],
  syncManifestUnreadable: [],
  syncServerNotYet: [],
  syncKeyMissing: [],
  syncLocalMissing: [],
  syncNameRequired: [],
  syncAlreadyOn: [],
  syncStorageInUse: [],
  syncWrongPhrase: [],
  syncCodeExpired: [],
  syncAnswerUnreadable: [],
  syncRequestMissing: [],
  syncCodeWrong: [],
  syncOff: [],
  syncOtherWorkspace: [],
  syncRemoveSelf: [],
  syncRemoved: [],
  syncStorageEmpty: [],
  syncNewer: [],
  // Another device wrote the manifest first, a server that did not answer or
  // did not take a request: worth another go. A refused password, an address
  // or a branch Elti cannot use is fixed in the storage's own fields.
  syncStorageChanged: ["tryAgain"],
  syncSecretMissing: [],
  syncWebdavUrl: [],
  syncWebdavDenied: [],
  syncWebdavFailed: ["tryAgain"],
  syncS3Invalid: [],
  syncS3Denied: [],
  syncS3Failed: ["tryAgain"],
  syncGitBranch: [],
  syncGitRepo: [],
  syncGitFailed: ["tryAgain"],

  // Shown under a field in a sheet: the sheet's own button tries again.
  quickSshAddress: [],
  quickSshUser: [],
  portRange: [],
  listenPortRange: [],
  ownJumpHost: [],
  castFolder: [],
  serialSettings: ["editHost"],
  serialPermissionLinux: ["editHost"],
  serialPermission: ["editHost"],
  serialBusy: ["editHost"],
  serialFailed: ["editHost"],
  requiresSsh: ["editHost"],
  transportUnavailable: ["editHost"],
  themeFile: [],
  discoveryInvalid: [],
  discoveryUnavailable: ["tryAgain"],
  discoveryAuth: [],
  discoveryDenied: [],
  discoveryUnreachable: ["tryAgain"],
  discoveryTls: [],
  discoveryTimeout: ["tryAgain"],
  discoveryCancelled: [],
  discoveryToolMissing: [],
  discoveryFileMissing: [],
  discoverySourceGone: [],
  discoveryTokenAddress: [],
  // A Proxmox VE token: what is wrong is in the field beside it.
  discoveryProxmoxAuth: [],
  discoveryTokenSecretOnly: [],
  discoveryTokenNoName: [],
  discoveryTokenNoUser: [],
  discoveryTokenNoSecret: [],
  discoveryTokenFormat: [],
  castInvalid: [],
  journalInvalid: [],
  journalExportFormat: [],
  agentSocketPath: ["editHost"],
  keyCertificate: [],
  enclaveUnavailable: ["tryAgain"],
  enclaveNonExportable: [],
  destinationRequired: [],
  snippetEmpty: [],
  snippetNoHosts: [],
  argsUnclosedQuote: [],
  envNameEmpty: [],
  envNameInvalid: [],
  "required.*": [],
  notPublicKey: [],
  keyEncrypted: [],
  keyWrongPassphrase: [],
  keyUnreadable: [],
  isDirectory: [],
  noFileName: [],
  downloadRoot: [],
  sshConfigMissing: [],
  knownHostsMissing: [],
  unlockPasswordNotSet: [],
  unlockPasswordWrong: [],
  unlockPasswordShort: [],
  unlockNoAccountPassword: [],
  unlockNoPasscode: [],
  backupNotElti: [],
  backupNewer: [],
  backupDamaged: [],
  backupWrongPassword: [],
  backupPasswordShort: [],
  // The command-line tool's sheet has its own buttons.
  "cli.*": [],
  // Said once and done with: a note, a refusal the person chose, a thing gone.
  cancelled: [],
  readOnly: [],
  importJumpNotSet: [],
  fileEditAlready: [],
  fileEditLimit: [],
  fileEditTooLarge: [],
  fileEditRegular: [],
  fileEditAtomicReplace: [],
  fileEditOwner: [],
  fileCompareText: [],
  fileToolLaunch: ["tryAgain"],
  fileToolCommand: [],
  fileToolMissing: [],
  kubeTargetInvalid: [],
  kubeUnsupported: [],
  kubePluginMissing: ["tryAgain"],
  kubeAuthTimeout: ["tryAgain"],
  kubeNoShell: [],
  kubeCurrentLogs: [],
  kubeConfig: ["tryAgain"],
  kubeUnreachable: ["tryAgain"],
  kubeCredentials: ["tryAgain"],
  kubeForbidden: [],
  kubeNotFound: [],
  kubeRequest: ["tryAgain"],
  kubePortFailed: ["tryAgain"],
  kubeForwardLoopback: [],
  "notFound.*": [],
  "unsupported.*": [],
  // Before the vault opens there is nothing to retry from: Elti is opened again.
  vaultKeyMissing: [],
  vaultMissing: [],
  vaultKeyMissingHere: [],
  vaultNewer: [],
  vaultNotAFile: [],
  vaultUnreadable: [],
  // No code: the words are the message itself.
  invalid: [],
};

/** The actions a code has, from its own entry or its family's; `undefined` for a code not decided on. */
export function remedyOf(code: string): readonly ErrorAction[] | undefined {
  if (code in REMEDIES) return REMEDIES[code];
  const dot = code.indexOf(".");
  return dot > 0 ? REMEDIES[`${code.slice(0, dot)}.*`] : undefined;
}

/**
 * The actions for an error, the most useful first: its own, then its cause's
 * (`cannotListen` because the address is in use offers `Edit Rule…` as well).
 * An unknown error from a newer core is worth trying again.
 */
export function remedies(error: unknown): ErrorAction[] {
  const found: ErrorAction[] = [];
  for (let at: CoreError | undefined = asCoreError(error); at; at = at.cause) {
    for (const action of remedyOf(at.code) ?? ["tryAgain"]) if (!found.includes(action)) found.push(action);
  }
  return found;
}

/** The name of an action's button, the same on every screen. */
export function actionLabel(action: ErrorAction): string {
  return t(`errorActions.${action}`);
}

/** What a screen can do, keyed by action; each gets the error that asked for it. */
export type ErrorHandlers = Partial<Record<ErrorAction, (error: CoreError) => void>>;

export interface OfferedAction {
  action: ErrorAction;
  label: string;
  run(): void;
}

/** The actions of an error this screen can carry out, the most useful first. */
export function offeredActions(error: unknown, handlers: ErrorHandlers): OfferedAction[] {
  const core = asCoreError(error);
  return remedies(core).flatMap((action) => {
    const handler = handlers[action];
    return handler ? [{ action, label: actionLabel(action), run: () => handler(core) }] : [];
  });
}

/**
 * An error said on its own, as a sentence: a capital first and a full stop
 * at the end. Inside another sentence (`{{reason}}`) it stays as the catalogue has it.
 */
export function errorText(error: unknown): string {
  const text = errorMessage(error).trim();
  if (!text) return text;
  return sentence(text.charAt(0).toLocaleUpperCase() + text.slice(1));
}

/** The host an error is about, when it names one (`hostKeyChanged`: the address of the key). */
export function errorHost(error: unknown): string | null {
  for (let at: CoreError | undefined = asCoreError(error); at; at = at.cause) {
    if (at.args.host) return at.args.host;
  }
  return null;
}
