import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, cleanup, configure, fireEvent, getConfig, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowChrome } from "../components/chrome";
import type { AppInfo, BatchClash, Channel, EditEvent, FileEntry, Host } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { cancelRowDrag } from "../lib/rowDrag";
import { type FilesTab, type Transfer, useStore } from "../lib/store";
import { clickHeader, columnText, pressHeader, sortState } from "../test/sorting";
import { FilesView, newestFirst } from "./FilesView";
import { pairLines } from "./FileCompare";

// Two lists, the transfers and a sheet make a big page, and a role query
// checks every element of it for being visible (getComputedStyle up the
// tree, slow in jsdom): the queries took most of each test, up to 5 s for
// the first. Nothing on this screen is hidden that a test looks for, so
// they skip that check here; a query for something absent sees hidden
// elements too, which only makes it stricter.
const defaultHidden = getConfig().defaultHidden;
beforeAll(() => configure({ defaultHidden: true }));
afterAll(() => configure({ defaultHidden }));

// Files dropped from Finder come through the webview, which jsdom has not got.
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

const LOCAL = "/Users/me/Projects/orders-service/dist";
const REMOTE = "/srv/orders/current";
const GB = 1024 ** 3;

function file(dir: string, name: string, size: number, modified: string, kind: FileEntry["kind"] = "file"): FileEntry {
  return {
    name,
    path: `${dir}/${name}`,
    kind,
    isLink: false,
    size,
    modified: Date.parse(modified) / 1000,
    permissions: kind === "dir" ? 0o755 : 0o644,
  };
}

const LOCAL_FILES = [
  file(LOCAL, "assets", 0, "2026-12-02T21:10:00Z", "dir"),
  file(LOCAL, "CHANGELOG.md", 14_540, "2026-12-02T22:48:00Z"),
  file(LOCAL, "config.production.toml", 2150, "2026-12-02T22:51:00Z"),
  file(LOCAL, "orders-service", 19_084_000, "2026-12-02T23:04:00Z"),
  file(LOCAL, "README.md", 6550, "2026-11-11T09:12:00Z"),
];

const REMOTE_FILES = [
  file(REMOTE, "assets", 0, "2026-11-28T14:20:00Z", "dir"),
  file(REMOTE, "migrations", 0, "2026-11-28T14:20:00Z", "dir"),
  file(REMOTE, "config.production.toml", 2048, "2026-11-28T14:20:00Z"),
  file(REMOTE, "orders-service", 18_980_000, "2026-11-28T14:21:00Z"),
  file(REMOTE, "RELEASE", 41, "2026-11-28T14:21:00Z"),
];

const HOST: Host = {
  id: "h1",
  label: "db-primary",
  address: "10.0.4.12",
  port: 22,
  username: "deploy",
  hasPassword: false,
  keyId: null,
  groupId: null,
  jumpHostId: null,
  tags: [],
  color: null,
  agentAccess: false,
  lastConnectedAt: null,
  updatedAt: 0,
};

const TAB: FilesTab = { id: "files-1", kind: "files", hostId: "h1", title: "db-primary", target: "deploy@db-primary", color: null };

interface Upload {
  localPath: string;
  remoteDir: string;
  onExisting: string;
  resumeFrom?: string | null;
}

let uploads: Upload[];
let downloads: { remotePath: string; localDir: string; onExisting: string; collisions?: Record<string, string> }[];
let space: number | null;
/** What listing the remote folder fails with, while it does. */
let remoteFailure: unknown;
/** The stopped transfers whose `.part` file was asked to be deleted. */
let discarded: string[];
let localFiles: FileEntry[];
let remoteFiles: FileEntry[];
let editEvents: Channel<EditEvent> | null;
let editId: string;
let fileCalls: { cmd: string; args: Record<string, unknown> }[];
/** How the local folder compares names, as the core would find out; `null`: the core cannot say. */
let disk: { ignoresCase: boolean; ignoresNormalization: boolean } | null;

/**
 * A stand-in for the core's answer on a disk that folds names (APFS, NTFS):
 * no file system on a Linux runner does, so the folding happens here.
 */
function foldingClashes(names: string[]): (FileEntry | null)[] {
  if (!disk) throw { code: "atPath", args: {}, message: "cannot look" };
  const rules = disk;
  const key = (name: string) => {
    const formed = rules.ignoresNormalization ? name.normalize("NFC") : name;
    return rules.ignoresCase ? formed.toLowerCase() : formed;
  };
  return names.map(
    (name) => localFiles.find((e) => e.name === name) ?? localFiles.find((e) => key(e.name) === key(name)) ?? null,
  );
}

/** The folders under REMOTE, by path, for downloads of whole folders. */
let remoteTree: Record<string, FileEntry[]>;

function foldKey(name: string): string {
  if (!disk) throw { code: "atPath", args: {}, message: "cannot look" };
  const formed = disk.ignoresNormalization ? name.normalize("NFC") : name;
  return disk.ignoresCase ? formed.toLowerCase() : formed;
}

/**
 * A stand-in for the core's look at a download before it starts: its files
 * in the order they are copied, and those that land on an earlier one's
 * name by the folding rules of `disk`.
 */
