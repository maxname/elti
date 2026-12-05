// "Install Command-Line Tool…" in the app menu. The shell links the `elti`
// that ships inside the app into ~/.local/bin; the sheet here says where it
// went and how to tell Claude about it, and asks first when the name is taken.

import { listen } from "@tauri-apps/api/event";
import { SquareTerminal, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { type CliInstall as Result, api } from "../lib/api";
import { errorText } from "../lib/errors";
import { punctuation } from "../lib/i18n";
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
      setStage({ state: "failed", error: errorText(error) });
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
  const { t } = useTranslation();
  const hint = result.pathHint;
  const title = result.change === "unchanged" ? t("cli.alreadyInstalled") : t("cli.installed");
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
        <Para>{t("cli.isALink")}</Para>
        <dl className={FACTS}>
          <dt className="text-right text-ink3">{t("cli.command")}</dt>
          <dd className={FACT}>{result.path}</dd>
          <dt className="text-right text-ink3">{t("cli.linksTo")}</dt>
          <dd className={FACT}>{result.target}</dd>
        </dl>

        {hint && (
          <Snippet title={hint.checked ? t("cli.notOnPath", { dir: hint.dir }) : t("cli.pathUnchecked")} text={hint.line}>
            {hint.checked ? t("cli.notFoundYet") : t("cli.ifNotFound", { dir: hint.dir })}
            {punctuation().gap}
            {hint.once
              ? t("cli.runOnce")
              : hint.file
                ? t("cli.addLineTo", { file: hint.file })
                : t("cli.addLine")}
          </Snippet>
        )}
        <Snippet title="Claude Code" text={`claude mcp add elti -- ${shellWord(result.path)} mcp`}>
          {t("cli.claudeCode")}
        </Snippet>
        <Snippet title="Claude Desktop" text={config}>
          {t("cli.claudeDesktop")}
        </Snippet>
      </SheetQuestion>
      <SheetFooter>
        <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
          {t("common.done")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

function OccupiedSheet({ found, onReplace, onClose }: { found: Occupied; onReplace(): void; onClose(): void }) {
  const { t } = useTranslation();
  const title = t("cli.inTheWay");

  return (
    <Sheet label={title} width={520} onClose={onClose} onSubmit={onClose}>
      <SheetQuestion icon={<TriangleAlert size={28} style={{ strokeWidth: 1.5 }} />} title={title}>
        <Para>
          {found.linksTo ? t("cli.foreignLink") : t("cli.foreignFile")}
        </Para>
        <dl className={FACTS}>
          <dt className="text-right text-ink3">{found.linksTo ? t("cli.link") : t("cli.file")}</dt>
          <dd className={FACT}>{found.path}</dd>
          {found.linksTo && (
            <>
              <dt className="text-right text-ink3">{t("cli.linksTo")}</dt>
              <dd className={FACT}>{found.linksTo}</dd>
            </>
          )}
        </dl>
      </SheetQuestion>
      <SheetFooter
        danger={
          <Button kind="danger" size="lg" onClick={onReplace}>
            {t("cli.replace")}
          </Button>
        }
      >
        <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
          {t("common.cancel")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

function FailedSheet({ error, onRetry, onClose }: { error: string; onRetry(): void; onClose(): void }) {
  const { t } = useTranslation();
  const title = t("cli.notInstalled");

  return (
    <Sheet label={title} width={480} onClose={onClose} onSubmit={onRetry}>
      <SheetQuestion icon={<TriangleAlert size={28} style={{ strokeWidth: 1.5 }} />} title={title}>
        <Para className="selectable break-words">{error}</Para>
      </SheetQuestion>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵">
          {t("common.tryAgain")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** Text to paste somewhere else: what it is for, the text, and a button that copies it. */
function Snippet({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  const { t } = useTranslation();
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
        <Button size="sm" aria-label={t("cli.copyLabel", { title })} onClick={copy}>
          {copied ? t("common.copied") : t("common.copy")}
        </Button>
      </div>
      <pre className="field field-mono selectable h-auto px-[7px] py-1 leading-[18px] break-all whitespace-pre-wrap">
        {text}
      </pre>
      {copied === false && <Refusal>{t("cli.notCopied")}</Refusal>}
    </section>
  );
}

/** A path as one word of a shell command. */
function shellWord(path: string): string {
  return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
}
