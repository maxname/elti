import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Answer, AppInfo, AuthPrompt, HostKeyChangedRequest, Question } from "../lib/api";
import { applyLanguageSetting } from "../lib/i18n";
import { useStore } from "../lib/store";
import { Prompts } from "./Prompts";

/** What the sheets answered, in order. */
let answers: { id: string; answer: Answer }[] = [];
let overlay: HTMLElement;

beforeEach(() => {
  applyLanguageSetting("en");
  answers = [];
  mockIPC((cmd, args) => {
    if (cmd === "prompt_answer") answers.push(args as { id: string; answer: Answer });
    return null;
  });
  overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  useStore.setState({ questions: [], declined: [], section: "hosts", query: "", info: null });
});

afterEach(() => {
  overlay.remove();
  clearMocks();
});

const changed: HostKeyChangedRequest = {
  host: "198.51.100.31",
  port: 22,
  label: "staging-db",
  algorithm: "ssh-ed25519",
  knownHostId: "6f1c2a54-9d7e-4a43-8a3b-2a1f0e9c7d11",
  savedFingerprint: "SHA256:u7HkZ2bNq4LxW9cTfR1oYvE5sPa8JdM3gXiC6yKtB0Q",
  savedAt: new Date(2026, 8, 14, 10, 12).getTime(),
  offeredFingerprint: "SHA256:R3fWx9KpLm2VbQ8sTz5cNy1HdGa7JoUe4XiC0tYkB6M",
};

function password(patch: Partial<AuthPrompt> = {}): AuthPrompt {
  return {
    question: "q1",
    target: "admin@192.0.2.40",
    host: "nas",
    user: "admin",
    kind: "password",
    triesLeft: 3,
    afterKey: null,
    title: "Password for admin on nas",
    instructions: "",
    fields: [{ label: "Password", secret: true }],
    canRemember: true,
    keyName: null,
    keyFile: null,
    ...patch,
  };
}

function code(patch: Partial<AuthPrompt> = {}): AuthPrompt {
  return password({
    question: "q2",
    target: "ops@203.0.113.10",
    host: "bastion",
    user: "ops",
    kind: "server",
    triesLeft: null,
    afterKey: "ops-ed25519",
    title: "",
    fields: [{ label: "Verification code:", secret: false }],
    canRemember: false,
    ...patch,
  });
}

/** A question arriving from the core, as the `prompt` event does. */
function ask(question: Question) {
  act(() => useStore.getState().ask(question));
}

/** The core is done with a question, as the `prompt-closed` event says. */
function close(id: string) {
  act(() => useStore.getState().answered(id));
}

async function settle() {
  await act(async () => {});
}