function foldingBatch(paths: string[], localDir: string): BatchClash[] {
  const files: { entry: FileEntry; target: string }[] = [];
  const walk = (entry: FileEntry, target: string) => {
    if (entry.kind !== "dir") return void files.push({ entry, target });
    for (const child of [...(remoteTree[entry.path] ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      walk(child, `${target}/${child.name}`);
    }
  };
  for (const path of paths) {
    const entry = [...remoteFiles, ...Object.values(remoteTree).flat()].find((e) => e.path === path)!;
    walk(entry, `${localDir}/${entry.name}`);
  }
  const first = new Map<string, (typeof files)[number]>();
  const found: BatchClash[] = [];
  for (const file of files) {
    const key = foldKey(file.target);
    const earlier = first.get(key);
    if (!earlier) first.set(key, file);
    else found.push({ path: file.entry.path, landsOn: earlier.entry.path, target: earlier.target, entry: file.entry, other: earlier.entry });
  }
  return found;
}

function serve() {
  uploads = [];
  downloads = [];
  editEvents = null;
  editId = "";
  fileCalls = [];
  mockIPC((cmd, args) => {
    const a = args as Record<string, unknown>;
    switch (cmd) {
      case "sftp_open":
        if (a.hostId !== HOST.id) return { id: "s2", home: "/home/backup" };
        return { id: "s1", home: REMOTE };
      case "file_edit_open":
        editEvents = a.events as Channel<EditEvent>;
        editId = a.watchId as string;
        editEvents.onmessage({ id: editId, path: a.path as string, state: "watching", saved: false });
        return null;
      case "file_edit_action":
      case "file_edit_stop":
      case "connect_cancel":
      case "sftp_close":
        fileCalls.push({ cmd, args: a });
        return null;
      case "file_compare":
        fileCalls.push({ cmd, args: a });
        return { left: "first\nold\nlast", right: "first\nnew\nlast" };
      case "file_tools_available":
        return { vsCode: true, zed: false, sublime: false };
      case "settings_set":
        fileCalls.push({ cmd, args: a });
        return a.settings;
      case "local_list":
        return a.path === LOCAL ? localFiles : [];
      case "phone_files_root":
        return LOCAL;
      case "phone_files_import":
        return [localFiles.find((entry) => entry.name === "config.production.toml")!];
      case "phone_files_cleanup":
        return null;
      case "local_clashes":
        return foldingClashes(a.names as string[]);
      case "sftp_download":
        downloads.push({
          remotePath: a.remotePath as string,
          localDir: a.localDir as string,
          onExisting: a.onExisting as string,
          collisions: a.collisions as Record<string, string>,
        });
        return new Promise(() => {});
      case "sftp_download_clashes":
        return foldingBatch(a.remotePaths as string[], a.localDir as string);
      case "sftp_list":
        if (remoteFailure) throw remoteFailure;
        return a.path === REMOTE ? remoteFiles : [];
      case "sftp_discard":
        discarded.push(a.transferId as string);
        return null;
      case "sftp_space":
        return space;
      case "sftp_upload":
        uploads.push({
          localPath: a.localPath as string,
          remoteDir: a.remoteDir as string,
          onExisting: a.onExisting as string,
          ...(a.resumeFrom ? { resumeFrom: a.resumeFrom as string } : {}),
        });
        // Stays running: the rows show where they are without a finish.
        return new Promise(() => {});
      case "vault_snapshot":
        return useStore.getState().vault;
      default:
        return null;
    }
  });
}

async function open(names = { remote: "Files on db-primary", local: "Files on this Mac" }) {
  const view = render(
    <WindowChrome mac>
      <FilesView tab={TAB} active />
    </WindowChrome>,
  );
  const remote = await screen.findByRole("grid", { name: names.remote });
  await within(remote).findByText("RELEASE");
  const local = screen.getByRole("grid", { name: names.local });
  return { view, local, remote };
}

/** Picks the two files of the mockup on the left and asks to upload them. */
async function uploadTwo(local: HTMLElement) {
  fireEvent.mouseDown(within(local).getByText("config.production.toml"));
  fireEvent.mouseDown(within(local).getByText("orders-service"), { metaKey: true });
  fireEvent.click(screen.getByRole("button", { name: /Upload 2 Items|Отправить 2 объекта/ }));
  return screen.findByRole("dialog");
}

function rows(name = /^(Transfers|Передачи)$/): string[] {
  const table = screen.getByRole("table", { name });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent ?? "");
}

beforeEach(() => {
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  applyLanguageSetting("en");
  space = 66 * GB;
  remoteFailure = null;
  discarded = [];
  localFiles = LOCAL_FILES;
  remoteFiles = REMOTE_FILES;
  disk = { ignoresCase: false, ignoresNormalization: false };
  remoteTree = {};
  useStore.setState({
    info: {
      version: "0",
      home: LOCAL,
      capabilities: { os: "macos" } as AppInfo["capabilities"],
      vaultError: null,
      systemLanguages: ["en"],
    },
    vault: { groups: [], hosts: [HOST], keys: [], snippets: [], forwards: [], knownHosts: [] },
    tabs: [TAB],
    transfers: [],
  });
  serve();
});

afterEach(() => {
  // Unmounting closes the session: the mock has to be there for it.
  cleanup();
  clearMocks();
  document.getElementById("overlay")?.remove();
  applyLanguageSetting("system");
  useStore.setState({ transfers: [], info: null });
});

describe("a name that is taken where files go", () => {
  it("asks about each file in turn, as the mockup shows, and keeps both without replacing", async () => {
    const { local } = await open();
    const sheet = await uploadTwo(local);

    expect(within(sheet).getByRole("heading")).toHaveTextContent(`config.production.toml already exists in ${REMOTE}`);
    expect(sheet).toHaveTextContent(
      "Uploading it replaces the copy on db-primary. This is the first of 2 files with a name that is taken.",
    );
    // Both copies, the newer one marked.
    expect(within(sheet).getByText("This Mac").parentElement).toHaveTextContent("newer");
    expect(within(sheet).getByText("db-primary").parentElement).not.toHaveTextContent("newer");
    expect(sheet).toHaveTextContent("2.1 kBChanged 2 Dec 2026, ");
    expect(sheet).toHaveTextContent("2.0 kBChanged 28 Nov 2026, ");
    expect(within(sheet).getByRole("checkbox", { name: "Do the same for orders-service, the other file" })).not.toBeChecked();
    // Stop Upload apart on the left; Replace is the default.
    const buttons = within(sheet).getAllByRole("button").map((b) => b.textContent);
    expect(buttons).toEqual(["Stop Upload", "Skip", "Keep Both", "Replace↵"]);
    expect(within(sheet).getByRole("button", { name: /Replace/ })).toHaveFocus();

    // The queue says who is asked and who waits.
    expect(rows()).toEqual([
      expect.stringMatching(/^config\.production\.toml.*0%2\.1 kBAsking you$/),
      expect.stringMatching(/^orders-service.*0%18\.2 MBWaiting$/),
    ]);
    expect(screen.getByText("2 waiting")).toBeInTheDocument();
    expect(screen.getByText("2 transfers waiting")).toBeInTheDocument();
    expect(uploads).toEqual([]);

    fireEvent.click(within(sheet).getByRole("button", { name: "Keep Both" }));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]).toEqual({ localPath: `${LOCAL}/config.production.toml`, remoteDir: REMOTE, onExisting: "keepBoth" });

    const next = await screen.findByRole("dialog");
    await waitFor(() => expect(within(next).getByRole("heading")).toHaveTextContent("orders-service already exists"));
    expect(next).toHaveTextContent("This is number 2 of 2 files with a name that is taken.");
    expect(within(next).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(rows()[1]).toMatch(/Asking you$/);

    fireEvent.submit(next);
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads[1].onExisting).toBe("replace");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("2 transfers")).toBeInTheDocument();
  });

  it("gives the same answer to the other file when the box is ticked", async () => {
    const { local } = await open();
    const sheet = await uploadTwo(local);
    fireEvent.click(within(sheet).getByRole("checkbox"));
    fireEvent.click(within(sheet).getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(uploads).toEqual([]);
    expect(screen.queryByRole("table", { name: "Transfers" })).not.toBeInTheDocument();
  });

  it("stops the upload, with Stop Upload or Escape, and starts nothing more", async () => {
    const { local } = await open();
    let sheet = await uploadTwo(local);
    fireEvent.click(within(sheet).getByRole("button", { name: "Stop Upload" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(uploads).toEqual([]);

    sheet = await uploadTwo(local);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(uploads).toEqual([]);
    expect(useStore.getState().transfers).toEqual([]);
  });

  it("starts what has a free name straight away and asks only about the rest", async () => {
    const { local } = await open();
    fireEvent.mouseDown(within(local).getByText("README.md"));
    fireEvent.mouseDown(within(local).getByText("config.production.toml"), { metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: /Upload 2 Items/ }));
    const sheet = await screen.findByRole("dialog");
    expect(uploads.map((u) => u.localPath)).toEqual([`${LOCAL}/README.md`]);
    // The only one asked about: no count, no box.
    expect(sheet).toHaveTextContent(/^.*Uploading it replaces the copy on db-primary\.(?!.*first)/);
    expect(within(sheet).queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("speaks of a folder as one that is merged", async () => {
    const { local } = await open();
    fireEvent.mouseDown(within(local).getByText("assets"));
    fireEvent.click(screen.getByRole("button", { name: /Upload 1 Item/ }));
    const sheet = await screen.findByRole("dialog");
    expect(sheet).toHaveTextContent("Uploading it puts what it holds into the folder on db-primary, replacing files with the same names.");
    expect(within(sheet).getAllByText("Folder")).toHaveLength(2);
  });
});

describe("the files window", () => {
  it("says how much room the server has under its list, when it can say", async () => {
    await open();
    expect(await screen.findByText("5 items, 66 GB available")).toBeInTheDocument();
  });

  it("says only how many items there are without statvfs", async () => {
    space = null;
    await open();
    const remote = screen.getByRole("region", { name: "Files on db-primary" });
    await waitFor(() => expect(within(remote).getByText("5 items")).toBeInTheDocument());
    expect(screen.queryByText(/available/)).not.toBeInTheDocument();
  });

  it("puts the search field last among the tools of the title bar", async () => {
    const { view } = await open();
    const tools = view.container.querySelector("header")?.lastElementChild;
    expect(tools?.lastElementChild).toHaveTextContent("Search or jump to…");
  });

  it("shows the speed of a transfer in its row and in the status bar", async () => {
    await open();
    const running: Transfer = {
      id: "t1",
      tabId: TAB.id,
      direction: "upload",
      name: "orders-service",
      source: `${LOCAL}/orders-service`,
      from: LOCAL,
      to: REMOTE,
      progress: { id: "t1", state: "running", transferred: 12_373_000, total: 19_084_000, current: "orders-service", error: null, partial: null },
      rate: 2.4 * 1024 * 1024,
      batch: "b1",
    };
    const kept: Transfer = {
      ...running,
      id: "t2",
      name: "config.production.toml",
      progress: { ...running.progress!, id: "t2", state: "done", transferred: 2150, total: 2150, savedAs: "config.production 2.toml" },
      rate: null,
    };
    act(() => useStore.setState({ transfers: [running, kept] }));
    expect(rows()[0]).toMatch(/65%11\.8 MB of 18\.2 MB2\.4 MB\/sCancel$/);
    expect(rows()[1]).toMatch(/^config\.production\.tomlas config\.production 2\.toml/);
    expect(screen.getByText("1 transfer")).toBeInTheDocument();
    expect(screen.getAllByText("2.4 MB/s")).toHaveLength(2);
    expect(screen.getByText("1 in progress, 1 done")).toBeInTheDocument();

    // The shared meter: the bytes on a running row, grey when done.
    const running65 = screen.getByRole("progressbar", { name: "orders-service" });
    expect(running65).toHaveAttribute("aria-valuenow", "65");
    expect(running65).not.toHaveClass("meter-done");
    expect(screen.getByRole("progressbar", { name: "config.production.toml" })).toHaveClass("meter-done");
  });

  it("sweeps the meter of a transfer the core has not measured yet, and leaves a waiting one empty", async () => {
    await open();
    const base: Transfer = {
      id: "s1",
      tabId: TAB.id,
      direction: "upload",
      name: "starting.bin",
      source: `${LOCAL}/starting.bin`,
      from: LOCAL,
      to: REMOTE,
      progress: null,
    };
    act(() => useStore.setState({ transfers: [base, { ...base, id: "w1", name: "waiting.bin", wait: "waiting", after: ["s1"] }] }));
    expect(screen.getByRole("progressbar", { name: "starting.bin" })).toHaveClass("meter-sweep");
    const waiting = screen.getByRole("progressbar", { name: "waiting.bin" });
    expect(waiting).not.toHaveClass("meter-sweep");
    expect(waiting).toHaveAttribute("aria-valuenow", "0");
  });

  it("says it in Russian", async () => {
    applyLanguageSetting("ru");
    const { local } = await open({ remote: "Файлы на db-primary", local: "Файлы на этом Mac" });
    expect(await screen.findByText("5 объектов, свободно 66 ГБ")).toBeInTheDocument();
    const sheet = await uploadTwo(local);
    expect(within(sheet).getByRole("heading")).toHaveTextContent(`config.production.toml уже есть в ${REMOTE}`);
    expect(sheet).toHaveTextContent("Это первый из 2 файлов с занятым именем.");
    expect(within(sheet).getByRole("checkbox", { name: "Сделать то же для orders-service, второго файла" })).toBeInTheDocument();
    expect(within(sheet).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Остановить отправку",
      "Пропустить",
      "Оставить оба",
      "Заменить↵",
    ]);
    expect(rows()[0]).toMatch(/Ждёт ответа$/);
    expect(rows()[1]).toMatch(/В очереди$/);
    expect(screen.getByText("2 передачи ждут")).toBeInTheDocument();
  });
});

describe("the order of the transfers", () => {
  it("puts the latest on top and keeps those asked for together in order", () => {
    const row = (id: string, batch?: string) => ({ id, batch }) as Transfer;
    const order = newestFirst([row("old"), row("a", "b1"), row("b", "b1"), row("retry"), row("c", "b2")]).map((t) => t.id);
    expect(order).toEqual(["c", "retry", "a", "b", "old"]);
  });
});

describe("a download onto a name the disk takes as the same", () => {
  const CAFE_NFC = "Caf\u00e9.md";
  const CAFE_NFD = "Cafe\u0301.md";

  beforeEach(() => {
    localFiles = [...LOCAL_FILES, file(LOCAL, "Readme", 900, "2026-11-01T10:00:00Z"), file(LOCAL, CAFE_NFD, 10, "2026-11-01T10:00:00Z")];
    remoteFiles = [...REMOTE_FILES, file(REMOTE, "README", 1200, "2026-11-28T14:21:00Z"), file(REMOTE, CAFE_NFC, 12, "2026-11-28T14:21:00Z")];
  });

  async function download(name: string) {
    const { remote } = await open();
    fireEvent.mouseDown(within(remote).getByText(name));
    fireEvent.click(screen.getByRole("button", { name: /Download 1 Item/ }));
  }

  it("asks before README replaces Readme where the disk ignores case", async () => {
    disk = { ignoresCase: true, ignoresNormalization: true };
    await download("README");
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading")).toHaveTextContent("README already exists in ~");
    expect(sheet).toHaveTextContent(
      "Downloading it replaces the copy on this Mac. Here it is called Readme: this Mac’s disk takes the two names as one.",
    );
    // The card on the left is the file that would go: Readme, 900 bytes.
    expect(within(sheet).getByText("This Mac").closest("div")?.parentElement).toHaveTextContent("900 B");
    expect(downloads).toEqual([]);

    fireEvent.click(within(sheet).getByRole("button", { name: "Keep Both" }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]).toMatchObject({ remotePath: `${REMOTE}/README`, localDir: LOCAL, onExisting: "keepBoth" });
  });

  it("asks when the same name is written in another Unicode form", async () => {
    disk = { ignoresCase: false, ignoresNormalization: true };
    await download(CAFE_NFC);
    const sheet = await screen.findByRole("dialog");
    // The two look alike on screen: the sheet says what differs instead of showing it.
    expect(sheet).toHaveTextContent(
      "Here the same name is stored in other Unicode characters (an accented letter as one character or as two), and this Mac’s disk takes the two as one.",
    );
    expect(sheet).not.toHaveTextContent("Here it is called");
  });

  it("starts straight away where the disk tells the names apart", async () => {
    await download("README");
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0].onExisting).toBe("replace");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("compares the names as written when the core cannot say", async () => {
    disk = null;
    localFiles = [...localFiles, file(LOCAL, "RELEASE", 41, "2026-11-01T10:00:00Z")];
    const { remote } = await open();
    fireEvent.mouseDown(within(remote).getByText("RELEASE"));
    fireEvent.click(screen.getByRole("button", { name: /Download 1 Item/ }));
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading")).toHaveTextContent("RELEASE already exists");
    expect(sheet).not.toHaveTextContent("Here it is called");
  });

  it("says it in Russian", async () => {
    applyLanguageSetting("ru");
    disk = { ignoresCase: true, ignoresNormalization: false };
    const { remote } = await open({ remote: "Файлы на db-primary", local: "Файлы на этом Mac" });
    fireEvent.mouseDown(within(remote).getByText("README"));
    fireEvent.click(screen.getByRole("button", { name: /Скачать 1 объект/ }));
    const sheet = await screen.findByRole("dialog");
    expect(sheet).toHaveTextContent("Здесь имя записано как Readme: диск этого Mac не различает эти имена.");
  });
});

describe("files of one download that land on one name here", () => {
  const DOCS = `${REMOTE}/docs`;
  const CAFE_NFC = "Caf\u00e9.md";
  const CAFE_NFD = "Cafe\u0301.md";

  beforeEach(() => {
    // A server that tells case apart holds both.
    remoteFiles = [
      ...REMOTE_FILES,
      file(REMOTE, "README", 1200, "2026-11-28T14:21:00Z"),
      file(REMOTE, "Readme", 800, "2026-11-20T09:00:00Z"),
      file(REMOTE, "docs", 0, "2026-11-28T14:21:00Z", "dir"),
    ];
    remoteTree = {
      [DOCS]: [
        file(DOCS, "README", 1200, "2026-11-28T14:21:00Z"),
        file(DOCS, "Readme", 800, "2026-11-20T09:00:00Z"),
        file(DOCS, CAFE_NFC, 10, "2026-11-20T09:00:00Z"),
        file(DOCS, CAFE_NFD, 11, "2026-11-20T09:00:00Z"),
        file(DOCS, "notes", 5, "2026-11-20T09:00:00Z"),
      ],
    };
  });

  async function pick(...names: string[]) {
    const { remote } = await open();
    names.forEach((name, index) => fireEvent.mouseDown(within(remote).getByText(name), { metaKey: index > 0 }));
    fireEvent.click(screen.getByRole("button", { name: /Download \d+ Items?|Скачать/ }));
  }

  it("asks before Readme replaces README, and copies Readme only once README is done", async () => {
    disk = { ignoresCase: true, ignoresNormalization: true };
    await pick("README", "Readme");
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading")).toHaveTextContent("Readme would take the place of README");
    expect(sheet).toHaveTextContent(
      "Both are in this download, and this Mac’s disk takes the two names as one: the second would replace the first.",
    );
    // Both cards are on the server, named as they are there; the later one is the older here.
    expect(within(sheet).getByText("README").closest("div")?.parentElement).toHaveTextContent("newer");
    // README is not asked about: it starts at once.
    await waitFor(() => expect(downloads.map((d) => d.remotePath)).toEqual([`${REMOTE}/README`]));
    expect(rows().find((r) => r.startsWith("Readme"))).toMatch(/Asking you$/);

    fireEvent.click(within(sheet).getByRole("button", { name: "Keep Both" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // Readme waits for README, which is still copying.
    expect(rows().find((r) => r.startsWith("Readme"))).toMatch(/Waiting$/);
    expect(downloads).toHaveLength(1);

    const first = useStore.getState().transfers.find((t) => t.name === "README")!;
    act(() =>
      useStore.getState().updateTransfer({ id: first.id, state: "done", transferred: 1200, total: 1200, current: "", error: null, partial: null }),
    );
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads[1]).toMatchObject({ remotePath: `${REMOTE}/Readme`, onExisting: "keepBoth" });
  });

  it("drops a skipped file of the download, and starts the other at once", async () => {
    disk = { ignoresCase: true, ignoresNormalization: false };
    await pick("README", "Readme");
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(downloads.map((d) => d.remotePath)).toEqual([`${REMOTE}/README`]);
    expect(useStore.getState().transfers.some((t) => t.name === "Readme")).toBe(false);
  });

  it("settles the files inside a folder before it is copied, one question each", async () => {
    disk = { ignoresCase: true, ignoresNormalization: true };
    await pick("docs");
    // In the order the folder is copied, by name: the NFD form sorts first, so the NFC one is the later.
    let sheet = await screen.findByRole("dialog");
    // The same name in two Unicode forms is said in words.
    expect(within(sheet).getByRole("heading")).toHaveTextContent(`Two files named ${CAFE_NFC} land in ~/docs`);
    expect(sheet).toHaveTextContent("under one name written in other Unicode characters");
    expect(sheet).toHaveTextContent("This is the first of 2 files with a name that is taken.");
    expect(within(sheet).getByRole("checkbox", { name: "Do the same for Readme, the other file" })).toBeInTheDocument();
    expect(downloads).toEqual([]);
    expect(rows()[0]).toMatch(/^docs.*Asking you$/);

    fireEvent.click(within(sheet).getByRole("button", { name: "Keep Both" }));
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("heading")).toHaveTextContent("Readme would take"));
    sheet = screen.getByRole("dialog");
    expect(within(sheet).getByRole("heading")).toHaveTextContent("Readme would take the place of README");
    // Both cards are named as the files are in the folder.
    expect(within(sheet).getByText("docs/Readme")).toBeInTheDocument();
    expect(within(sheet).getByText("docs/README")).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]).toMatchObject({
      remotePath: DOCS,
      onExisting: "replace",
      collisions: { [`${DOCS}/Readme`]: "skip", [`${DOCS}/${CAFE_NFC}`]: "keepBoth" },
    });
  });

  it("gives one answer to every file of the folder with the box ticked", async () => {
    disk = { ignoresCase: true, ignoresNormalization: true };
    await pick("docs");
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("checkbox"));
    fireEvent.submit(sheet);
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0].collisions).toEqual({ [`${DOCS}/Readme`]: "replace", [`${DOCS}/${CAFE_NFC}`]: "replace" });
  });

  it("stops what of the download has not started, and lets the rest go on", async () => {
    disk = { ignoresCase: true, ignoresNormalization: false };
    remoteFiles = [...remoteFiles, file(REMOTE, "zeta", 1, "2026-11-20T09:00:00Z")];
    await pick("Readme", "README", "zeta");
    const sheet = await screen.findByRole("dialog");
    // In the order of the list: README first, so Readme is the later one.
    expect(within(sheet).getByRole("heading")).toHaveTextContent("Readme would take the place of README");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // README and zeta had nothing to ask and started at once; Readme never does.
    expect(downloads.map((d) => d.remotePath).sort()).toEqual([`${REMOTE}/README`, `${REMOTE}/zeta`]);
    const left = useStore.getState().transfers.filter((t) => t.tabId === TAB.id).map((t) => t.name);
    expect(left).not.toContain("Readme");
  });

  it("keeps Readme waiting for README when README's own name is taken here too", async () => {
    disk = { ignoresCase: true, ignoresNormalization: false };
    localFiles = [...LOCAL_FILES, file(LOCAL, "readme", 5, "2026-11-01T10:00:00Z")];
    await pick("README", "Readme");
    // Both names are taken here: each is asked about once, as a taken name.
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading")).toHaveTextContent("README already exists");
    fireEvent.click(within(sheet).getByRole("checkbox"));
    fireEvent.click(within(sheet).getByRole("button", { name: "Keep Both" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // README goes; Readme waits for it, so the two never write one .part at once.
    await waitFor(() => expect(downloads.map((d) => d.remotePath)).toEqual([`${REMOTE}/README`]));
    expect(rows().find((r) => r.startsWith("Readme"))).toMatch(/Waiting$/);
    const first = useStore.getState().transfers.find((t) => t.name === "README")!;
    act(() =>
      useStore.getState().updateTransfer({ id: first.id, state: "done", transferred: 1200, total: 1200, current: "", error: null, partial: null }),
    );
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads[1]).toMatchObject({ remotePath: `${REMOTE}/Readme`, onExisting: "keepBoth" });
  });

  it("runs three files of one name one after another", async () => {
    disk = { ignoresCase: true, ignoresNormalization: false };
    remoteFiles = [...remoteFiles, file(REMOTE, "readme", 3, "2026-11-20T09:00:00Z")];
    await pick("README", "Readme", "readme");
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("checkbox"));
    fireEvent.click(within(sheet).getByRole("button", { name: "Keep Both" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const done = (name: string) => {
      const row = useStore.getState().transfers.find((t) => t.name === name)!;
      act(() =>
        useStore.getState().updateTransfer({ id: row.id, state: "done", transferred: 1, total: 1, current: "", error: null, partial: null }),
      );
    };
    await waitFor(() => expect(downloads).toHaveLength(1));
    done("README");
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads.map((d) => d.remotePath.split("/").pop())).toEqual(["README", "Readme"]);
    done("Readme");
    await waitFor(() => expect(downloads).toHaveLength(3));
    expect(downloads[2].remotePath.split("/").pop()).toBe("readme");
  });

  it("asks nothing where the disk tells the names apart", async () => {
    await pick("README", "Readme");
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("says it in Russian", async () => {
    applyLanguageSetting("ru");
    disk = { ignoresCase: true, ignoresNormalization: true };
    const { remote } = await open({ remote: "Файлы на db-primary", local: "Файлы на этом Mac" });
    fireEvent.mouseDown(within(remote).getByText("docs"));
    fireEvent.click(screen.getByRole("button", { name: /Скачать 1 объект/ }));
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading")).toHaveTextContent(`Два файла с именем ${CAFE_NFC} попадают в ~/docs`);
    expect(sheet).toHaveTextContent("Оба есть в этом скачивании под одним именем, записанным разными символами Unicode");
    fireEvent.click(within(sheet).getByRole("button", { name: "Пропустить" }));
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("heading")).toHaveTextContent("Readme займёт место README"));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Оба есть в этом скачивании, а диск этого Mac считает их имена одним: второй заменит первый.",
    );
  });
});

