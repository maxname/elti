// "Install Command-Line Tool…" in the app menu. The shell links the `elti`
// that ships inside the app into ~/.local/bin; the sheet here says where it
// went and how to tell Claude about it, and asks first when the name is taken.

import { listen } from "@tauri-apps/api/event";
import { SquareTerminal, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { type CliInstall as Result, api, errorMessage } from "../lib/api";
import { Button, Para, Refusal, Sheet, SheetFooter, SheetQuestion } from "./ui";

type Installed = Extract<Result, { state: "installed" }>;
type Occupied = Extract<Result, { state: "occupied" }>;
type Stage = Installed | Occupied | { state: "failed"; error: string };

export function CliInstall() {
  const [stage, setStage] = useState<Stage | null>(null);
  const busy = useRef(false);

  const install = useRef(async (replace: boolean) => {
    if (busy.current) return;
    busy.current = true;
    try {
      setStage(await api.cliInstall(replace));
    } catch (error) {
      setStage({ state: "failed", error: errorMessage(error) });
    } finally {
      busy.current = false;
    }
  }).current;

  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    void listen<string>("menu", (event) => {
      if (event.payload === "install-cli") void install(false);
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else stop = unlisten;
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [install]);

  const close = () => setStage(null);
  if (!stage) return null;
  if (stage.state === "installed") return <InstalledSheet result={stage} onClose={close} />;
  if (stage.state === "occupied") return <OccupiedSheet found={stage} onReplace={() => install(true)} onClose={close} />;
  return <FailedSheet error={stage.error} onRetry={() => install(false)} onClose={close} />;
}

const FACTS = "mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1 text-[12px] leading-[18px]";
const FACT = "selectable font-mono text-[11.5px] break-all";

function InstalledSheet({ result, onClose }: { result: Installed; onClose(): void }) {
  const hint = result.pathHint;
  const title =
    result.change === "unchanged" ? "The elti command is already installed" : "The elti command is installed";
  // Laid out by hand: the generic pretty-printer spreads `args` over three lines.
  const config = [
    "{",
    '  "mcpServers": {',
    '    "elti": {',
    `      "command": ${JSON.stringify(result.path)},`,
    '      "args": ["mcp"]',
    "    }",
    "  }",
    "}",
  ].join("\n");

  return (
    <Sheet label={title} width={560} onClose={onClose} onSubmit={onClose}>
      <SheetQuestion icon={<SquareTerminal size={28} style={{ strokeWidth: 1.5 }} />} title={title}>
        <Para>
          It is a link to the copy inside this app, so it stays up to date with Elti. If you move the app, install the
          command again.
        </Para>
        <dl className={FACTS}>
          <dt className="text-right text-ink3">Command</dt>
          <dd className={FACT}>{result.path}</dd>
          <dt className="text-right text-ink3">Links to</dt>
          <dd className={FACT}>{result.target}</dd>
        </dl>

        {hint && (
          <Snippet title={hint.checked ? `${hint.dir} is not on your PATH` : "Your PATH could not be checked"} text={hint.line}>
            {hint.checked
              ? "A terminal will not find elti by name yet. "
              : `If a terminal does not find elti by name, ${hint.dir} is missing from your PATH. `}
            {hint.once
              ? "Run this once, then open a new terminal window."
              : hint.file
                ? `Add this line to ${hint.file}, then open a new terminal window.`
                : "Add this line to your shell's start-up file, then open a new terminal window."}
          </Snippet>
        )}
        <Snippet title="Claude Code" text={`claude mcp add elti -- ${shellWord(result.path)} mcp`}>
          Run this in a terminal to register elti as an MCP server.
        </Snippet>
        <Snippet title="Claude Desktop" text={config}>
          Open Settings, Developer, Edit Config and add this to claude_desktop_config.json, then restart Claude. If the
          file already has mcpServers, add only the elti entry to it.
        </Snippet>
      </SheetQuestion>
      <SheetFooter>
        <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
          Done
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

function OccupiedSheet({ found, onReplace, onClose }: { found: Occupied; onReplace(): void; onClose(): void }) {
  const title = "Another elti is in the way";

  return (
    <Sheet label={title} width={520} onClose={onClose} onSubmit={onClose}>
      <SheetQuestion icon={<TriangleAlert size={28} style={{ strokeWidth: 1.5 }} />} title={title}>
        <Para>
          {found.linksTo
            ? "There is already a link with this name, and Elti did not make it. Replacing it removes the link; what it points to stays where it is."
            : "There is already a file with this name, and Elti did not put it there. Replacing it deletes the file."}
        </Para>
        <dl className={FACTS}>
          <dt className="text-right text-ink3">{found.linksTo ? "Link" : "File"}</dt>
          <dd className={FACT}>{found.path}</dd>
          {found.linksTo && (
            <>
              <dt className="text-right text-ink3">Links to</dt>
              <dd className={FACT}>{found.linksTo}</dd>
            </>
          )}
        </dl>
      </SheetQuestion>
      <SheetFooter
        danger={
          <Button kind="danger" size="lg" onClick={onReplace}>
            Replace
          </Button>
        }
      >
        <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
          Cancel
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

function FailedSheet({ error, onRetry, onClose }: { error: string; onRetry(): void; onClose(): void }) {
  const title = "The elti command was not installed";

  return (
    <Sheet label={title} width={480} onClose={onClose} onSubmit={onRetry}>
      <SheetQuestion icon={<TriangleAlert size={28} style={{ strokeWidth: 1.5 }} />} title={title}>
        <Para className="selectable break-words">{error}</Para>
      </SheetQuestion>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          Cancel
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵">
          Try Again
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** Text to paste somewhere else: what it is for, the text, and a button that copies it. */
function Snippet({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  const [copied, setCopied] = useState<boolean | null>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="mt-2 flex flex-col gap-1.5">
      <div className="flex items-end gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] leading-4 font-semibold">{title}</h3>
          <p className="mt-0.5 text-[12px] leading-4 text-ink2">{children}</p>
        </div>
        <Button size="sm" aria-label={`Copy: ${title}`} onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre className="field field-mono selectable h-auto px-[7px] py-1 leading-[18px] break-all whitespace-pre-wrap">
        {text}
      </pre>
      {copied === false && <Refusal>The text could not be copied. Select it and press ⌘C.</Refusal>}
    </section>
  );
}

/** A path as one word of a shell command. */
function shellWord(path: string): string {
  return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
}