describe("the host key changed", () => {
  it("shows both keys and the date, and disconnects by default", async () => {
    render(<Prompts />);
    ask({ kind: "hostKeyChanged", id: "k1", request: changed });

    expect(screen.getByRole("dialog", { name: "The host key for staging-db has changed" })).toBeInTheDocument();
    expect(screen.getByText(/than the one saved on 14 Sep 2026\./)).toBeInTheDocument();
    expect(screen.getByText("Nothing has been sent to the server.")).toBeInTheDocument();
    expect(screen.getByText("Saved on 14 Sep 2026")).toBeInTheDocument();
    expect(screen.getByText(`ED25519 ${changed.savedFingerprint}`)).toBeInTheDocument();
    expect(screen.getByText(`ED25519 ${changed.offeredFingerprint}`)).toBeInTheDocument();
    const disconnect = screen.getByRole("button", { name: /^Disconnect/ });
    expect(disconnect).toHaveAttribute("type", "submit");
    expect(disconnect).toHaveFocus();

    fireEvent.submit(screen.getByRole("dialog"));
    await settle();
    expect(answers).toEqual([{ id: "k1", answer: { kind: "hostKeyChanged", replace: false } }]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("escape disconnects too", async () => {
    render(<Prompts />);
    ask({ kind: "hostKeyChanged", id: "k1", request: changed });
    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(answers).toEqual([{ id: "k1", answer: { kind: "hostKeyChanged", replace: false } }]);
  });

  it("replaces the saved key only after asking once more", async () => {
    render(<Prompts />);
    ask({ kind: "hostKeyChanged", id: "k1", request: changed });
    fireEvent.click(screen.getByRole("button", { name: "Replace Saved Key…" }));
    expect(screen.getByRole("dialog", { name: "Replace the saved key for staging-db?" })).toBeInTheDocument();
    expect(screen.getByText(/forget the one saved on 14 Sep 2026/)).toBeInTheDocument();
    // The safe way out is the default, and leads back.
    expect(screen.getByRole("button", { name: /^Cancel/ })).toHaveFocus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "The host key for staging-db has changed" })).toBeInTheDocument();
    expect(answers).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Replace Saved Key…" }));
    fireEvent.click(screen.getByRole("button", { name: "Replace and Connect" }));
    await settle();
    expect(answers).toEqual([{ id: "k1", answer: { kind: "hostKeyChanged", replace: true } }]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the saved key in Known Hosts, without connecting", async () => {
    render(<Prompts />);
    ask({ kind: "hostKeyChanged", id: "k1", request: changed });
    fireEvent.click(screen.getByRole("button", { name: "Show in Known Hosts" }));
    await settle();
    expect(answers).toEqual([{ id: "k1", answer: { kind: "hostKeyChanged", replace: false } }]);
    expect(useStore.getState().section).toBe("knownHosts");
    expect(useStore.getState().query).toBe(changed.host);
  });
});

describe("the password", () => {
  it("is asked for the user on the host, and waits for the server after Sign In", async () => {
    render(<Prompts />);
    ask({ kind: "auth", id: "q1", prompt: password() });
    expect(screen.getByRole("dialog", { name: "Password for admin on nas" })).toBeInTheDocument();
    expect(screen.getByText(/nas asks for a password\. It travels to the server inside the encrypted connection/)).toBeInTheDocument();
    const field = screen.getByPlaceholderText("Password");
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute("type", "password");
    expect(field).toHaveAttribute("aria-label", "Password for admin on nas");
    // Nothing typed, nothing to send: an empty try would cost one of three.
    const signIn = screen.getByRole("button", { name: /^Sign In/ });
    expect(signIn).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.change(field, { target: { value: "hunter2" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Save the password in the vault" }));
    fireEvent.submit(screen.getByRole("dialog"));
    await settle();
    expect(answers).toEqual([{ id: "q1", answer: { kind: "auth", reply: { values: ["hunter2"], remember: true } } }]);
    // Still there while the server checks; a second ↵ sends nothing more.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Sign In/ })).toBeDisabled();
    fireEvent.submit(screen.getByRole("dialog"));
    await settle();
    expect(answers).toHaveLength(1);

    // Accepted: the core closes the question.
    close("q1");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("refused, the same sheet flinches and says how many tries are left", async () => {
    render(<Prompts />);
    ask({ kind: "auth", id: "q1", prompt: password() });
    const sheet = screen.getByRole("dialog");
    fireEvent.change(screen.getByPlaceholderText("Password"), { target: { value: "wrong" } });
    fireEvent.submit(sheet);
    await settle();

    ask({ kind: "auth", id: "q1", prompt: password({ kind: "passwordAgain", triesLeft: 2 }) });
    expect(useStore.getState().questions).toHaveLength(1);
    // The very same sheet, not a new one.
    expect(screen.getByRole("dialog")).toBe(sheet);
    expect(sheet).toHaveClass("sheet-refused");
    expect(screen.getByRole("alert")).toHaveTextContent("The server did not accept that password. 2 tries left.");
    const field = screen.getByPlaceholderText("Password");
    expect(field).toHaveValue("");
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription("The server did not accept that password. 2 tries left.");

    fireEvent.change(field, { target: { value: "wrong again" } });
    fireEvent.submit(sheet);
    await settle();
    ask({ kind: "auth", id: "q1", prompt: password({ kind: "passwordAgain", triesLeft: 1 }) });
    expect(screen.getByRole("alert")).toHaveTextContent("The server did not accept that password. 1 try left.");
    expect(answers.map((a) => a.answer)).toEqual([
      { kind: "auth", reply: { values: ["wrong"], remember: false } },
      { kind: "auth", reply: { values: ["wrong again"], remember: false } },
    ]);
  });

  it("cancelled, answers nothing and closes", async () => {
    render(<Prompts />);
    ask({ kind: "auth", id: "q1", prompt: password() });
    fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
    await settle();
    expect(answers).toEqual([{ id: "q1", answer: { kind: "auth", reply: null } }]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("walked away from while the server checks, is declined if it comes back", async () => {
    render(<Prompts />);
    ask({ kind: "auth", id: "q1", prompt: password() });
    fireEvent.change(screen.getByPlaceholderText("Password"), { target: { value: "wrong" } });
    fireEvent.submit(screen.getByRole("dialog"));
    await settle();
    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();

    ask({ kind: "auth", id: "q1", prompt: password({ kind: "passwordAgain", triesLeft: 2 }) });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(answers.at(-1)).toEqual({ id: "q1", answer: { kind: "auth", reply: null } });
  });

  it("counts the tries left the Russian way", () => {
    applyLanguageSetting("ru");
    render(<Prompts />);
    ask({ kind: "auth", id: "q1", prompt: password({ kind: "passwordAgain", triesLeft: 1 }) });
    expect(screen.getByRole("dialog", { name: "Пароль для admin на nas" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Сервер не принял этот пароль. Осталась 1 попытка.");
    ask({ kind: "auth", id: "q1", prompt: password({ kind: "passwordAgain", triesLeft: 2 }) });
    expect(screen.getByRole("alert")).toHaveTextContent("Сервер не принял этот пароль. Осталось 2 попытки.");
    ask({ kind: "auth", id: "q1", prompt: password({ kind: "passwordAgain", triesLeft: 5 }) });
    expect(screen.getByRole("alert")).toHaveTextContent("Сервер не принял этот пароль. Осталось 5 попыток.");
  });
});

describe("the server's question", () => {
  it("shows the server's words apart from the app's, and sends the answer", async () => {
    render(<Prompts />);
    ask({ kind: "auth", id: "q2", prompt: code() });
    expect(screen.getByRole("heading", { name: "bastion asks one more question" })).toBeInTheDocument();
    expect(screen.getByText("After accepting your key, the server sent this:")).toBeInTheDocument();
    expect(screen.getByRole("note", { name: "The question from the server" })).toHaveTextContent("Verification code:");
    expect(screen.getByText(/The words above come from bastion, not from Elti\./)).toBeInTheDocument();
    const field = screen.getByLabelText("Answer to the question from bastion");
    expect(field).toHaveAttribute("type", "text");
    expect(field).toHaveAttribute("placeholder", "Your answer");
    expect(screen.queryByRole("checkbox")).toBeNull();

    fireEvent.change(field, { target: { value: "492 817" } });
    fireEvent.click(screen.getByRole("button", { name: /^Send Answer/ }));
    await settle();
    expect(answers).toEqual([{ id: "q2", answer: { kind: "auth", reply: { values: ["492 817"], remember: false } } }]);

    // The next round comes to the same sheet, with fields of its own.
    ask({
      kind: "auth",
      id: "q2",
      prompt: code({ instructions: "Two more.", fields: [{ label: "PIN:", secret: true }, { label: "Token:", secret: false }] }),
    });
    expect(screen.queryByRole("alert")).toBeNull();
    const notes = screen.getAllByRole("note");
    expect(notes.map((n) => n.textContent)).toEqual(["Two more.", "PIN:", "Token:"]);
    const fields = screen.getAllByLabelText("Answer to the question from bastion");
    expect(fields.map((f) => [f.getAttribute("type"), (f as HTMLInputElement).value])).toEqual([
      ["password", ""],
      ["text", ""],
    ]);
    close("q2");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asked without a key first, says just that the server sent it; with no words, shows no box", () => {
    render(<Prompts />);
    ask({ kind: "auth", id: "q2", prompt: code({ afterKey: null, fields: [{ label: "", secret: true }] }) });
    expect(screen.getByRole("heading", { name: "bastion asks a question" })).toBeInTheDocument();
    expect(screen.getByText("The server sent this:")).toBeInTheDocument();
    expect(screen.queryByRole("note")).toBeNull();
    // An empty answer is the server's business: it may want just ↵.
    expect(screen.getByRole("button", { name: /^Send Answer/ })).toBeEnabled();
  });

  it("refused, the same sheet flinches and says how many tries are left, as for a password", async () => {
    render(<Prompts />);
    ask({ kind: "auth", id: "q2", prompt: code({ triesLeft: 3 }) });
    const sheet = screen.getByRole("dialog");
    // The first time there is nothing to say yet.
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(screen.getByLabelText("Answer to the question from bastion"), { target: { value: "111 111" } });
    fireEvent.submit(sheet);
    await settle();

    ask({ kind: "auth", id: "q2", prompt: code({ kind: "serverAgain", triesLeft: 2 }) });
    expect(useStore.getState().questions).toHaveLength(1);
    expect(screen.getByRole("dialog")).toBe(sheet);
    expect(sheet).toHaveClass("sheet-refused");
    expect(screen.getByRole("alert")).toHaveTextContent("The server did not accept that answer. 2 tries left.");
    // The server's words stay, and the answer starts empty.
    expect(screen.getByRole("note", { name: "The question from the server" })).toHaveTextContent("Verification code:");
    const field = screen.getByLabelText("Answer to the question from bastion");
    expect(field).toHaveValue("");
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription("The server did not accept that answer. 2 tries left.");

    fireEvent.change(field, { target: { value: "222 222" } });
    fireEvent.submit(sheet);
    await settle();
    sheet.classList.remove("sheet-refused");
    ask({ kind: "auth", id: "q2", prompt: code({ kind: "serverAgain", triesLeft: 1 }) });
    expect(sheet).toHaveClass("sheet-refused");
    expect(screen.getByRole("alert")).toHaveTextContent("The server did not accept that answer. 1 try left.");
    expect(answers.map((a) => a.answer)).toEqual([
      { kind: "auth", reply: { values: ["111 111"], remember: false } },
      { kind: "auth", reply: { values: ["222 222"], remember: false } },
    ]);
  });

  it("counts the tries left for an answer in Russian and Chinese", () => {
    applyLanguageSetting("ru");
    render(<Prompts />);
    ask({ kind: "auth", id: "q2", prompt: code({ kind: "serverAgain", triesLeft: 1 }) });
    expect(screen.getByRole("alert")).toHaveTextContent("Сервер не принял этот ответ. Осталась 1 попытка.");
    ask({ kind: "auth", id: "q2", prompt: code({ kind: "serverAgain", triesLeft: 2 }) });
    expect(screen.getByRole("alert")).toHaveTextContent("Сервер не принял этот ответ. Осталось 2 попытки.");
    ask({ kind: "auth", id: "q2", prompt: code({ kind: "serverAgain", triesLeft: 5 }) });
    expect(screen.getByRole("alert")).toHaveTextContent("Сервер не принял этот ответ. Осталось 5 попыток.");
    act(() => applyLanguageSetting("zh-Hans"));
    expect(screen.getByRole("alert")).toHaveTextContent("服务器未接受该回答。还可尝试 5 次。");
  });

  it("keeps very long words in a box that scrolls", () => {
    render(<Prompts />);
    const long = "Read this carefully. ".repeat(400);
    ask({ kind: "auth", id: "q2", prompt: code({ instructions: long }) });
    const note = screen.getByRole("note");
    expect(note.textContent).toContain(long.trim());
    expect(note).toHaveClass("max-h-[180px]", "overflow-y-auto");
  });
});

const INFO: AppInfo = {
  version: "0.0.0",
  capabilities: { os: "macos", localTerminal: true, sshAgent: true, sshConfigImport: true },
  home: "/Users/pi",
  vaultError: null,
  systemLanguages: ["en-GB"],
};

function passphrase(patch: Partial<AuthPrompt> = {}): AuthPrompt {
  return password({
    question: "q3",
    target: "pi@192.0.2.53",
    host: "pi-hole",
    user: "pi",
    kind: "passphrase",
    triesLeft: null,
    title: "Passphrase for the key homelab-rsa",
    fields: [{ label: "Passphrase", secret: true }],
    keyName: "homelab-rsa",
    keyFile: "/Users/pi/.ssh/id_rsa",
    ...patch,
  });
}

describe("the passphrase of a key", () => {
  it("says which key and where it is, and keeps the key unlocked until Elti quits unless told otherwise", async () => {
    useStore.setState({ info: INFO });
    render(<Prompts />);
    ask({ kind: "auth", id: "q3", prompt: passphrase() });
    expect(screen.getByRole("dialog", { name: "Passphrase for the key homelab-rsa" })).toBeInTheDocument();
    expect(
      screen.getByText("The key in ~/.ssh/id_rsa is locked with a passphrase. It unlocks the key on this Mac and is never sent to pi-hole."),
    ).toBeInTheDocument();
    const field = screen.getByPlaceholderText("Passphrase");
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute("type", "password");
    const unlock = screen.getByRole("button", { name: /^Unlock/ });
    expect(unlock).toBeDisabled();
    const keep = screen.getByLabelText("Keep the key unlocked");
    expect(keep).toHaveValue("quit");
    expect(screen.getByRole("checkbox", { name: "Save the passphrase in the vault" })).not.toBeChecked();

    fireEvent.change(field, { target: { value: "correct horse" } });
    fireEvent.submit(screen.getByRole("dialog"));
    await settle();
    expect(answers).toEqual([{ id: "q3", answer: { kind: "auth", reply: { values: ["correct horse"], remember: false, keep: true } } }]);
    // Waits while the key is checked; the core closes the question once it opens.
    expect(screen.getByRole("button", { name: /^Unlock/ })).toBeDisabled();
    close("q3");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("can keep the key for this sign-in only, or save the passphrase instead", async () => {
    render(<Prompts />);
    ask({ kind: "auth", id: "q3", prompt: passphrase({ keyFile: null }) });
    expect(screen.getByText(/^The key is locked with a passphrase\. It unlocks the key on this computer/)).toBeInTheDocument();
    // On Windows the machine is "this PC", as Windows calls it.
    act(() => useStore.setState({ info: { ...INFO, capabilities: { ...INFO.capabilities, os: "windows" } } }));
    expect(screen.getByText(/^The key is locked with a passphrase\. It unlocks the key on this PC/)).toBeInTheDocument();
    act(() => useStore.setState({ info: null }));
    const field = screen.getByPlaceholderText("Passphrase");
    fireEvent.change(screen.getByLabelText("Keep the key unlocked"), { target: { value: "once" } });
    fireEvent.change(field, { target: { value: "one" } });
    fireEvent.submit(screen.getByRole("dialog"));
    await settle();

    ask({ kind: "auth", id: "q3", prompt: passphrase({ kind: "passphraseAgain", keyFile: null }) });
    fireEvent.click(screen.getByRole("checkbox", { name: "Save the passphrase in the vault" }));
    // Saved, there is nothing to keep unlocked.
    expect(screen.getByLabelText("Keep the key unlocked")).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText("Passphrase"), { target: { value: "two" } });
    fireEvent.submit(screen.getByRole("dialog"));
    await settle();
    expect(answers.map((a) => a.answer)).toEqual([
      { kind: "auth", reply: { values: ["one"], remember: false, keep: false } },
      { kind: "auth", reply: { values: ["two"], remember: true, keep: false } },
    ]);
  });

  it("a wrong one makes the sheet flinch every time and says why under the field", async () => {
    render(<Prompts />);
    ask({ kind: "auth", id: "q3", prompt: passphrase() });
    const sheet = screen.getByRole("dialog");
    expect(screen.queryByRole("alert")).toBeNull();
    for (const attempt of ["wrong", "wrong again"]) {
      sheet.classList.remove("sheet-refused");
      fireEvent.change(screen.getByPlaceholderText("Passphrase"), { target: { value: attempt } });
      fireEvent.submit(sheet);
      await settle();
      ask({ kind: "auth", id: "q3", prompt: passphrase({ kind: "passphraseAgain" }) });
      expect(screen.getByRole("dialog")).toBe(sheet);
      expect(sheet).toHaveClass("sheet-refused");
      const field = screen.getByPlaceholderText("Passphrase");
      expect(field).toHaveValue("");
      expect(field).toHaveFocus();
      expect(field).toHaveAccessibleDescription("That passphrase does not unlock the key.");
      expect(screen.getByRole("alert")).toHaveTextContent("That passphrase does not unlock the key.");
    }
  });

  it("cancelled, answers nothing and closes", async () => {
    render(<Prompts />);
    ask({ kind: "auth", id: "q3", prompt: passphrase() });
    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(answers).toEqual([{ id: "q3", answer: { kind: "auth", reply: null } }]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a very long path and name inside the sheet", () => {
    const long = `/Users/pi/${"keys/".repeat(60)}id_rsa`;
    render(<Prompts />);
    ask({ kind: "auth", id: "q3", prompt: passphrase({ keyFile: long, keyName: "k".repeat(300) }) });
    expect(screen.getByText(new RegExp(`The key in ${long}`))).toHaveClass("[overflow-wrap:anywhere]");
  });

  it("speaks Russian", () => {
    applyLanguageSetting("ru");
    useStore.setState({ info: INFO });
    render(<Prompts />);
    ask({ kind: "auth", id: "q3", prompt: passphrase({ kind: "passphraseAgain" }) });
    expect(screen.getByRole("dialog", { name: "Фраза для ключа homelab-rsa" })).toBeInTheDocument();
    expect(screen.getByText(/^Ключ из ~\/\.ssh\/id_rsa заперт парольной фразой\. Она отпирает ключ на этом Mac/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Эта фраза не отпирает ключ.");
    expect(screen.getByRole("option", { name: "Пока Elti не закроется" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Отпереть/ })).toBeInTheDocument();
  });
});