/** The words at the foot of a list: how many items, what is selected, the room left. */
const foot = (grid: HTMLElement) => grid.closest("section")!.querySelector(".bar-foot")!.firstElementChild!.textContent;

describe("the foot of a list", () => {
  it("counts what is picked and adds up the size of the files among it", async () => {
    const { local } = await open();
    expect(foot(local)).toBe("5 items");
    fireEvent.mouseDown(within(local).getByText("CHANGELOG.md"));
    fireEvent.mouseDown(within(local).getByText("README.md"), { metaKey: true });
    expect(foot(local)).toBe("2 of 5 selected, 20.6 kB");
  });

  it("gives no size for folders alone", async () => {
    const { remote } = await open();
    fireEvent.mouseDown(within(remote).getByText("assets"));
    fireEvent.mouseDown(within(remote).getByText("migrations"), { metaKey: true });
    expect(foot(remote)).toBe("2 of 5 selected");
  });

  it("says it in Russian, with the plural the number needs", async () => {
    applyLanguageSetting("ru");
    const { local } = await open({ remote: "Файлы на db-primary", local: "Файлы на этом Mac" });
    expect(foot(local)).toBe("5 объектов");
    fireEvent.mouseDown(within(local).getByText("CHANGELOG.md"));
    expect(foot(local)).toMatch(/^Выбрано 1 из 5, /);
  });
});

