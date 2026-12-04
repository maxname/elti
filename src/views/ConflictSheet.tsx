// A name that is taken where a transfer goes: one question per file, with
// both copies side by side, and a way to answer the rest of them at once.

import { File, Folder, Laptop } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Checkbox, HostMark, Para, Sheet, SheetFooter, SheetQuestion, Tag } from "../components/ui";
import type { FileEntry } from "../lib/api";
import { type Answer, type Clash, newer } from "../lib/conflicts";
import { formatBytes, formatDateTime, tildePath } from "../lib/format";
import { type Language, language } from "../lib/i18n";

/** Wide enough for the four buttons on one line: the Russian names are longer. */
const WIDTH: Record<Language, number> = { en: 600, ru: 680 };

export function ConflictSheet({
  clash,
  rest,
  host,
  color,
  mac,
  home,
  onAnswer,
}: {
  clash: Clash;
  /** The clashes of the same batch still to come after this one. */
  rest: readonly Clash[];
  host: string;
  color: string;
  mac: boolean;
  home: string;
  onAnswer(answer: Answer, sameForRest: boolean): void;
}) {
  const { t } = useTranslation();
  const [same, setSame] = useState(false);
  const upload = clash.direction === "upload";
  const folder = clash.existing.kind === "dir";
  const title = t("files.conflict.title", {
    name: clash.source.name,
    folder: upload ? clash.to : tildePath(clash.to, home),
  });

  const what = upload
    ? folder
      ? t("files.conflict.mergesRemote", { host })
      : t("files.conflict.replacesRemote", { host })
    : folder
      ? mac
        ? t("files.conflict.mergesLocalMac")
        : t("files.conflict.mergesLocal")
      : mac
        ? t("files.conflict.replacesLocalMac")
        : t("files.conflict.replacesLocal");
  // "Readme" for "README", or the same name in another Unicode form: the disk takes them as one.
  // The same name in another normal form looks the same on screen, so it is said in words.
  const otherForm =
    clash.existing.name !== clash.source.name && clash.existing.name.normalize("NFC") === clash.source.name.normalize("NFC");
  const alias =
    clash.existing.name === clash.source.name
      ? ""
      : otherForm
        ? mac
          ? t("files.conflict.sameFormMac")
          : t("files.conflict.sameForm")
        : mac
          ? t("files.conflict.sameNameMac", { name: clash.existing.name })
          : t("files.conflict.sameName", { name: clash.existing.name });
  const position =
    clash.of < 2
      ? ""
      : clash.index === 0
        ? t("files.conflict.first", { count: clash.of })
        : t("files.conflict.later", { count: clash.of, position: clash.index + 1 });

  const sameFor =
    rest.length === 0
      ? null
      : rest.length > 1
        ? t("files.conflict.sameForRest", { count: rest.length })
        : clash.of === 2
          ? t("files.conflict.sameForOther", { name: rest[0].source.name })
          : t("files.conflict.sameForLast", { name: rest[0].source.name });

  // The copy here always stands on the left, as its list does.
  const source = clash.source.entry ?? null;
  const here = upload ? source : clash.existing;
  const there = upload ? clash.existing : source;
  const newest = newer(here?.modified, there?.modified);

  const answer = (choice: Answer) => onAnswer(choice, same);

  return (
    <Sheet label={title} width={WIDTH[language()]} onClose={() => onAnswer("stop", false)} onSubmit={() => answer("replace")}>
      <SheetQuestion
        icon={folder ? <Folder size={28} style={{ strokeWidth: 1.5 }} /> : <File size={28} style={{ strokeWidth: 1.5 }} />}
        title={<span className="break-words [overflow-wrap:anywhere]">{title}</span>}
      >
        <Para>{[what, alias, position].filter(Boolean).join(" ")}</Para>
      </SheetQuestion>
      <div className="flex min-h-0 flex-col gap-3 pr-6 pb-5 pl-[66px]">
        <div className="flex flex-wrap gap-2.5">
          <Copy
            caption={mac ? t("files.thisMac") : t("files.thisComputer")}
            mark={<Laptop size={14} className="text-ink2" style={{ strokeWidth: 1.8 }} />}
            entry={here}
            newer={newest === "ours"}
          />
          <Copy caption={host} mark={<HostMark color={color} />} entry={there} newer={newest === "theirs"} />
        </div>
        {sameFor && <Checkbox label={sameFor} checked={same} onChange={setSame} />}
      </div>
      <SheetFooter
        danger={
          <Button size="lg" onClick={() => answer("stop")}>
            {upload ? t("files.conflict.stopUpload") : t("files.conflict.stopDownload")}
          </Button>
        }
      >
        <Button size="lg" onClick={() => answer("skip")}>
          {t("files.conflict.skip")}
        </Button>
        <Button size="lg" onClick={() => answer("keepBoth")}>
          {t("files.conflict.keepBoth")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵">
          {t("files.conflict.replace")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** One of the two copies: where it is, how big, when it changed. */
function Copy({
  caption,
  mark,
  entry,
  newer,
}: {
  caption: string;
  mark: ReactNode;
  /** `null` when nothing is known of it, as of a file dropped from Finder that could not be read. */
  entry: FileEntry | null;
  newer: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-1.5 rounded-[6px] bg-well px-[11px] pt-[9px] pb-2.5 shadow-(--sunk)">
      <div className="flex min-w-0 items-center gap-[7px] text-[12px] leading-4 font-semibold">
        {mark}
        <span className="min-w-0 flex-1 truncate">{caption}</span>
        {newer && <Tag>{t("files.conflict.newer")}</Tag>}
      </div>
      <div className="flex flex-col gap-0.5 text-[12px] leading-4 text-ink2">
        <span className="font-mono text-[11.5px]">
          {!entry ? "–" : entry.kind === "dir" ? t("files.conflict.folder") : formatBytes(entry.size)}
        </span>
        {entry?.modified != null && <span>{t("files.conflict.changed", { date: formatDateTime(entry.modified * 1000) })}</span>}
      </div>
    </div>
  );
}
