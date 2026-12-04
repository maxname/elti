import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Answer, AuthPrompt, HostKeyChangedRequest, Question } from "../lib/api";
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
  useStore.setState({ questions: [], declined: [], section: "hosts", query: "" });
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
    expect(useStore.getState().query).toBe(changed.savedFingerprint);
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

  it("keeps very long words in a box that scrolls", () => {
    render(<Prompts />);
    const long = "Read this carefully. ".repeat(400);
    ask({ kind: "auth", id: "q2", prompt: code({ instructions: long }) });
    const note = screen.getByRole("note");
    expect(note.textContent).toContain(long.trim());
    expect(note).toHaveClass("max-h-[180px]", "overflow-y-auto");
  });
});