describe("a list that cannot be read", () => {
  it("says why where the files would be, and Try Again reads the folder again", async () => {
    remoteFailure = {
      code: "cannotList",
      args: { path: REMOTE },
      message: "cannot list",
      cause: { code: "sftp.permissionDenied", args: {}, message: "permission denied" },
    };
    render(
      <WindowChrome mac>
        <FilesView tab={TAB} active />
      </WindowChrome>,
    );
    const remote = await screen.findByRole("grid", { name: "Files on db-primary" });
    const alert = await within(remote.closest("section")!).findByRole("alert");
    expect(alert.textContent).toMatch(/cannot list \/srv\/orders\/current/i);
    expect(alert.textContent).toMatch(/denied permission/);
    // No count of items that are not there, nor the room on a server it cannot read.
    expect(foot(remote)).toBe("0 items");

    remoteFailure = null;
    fireEvent.click(within(remote.closest("section")!).getByRole("button", { name: "Try Again" }));
    await within(remote).findByText("RELEASE");
    expect(within(remote.closest("section")!).queryByRole("alert")).toBeNull();
  });

  it("says a folder is empty when it is", async () => {
    remoteFiles = [];
    render(
      <WindowChrome mac>
        <FilesView tab={TAB} active />
      </WindowChrome>,
    );
    const remote = await screen.findByRole("grid", { name: "Files on db-primary" });
    expect(await within(remote.closest("section")!).findByText("This folder is empty")).toBeInTheDocument();
    await waitFor(() => expect(foot(remote)).toBe("0 items, 66 GB available"));
  });
});

describe("a transfer that stopped", () => {
  function stopped(id: string, patch: Partial<Transfer> = {}): Transfer {
    return {
      id,
      tabId: TAB.id,
      direction: "upload",
      name: "orders-service",
      source: `${LOCAL}/orders-service`,
      from: LOCAL,
      to: REMOTE,
      onExisting: "keepBoth",
      collisions: {},
      progress: {
        id,
        state: "failed",
        transferred: 9_000_000,
        total: 19_084_000,
        current: "orders-service",
        error: { code: "sftp.connectionLost", args: {}, message: "lost" },
        partial: `${REMOTE}/orders-service.part`,
        resumed: 0,
        savedAs: null,
      },
      ...patch,
    };
  }

  it("reconnects a phone's SFTP session before resuming the interrupted upload", async () => {
    useStore.setState({ transfers: [stopped("phone-stopped")] });
    render(<WindowChrome mac><FilesView tab={TAB} active phone /></WindowChrome>);
    await screen.findByText("RELEASE");
    fireEvent.click(screen.getByRole("tab", { name: /Transfers/ }));
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    await waitFor(() => expect(uploads[0]).toMatchObject({ onExisting: "keepBoth", resumeFrom: "phone-stopped" }));
    expect(fileCalls).toContainEqual({ cmd: "sftp_close", args: { id: "s1" } });
  });

  it("uses the phone picker and the existing upload conflict decision", async () => {
    const info = useStore.getState().info!;
    useStore.setState({ tabs: [TAB], activeTab: TAB.id, info: { ...info, capabilities: { ...info.capabilities, os: "android", mobile: true } } });
    render(<WindowChrome mac><FilesView tab={TAB} active phone /></WindowChrome>);
    await screen.findByText("RELEASE");
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    const dialog = await screen.findByRole("dialog");
    expect(uploads).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep Both" }));
    await waitFor(() => expect(uploads[0]).toMatchObject({ localPath: `${LOCAL}/config.production.toml`, remoteDir: REMOTE, onExisting: "keepBoth" }));
  });

  it("says why and what is kept, and counts as stopped", async () => {
    useStore.setState({ transfers: [stopped("t1")] });
    await open();
    const table = screen.getByRole("table", { name: "Transfers" });
    expect(within(table).getByRole("alert")).toHaveTextContent("The connection for files was lost. What arrived is kept as /srv/orders/current/orders-service.part.");
    expect(table.closest("section")).toHaveTextContent("1 stopped");
  });

  it("colours only failed transfers in a mixed summary", async () => {
    const failed = stopped("failed");
    const going = { ...failed, id: "going", progress: null };
    const done = { ...failed, id: "done", progress: { ...failed.progress!, state: "done" as const, error: null } };
    const cancelled = { ...failed, id: "cancelled", progress: { ...failed.progress!, state: "cancelled" as const, error: null } };
    useStore.setState({ transfers: [going, failed, cancelled, done] });
    await open();
    const section = screen.getByRole("table", { name: "Transfers" }).closest("section")!;
    const summary = within(section).getByText("1 stopped").parentElement!;
    expect(summary).toHaveTextContent("1 in progress, 1 stopped, 1 cancelled, 1 done");
    expect(summary.querySelectorAll(".text-bad")).toHaveLength(1);
    expect(summary.querySelector(".text-bad")).toHaveTextContent("1 stopped");
  });

  it("is tried again from where it stopped, the way it was asked for, in a new row", async () => {
    useStore.setState({ transfers: [stopped("t1")] });
    await open();
    fireEvent.click(within(screen.getByRole("table", { name: "Transfers" })).getByRole("button", { name: "Try Again" }));
    expect(uploads).toEqual([{ localPath: `${LOCAL}/orders-service`, remoteDir: REMOTE, onExisting: "keepBoth", resumeFrom: "t1" }]);
    const now = useStore.getState().transfers;
    expect(now.map((t) => t.id)).not.toContain("t1");
    expect(now).toHaveLength(1);
    expect(rows()[0]).toMatch(/orders-service/);
    expect(rows()[0]).toMatch(/Starting/);
  });

  it("is forgotten with Remove, and the part file it left is deleted", async () => {
    useStore.setState({ transfers: [stopped("t1"), stopped("t2", { name: "RELEASE", source: `${LOCAL}/RELEASE` })] });
    await open();
    const table = screen.getByRole("table", { name: "Transfers" });
    fireEvent.click(within(table).getAllByRole("button", { name: "Remove" })[1]);
    await waitFor(() => expect(discarded).toEqual(["t1"]));
    expect(useStore.getState().transfers.map((t) => t.id)).toEqual(["t2"]);
    expect(uploads).toEqual([]);
  });

  it("says a cancelled transfer was cancelled, without alarm, and offers the same", async () => {
    const cancelled = stopped("t1");
    cancelled.progress = { ...cancelled.progress!, state: "cancelled", error: null, partial: null };
    useStore.setState({ transfers: [cancelled] });
    await open();
    const table = screen.getByRole("table", { name: "Transfers" });
    expect(within(table).queryByRole("alert")).toBeNull();
    expect(table).toHaveTextContent("The transfer was cancelled.");
    expect(table.closest("section")).toHaveTextContent("1 cancelled");
    expect(within(table).getByRole("button", { name: "Try Again" })).toBeInTheDocument();
  });

  it("stays to be tried again while there is no session", async () => {
    useStore.setState({ transfers: [stopped("t1")] });
    // The session never opens.
    mockIPC((cmd) => (cmd === "sftp_open" ? new Promise(() => {}) : cmd === "local_list" ? localFiles : null));
    render(
      <WindowChrome mac>
        <FilesView tab={TAB} active />
      </WindowChrome>,
    );
    const table = await screen.findByRole("table", { name: "Transfers" });
    fireEvent.click(within(table).getByRole("button", { name: "Try Again" }));
    expect(useStore.getState().transfers.map((t) => t.id)).toEqual(["t1"]);
  });
});

describe("the lists sorted by a header", () => {
  const names = (grid: HTMLElement) => columnText(0, grid);

  it("lists folders first, then by name, and says so", async () => {
    const { local } = await open();
    expect(names(local)).toEqual(["assets", "CHANGELOG.md", "config.production.toml", "orders-service", "README.md"]);
    expect(sortState(local)).toEqual({ Name: "ascending" });
  });

  it("sorts sizes as bytes, folders still first, and goes back to by name on the third click", async () => {
    const { local, remote } = await open();
    clickHeader("Size", local);
    expect(names(local)).toEqual(["assets", "config.production.toml", "README.md", "CHANGELOG.md", "orders-service"]);
    expect(sortState(local)).toEqual({ Size: "ascending" });
    pressHeader("Size", "Enter", local);
    expect(names(local)).toEqual(["assets", "orders-service", "CHANGELOG.md", "README.md", "config.production.toml"]);
    expect(sortState(local)).toEqual({ Size: "descending" });
    // The other side keeps its own order.
    expect(sortState(remote)).toEqual({ Name: "ascending" });
    pressHeader("Size", " ", local);
    expect(names(local)).toEqual(["assets", "CHANGELOG.md", "config.production.toml", "orders-service", "README.md"]);
    expect(sortState(local)).toEqual({ Name: "ascending" });
  });

  it("sorts Modified by the time, those changed at the same minute by name", async () => {
    const { remote } = await open();
    clickHeader("Modified", remote);
    expect(names(remote)).toEqual(["assets", "migrations", "config.production.toml", "orders-service", "RELEASE"]);
    clickHeader("Modified", remote);
    expect(names(remote)).toEqual(["assets", "migrations", "orders-service", "RELEASE", "config.production.toml"]);
    expect(sortState(remote)).toEqual({ Modified: "descending" });
  });

  it("reads numbers in names as numbers", async () => {
    localFiles = ["log-10.txt", "log-9.txt", "log-1.txt"].map((name) => file(LOCAL, name, 1, "2026-12-02T21:10:00Z"));
    const { local } = await open();
    expect(names(local)).toEqual(["log-1.txt", "log-9.txt", "log-10.txt"]);
  });

  it("selects a range in the order shown", async () => {
    const { local } = await open();
    clickHeader("Size", local);
    fireEvent.mouseDown(within(local).getByText("config.production.toml"));
    fireEvent.mouseDown(within(local).getByText("CHANGELOG.md"), { shiftKey: true });
    const picked = within(local)
      .getAllByRole("row")
      .filter((row) => row.getAttribute("aria-selected") === "true")
      .map((row) => row.textContent?.split(/\d/)[0]);
    expect(picked).toEqual(["config.production.toml", "README.md", "CHANGELOG.md"]);
  });

  it("remembers each side's order", async () => {
    const first = await open();
    clickHeader("Modified", first.remote);
    first.view.unmount();
    const again = await open();
    expect(sortState(again.remote)).toEqual({ Modified: "ascending" });
    expect(sortState(again.local)).toEqual({ Name: "ascending" });
  });
});

describe("the transfers sorted by a header", () => {
  const transfer = (id: string, name: string, total: number, state: "running" | "done" | "failed"): Transfer => ({
    id,
    tabId: TAB.id,
    direction: "upload",
    name,
    source: `${LOCAL}/${name}`,
    from: LOCAL,
    to: REMOTE,
    progress: { id, state, transferred: state === "running" ? total / 2 : total, total, current: name, error: null, partial: null },
  });
  const table = () => screen.getByRole("table", { name: "Transfers" });
  const names = () => columnText(0, table()).map((text) => text.replace(/as .*$/, ""));

  it("puts the latest first, then sorts by a header, and goes back to the latest first", async () => {
    await open();
    act(() =>
      useStore.setState({
        transfers: [transfer("t1", "file-10.bin", 300, "done"), transfer("t2", "file-2.bin", 20_000, "running"), transfer("t3", "file-1.bin", 1000, "done")],
      }),
    );
    // The latest on top: t3, t2, t1.
    expect(names()).toEqual(["file-1.bin", "file-2.bin", "file-10.bin"]);
    expect(sortState(table())).toEqual({});
    clickHeader("Size", table());
    expect(names()).toEqual(["file-10.bin", "file-1.bin", "file-2.bin"]);
    pressHeader("Size", "Enter", table());
    expect(names()).toEqual(["file-2.bin", "file-1.bin", "file-10.bin"]);
    expect(sortState(table())).toEqual({ Size: "descending" });
    pressHeader("Size", " ", table());
    expect(names()).toEqual(["file-1.bin", "file-2.bin", "file-10.bin"]);
    expect(sortState(table())).toEqual({});
    clickHeader("Status", table());
    expect(names()[0]).toBe("file-2.bin");
  });
});

describe("editing remote files", () => {
  it("reports watched files, dismisses a conflict and lets the user resolve it from the status line", async () => {
    const { remote } = await open();
    const file = REMOTE_FILES[2];
    fireEvent.mouseDown(within(remote).getByText(file.name));
    fireEvent.click(screen.getByRole("button", { name: "Open in Editor" }));
    const status = await screen.findByRole("button", { name: `Watching: ${file.name}` });
    act(() => editEvents?.onmessage({ id: editId, path: file.path, state: "conflict", local: file, remote: file }));
    expect(useStore.getState().pendingFileEdits.has(TAB.id)).toBe(true);
    const conflict = await screen.findByRole("dialog", { name: /changed on the host/ });
    fireEvent.click(within(conflict).getByRole("button", { name: "Cancel" }));

    fireEvent.click(status);
    const watches = await screen.findByRole("dialog", { name: "Watched Files" });
    fireEvent.click(within(watches).getByRole("button", { name: "Review Conflict" }));
    const question = await screen.findByRole("dialog", { name: /changed on the host/ });
    fireEvent.click(within(question).getByRole("button", { name: "Keep Both" }));
    await waitFor(() => expect(fileCalls).toContainEqual({
      cmd: "file_edit_action", args: { id: "s1", watchId: editId, action: "keepBoth" },
    }));

    act(() => editEvents?.onmessage({ id: editId, path: file.path, state: "failed", error: { code: "fileEditTooLarge", args: {}, message: "" } }));
    fireEvent.click(status);
    const paused = await screen.findByRole("dialog", { name: "Watched Files" });
    fireEvent.click(within(paused).getByRole("button", { name: "Try Again" }));
    await waitFor(() => expect(fileCalls).toContainEqual({
      cmd: "file_edit_action", args: { id: "s1", watchId: editId, action: "retry" },
    }));
    act(() => editEvents?.onmessage({ id: editId, path: file.path, state: "watching", saved: true }));
    expect(useStore.getState().pendingFileEdits.has(TAB.id)).toBe(false);
    fireEvent.click(within(paused).getByRole("button", { name: "Stop Watching" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: `Watching: ${file.name}` })).toBeNull());
  });

  it("uses a chosen local file or a separate host connection, closing it after the diff", async () => {
    useStore.setState({ vault: { ...useStore.getState().vault, hosts: [HOST, { ...HOST, id: "h2", label: "db-backup" }] } });
    const { local, remote } = await open();
    const file = REMOTE_FILES[2];
    const localFile = LOCAL_FILES[2];
    fireEvent.mouseDown(within(local).getByText(localFile.name));
    fireEvent.mouseDown(within(remote).getByText(file.name));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    const picker = await screen.findByRole("dialog", { name: "Compare" });
    expect(within(picker).getByDisplayValue(localFile.path)).toBeTruthy();
    fireEvent.click(within(picker).getByRole("button", { name: "Compare" }));
    await screen.findByText("new");
    expect(fileCalls).toContainEqual({
      cmd: "file_compare",
      args: { id: "s1", path: file.path, other: { kind: "local", path: localFile.path }, attempt: expect.any(String) },
    });

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    fireEvent.change(await screen.findByLabelText("Compare with"), { target: { value: "remote" } });
    fireEvent.change(screen.getByLabelText("Remote path"), { target: { value: "/etc/backup.toml" } });
    fireEvent.click(within(screen.getByRole("dialog", { name: "Compare" })).getByRole("button", { name: "Compare" }));
    await screen.findByText("db-backup · /etc/backup.toml");
    expect(fileCalls).toContainEqual({
      cmd: "file_compare",
      args: { id: "s1", path: file.path, other: { kind: "remote", id: "s2", path: "/etc/backup.toml" }, attempt: expect.any(String) },
    });
    expect(fileCalls).toContainEqual({ cmd: "sftp_close", args: { id: "s2" } });
  });

  it("shows discovered tools and saves editing and comparison preferences", async () => {
    const { view } = await open();
    fireEvent.click(screen.getByRole("button", { name: "File Tools" }));
    await screen.findByRole("option", { name: "Zed (unavailable)" });
    fireEvent.change(screen.getByLabelText("Editor"), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("Command"), { target: { value: 'code "{file}"' } });
    fireEvent.change(screen.getByLabelText("Diff tool"), { target: { value: "vsCode" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fileCalls).toContainEqual({
      cmd: "settings_set",
      args: { settings: expect.objectContaining({ files: {
        editor: "custom", editorCommand: 'code "{file}"', diff: "vsCode", diffCommand: "",
      } }) },
    }));
    view.unmount();
  });
});

describe("line comparison", () => {
  it("keeps unchanged lines aligned after a large insertion and compares empty files", () => {
    const inserted = Array.from({ length: 45 }, (_, i) => `extra ${i}`);
    const { rows, aligned } = pairLines("head\ntail", ["head", ...inserted, "tail"].join("\n"));
    expect(aligned).toBe(true);
    expect(rows).toHaveLength(47);
    expect(rows[1]).toMatchObject({ left: undefined, right: { number: 2, text: "extra 0" } });
    expect(rows.at(-1)).toMatchObject({ equal: true, left: { number: 2 }, right: { number: 47 } });
    expect(pairLines("", "").rows).toEqual([]);
    expect(pairLines("last\n", "last").rows.at(-1)).toMatchObject({ equal: false, left: { text: "" } });
  });

  it("has a bounded fallback when the two files are very different", () => {
    const left = Array.from({ length: 2600 }, (_, i) => `left ${i}`).join("\n");
    const right = Array.from({ length: 2600 }, (_, i) => `right ${i}`).join("\n");
    const result = pairLines(left, right);
    expect(result.aligned).toBe(false);
    expect(result.rows.at(-1)?.left?.number).toBe(2600);
  });
});

describe("the context menu of files", () => {
  const items = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
  const rowOf = (grid: HTMLElement, name: string) => within(grid).getByText(name).closest("[data-row]") as HTMLElement;
  const picked = (grid: HTMLElement) => [...grid.querySelectorAll('[aria-selected="true"]')].map((row) => row.getAttribute("data-row")?.split("/").pop());

  it("of a file on the host: what the toolbar does with it, and a right click selects it", async () => {
    const { remote } = await open();
    expect(fireEvent.contextMenu(rowOf(remote, "RELEASE"), { clientX: 700, clientY: 200 })).toBe(false);
    expect(picked(remote)).toEqual(["RELEASE"]);
    expect(screen.getByRole("menu", { name: "RELEASE" })).toBeInTheDocument();
    expect(items()).toEqual(["Open in Editor", "Compare…", "Download", "Rename…", "Permissions…", "Copy Path", "New Folder…", "Refresh", "Delete…"]);

    // Download goes the way the button under the list goes.
    fireEvent.click(screen.getByRole("menuitem", { name: "Download" }));
    await waitFor(() => expect(downloads.map((d) => d.remotePath)).toEqual([`${REMOTE}/RELEASE`]));
    fireEvent.click(screen.getByRole("button", { name: "Download 1 Item" }));
    await waitFor(() => expect(downloads).toHaveLength(2));
  });

  it("renames and deletes through the same sheets as the toolbar, and opens the editor", async () => {
    const { remote } = await open();
    fireEvent.contextMenu(rowOf(remote, "RELEASE"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename…" }));
    const rename = await screen.findByRole("dialog");
    expect(within(rename).getByDisplayValue("RELEASE")).toBeInTheDocument();
    fireEvent.click(within(rename).getByRole("button", { name: /Cancel/ }));

    fireEvent.contextMenu(rowOf(remote, "RELEASE"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    const confirm = await screen.findByRole("dialog");
    expect(confirm).toHaveTextContent("RELEASE");
    fireEvent.click(within(confirm).getByRole("button", { name: /Cancel/ }));

    fireEvent.contextMenu(rowOf(remote, "RELEASE"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in Editor" }));
    await waitFor(() => expect(editEvents).not.toBeNull());
  });

  it("of a folder: Open goes into it; of this computer's files: only what can be done here", async () => {
    const { local, remote } = await open();
    fireEvent.contextMenu(rowOf(local, "README.md"));
    expect(items()).toEqual(["Upload", "Copy Path", "Refresh"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(uploads).toEqual([]);

    fireEvent.contextMenu(rowOf(remote, "migrations"));
    expect(items()).toEqual(["Open↵", "Download", "Rename…", "Permissions…", "Copy Path", "New Folder…", "Refresh", "Delete…"]);
    remoteFiles = [];
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));
    await waitFor(() => expect(within(remote).queryByText("RELEASE")).toBeNull());
  });

  it("keeps a selection of several when one of them is clicked, and counts them", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { remote } = await open();
    fireEvent.mouseDown(rowOf(remote, "config.production.toml"));
    fireEvent.mouseDown(rowOf(remote, "RELEASE"), { metaKey: true });
    fireEvent.contextMenu(rowOf(remote, "RELEASE"));
    expect(picked(remote)).toEqual(["config.production.toml", "RELEASE"]);
    expect(screen.getByRole("menu", { name: "2 selected items" })).toBeInTheDocument();
    expect(items()).toEqual(["Download 2 Items", "Copy 2 Paths", "New Folder…", "Refresh", "Delete…"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy 2 Paths" }));
    await act(async () => {});
    expect(writeText).toHaveBeenCalledWith(`${REMOTE}/config.production.toml\n${REMOTE}/RELEASE`);
    expect(useStore.getState().notice?.text).toBe("2 paths copied.");

    // A right click outside the selection selects that row alone.
    fireEvent.contextMenu(rowOf(remote, "assets"));
    expect(picked(remote)).toEqual(["assets"]);
  });

  it("of the folder itself, on the empty part of the list; and from the keyboard", async () => {
    const { local, remote } = await open();
    fireEvent.contextMenu(remote.querySelector(".filler")!);
    expect(screen.getByRole("menu", { name: `Folder ${REMOTE}` })).toBeInTheDocument();
    expect(items()).toEqual(["New Folder…", "Refresh"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "New Folder…" }));
    const sheet = await screen.findByRole("dialog", { name: "New Folder" });
    fireEvent.click(within(sheet).getByRole("button", { name: /Cancel/ }));

    fireEvent.mouseDown(rowOf(local, "CHANGELOG.md"));
    local.focus();
    fireEvent.keyDown(local, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "CHANGELOG.md" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Upload" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    await waitFor(() => expect(uploads.map((u) => u.localPath)).toEqual([`${LOCAL}/CHANGELOG.md`]));
    expect(local).toHaveFocus();

    // The header opens the columns menu instead of the folder's.
    expect(fireEvent.contextMenu(within(remote).getAllByRole("columnheader")[0])).toBe(false);
    expect(screen.getByRole("menu", { name: "Columns" })).toBeInTheDocument();
  });
});

describe("rows dragged to the other pane", () => {
  const rowOf = (grid: HTMLElement, name: string) => within(grid).getByText(name).closest("[data-row]") as HTMLElement;
  const picked = (grid: HTMLElement) => [...grid.querySelectorAll('[aria-selected="true"]')].map((row) => row.getAttribute("data-row")?.split("/").pop());
  const paneOf = (grid: HTMLElement) => grid.closest("section") as HTMLElement;
  const ghost = () => document.querySelector(".drag-ghost");

  /** A press on `row` as a mouse makes it, then the pointer goes to `place`. */
  function dragTo(row: HTMLElement, place: Element) {
    fireEvent.pointerDown(row, { pointerId: 1, isPrimary: true, button: 0, pointerType: "mouse", clientX: 200, clientY: 100 });
    fireEvent.mouseDown(row);
    fireEvent.pointerMove(row, { pointerId: 1, clientX: 220, clientY: 110 });
    fireEvent.pointerMove(place, { pointerId: 1, clientX: 700, clientY: 200 });
  }
  const drop = (place: Element) => fireEvent.pointerUp(place, { pointerId: 1, clientX: 700, clientY: 200 });

  afterEach(() => cancelRowDrag());

  it("uploads a file dropped on the host's pane, as Upload does", async () => {
    const { local, remote } = await open();
    dragTo(rowOf(local, "README.md"), rowOf(remote, "RELEASE"));
    expect(ghost()).toHaveTextContent("README.md");
    expect(paneOf(remote)).toHaveAttribute("data-drop-over");
    expect(paneOf(local)).not.toHaveAttribute("data-drop-over");
    drop(rowOf(remote, "RELEASE"));
    await waitFor(() => expect(uploads.map((u) => [u.localPath, u.remoteDir])).toEqual([[`${LOCAL}/README.md`, REMOTE]]));
    expect(ghost()).toBeNull();
  });

  it("downloads what is dropped on this computer's pane, as Download does", async () => {
    const { local, remote } = await open();
    dragTo(rowOf(remote, "RELEASE"), local);
    expect(paneOf(local)).toHaveAttribute("data-drop-over");
    drop(local);
    await waitFor(() => expect(downloads.map((d) => [d.remotePath, d.localDir])).toEqual([[`${REMOTE}/RELEASE`, LOCAL]]));
  });

  it("carries all the selected, files and folders alike, when one of them is dragged, and asks about the names that are taken", async () => {
    const { local, remote } = await open();
    fireEvent.mouseDown(rowOf(local, "assets"));
    fireEvent.mouseDown(rowOf(local, "README.md"), { shiftKey: true });
    expect(picked(local)).toHaveLength(5);
    dragTo(rowOf(local, "CHANGELOG.md"), remote);
    expect(ghost()).toHaveTextContent("5 items");
    // The press did not undo the selection.
    expect(picked(local)).toHaveLength(5);
    drop(remote);
    // The same question the button asks: three names are taken on the host.
    const sheet = await screen.findByRole("dialog");
    expect(sheet).toHaveTextContent("db-primary");
    expect(uploads.map((u) => u.localPath).sort()).toEqual([`${LOCAL}/CHANGELOG.md`, `${LOCAL}/README.md`]);
  });

  it("a row outside the selection is dragged alone", async () => {
    const { local, remote } = await open();
    fireEvent.mouseDown(rowOf(local, "assets"));
    dragTo(rowOf(local, "README.md"), remote);
    expect(ghost()).toHaveTextContent("README.md");
    drop(remote);
    await waitFor(() => expect(uploads.map((u) => u.localPath)).toEqual([`${LOCAL}/README.md`]));
  });

  it("a click on one of several selected rows, without dragging, chooses it alone", async () => {
    const { local } = await open();
    fireEvent.mouseDown(rowOf(local, "assets"));
    fireEvent.mouseDown(rowOf(local, "README.md"), { shiftKey: true });
    const row = rowOf(local, "CHANGELOG.md");
    fireEvent.pointerDown(row, { pointerId: 1, isPrimary: true, button: 0, pointerType: "mouse", clientX: 200, clientY: 100 });
    fireEvent.mouseDown(row);
    expect(picked(local)).toHaveLength(5);
    fireEvent.pointerUp(row, { pointerId: 1, clientX: 200, clientY: 100 });
    expect(picked(local)).toEqual(["CHANGELOG.md"]);
  });

  it("starts nothing when dropped on the pane it came from, outside both, or cancelled with Esc", async () => {
    const { local, remote } = await open();
    dragTo(rowOf(local, "README.md"), rowOf(local, "assets"));
    expect(paneOf(local)).not.toHaveAttribute("data-drop-over");
    drop(rowOf(local, "assets"));

    dragTo(rowOf(local, "README.md"), document.body);
    drop(document.body);

    dragTo(rowOf(local, "README.md"), remote);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(ghost()).toBeNull();
    expect(paneOf(remote)).not.toHaveAttribute("data-drop-over");
    drop(remote);

    await act(async () => {});
    expect(uploads).toEqual([]);
    expect(downloads).toEqual([]);
    expect(useStore.getState().transfers).toEqual([]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("is not taken by a host that is not connected", async () => {
    remoteFailure = null;
    mockIPC((cmd, args) => {
      const a = args as Record<string, unknown>;
      if (cmd === "sftp_open") throw { code: "connectionLost", args: {}, message: "lost" };
      if (cmd === "local_list") return a.path === LOCAL ? localFiles : [];
      return null;
    });
    render(
      <WindowChrome mac>
        <FilesView tab={TAB} active />
      </WindowChrome>,
    );
    const local = await screen.findByRole("grid", { name: "Files on this Mac" });
    await within(local).findByText("README.md");
    const other = screen.getByRole("region", { name: "Files on db-primary" });
    dragTo(rowOf(local, "README.md"), other);
    expect(other).not.toHaveAttribute("data-drop-over");
    drop(other);
    await act(async () => {});
    expect(useStore.getState().transfers).toEqual([]);
  });
});
