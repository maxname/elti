// A name that is taken where a transfer goes: one question per file, with
// both copies side by side, and a way to answer the rest of them at once.

import { File, Folder, Laptop } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, Checkbox, HostMark, Para, Sheet, SheetFooter, SheetQuestion, Tag } from "../components/ui";
import type { FileEntry } from "../lib/api";
import { type Answer, type Clash, newer } from "../lib/conflicts";
import { formatBytes, formatDateTime, parentPath, tildePath } from "../lib/format";
import { type Language, language, sentences, t } from "../lib/i18n";
import { onThisMachine, useOs } from "../lib/platform";

/** Wide enough for the four buttons on one line: the Russian names are longer. */
const WIDTH: Record<Language, number> = { en: 600, ru: 680, "zh-Hans": 600 };

export function ConflictSheet({
  clash,
  rest,
  host,
  color,
  home,
  onAnswer,
}: {
  clash: Clash;
  /** The clashes of the same batch still to come after this one. */
  rest: readonly Clash[];
  host: string;
  color: string;
  home: string;
  onAnswer(answer: Answer, sameForRest: boolean): void;
}) {
  const { t } = useTranslation();
  const [same, setSame] = useState(false);
  const os = useOs();
  if (clash.kind === "batch" && clash.file) {
    return <BatchSheet clash={clash} file={clash.file} rest={rest} host={host} color={color} home={home} onAnswer={onAnswer} />;
  }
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
      ? onThisMachine(os, { mac: t("files.conflict.mergesLocalMac"), windows: t("files.conflict.mergesLocalWindows"), other: t("files.conflict.mergesLocal") })
      : onThisMachine(os, { mac: t("files.conflict.replacesLocalMac"), windows: t("files.conflict.replacesLocalWindows"), other: t("files.conflict.replacesLocal") });
  // "Readme" for "README", or the same name in another Unicode form: the disk takes them as one.
  // The same name in another normal form looks the same on screen, so it is said in words.
  const otherForm =
    clash.existing.name !== clash.source.name && clash.existing.name.normalize("NFC") === clash.source.name.normalize("NFC");
  const alias =
    clash.existing.name === clash.source.name
      ? ""
      : otherForm
        ? onThisMachine(os, { mac: t("files.conflict.sameFormMac"), windows: t("files.conflict.sameFormWindows"), other: t("files.conflict.sameForm") })
        : t(onThisMachine(os, { mac: "files.conflict.sameNameMac", windows: "files.conflict.sameNameWindows", other: "files.conflict.sameName" } as const), {
            name: clash.existing.name,
          });
  const sameFor = sameForText(clash, rest);
  const position = positionText(clash);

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
        <Para>{sentences(what, alias, position)}</Para>
      </SheetQuestion>
      <div className="flex min-h-0 flex-col gap-3 pr-6 pb-5 pl-[66px]">
        <div className="flex flex-wrap gap-2.5">
          <Copy
            caption={onThisMachine(os, { mac: t("files.thisMac"), windows: t("files.thisPc"), other: t("files.thisComputer") })}
            mark={<Laptop size={14} className="text-ink2" style={{ strokeWidth: 1.8 }} />}
            entry={here}
            newer={newest === "ours"}
          />
          <Copy caption={host} mark={<HostMark color={color} />} entry={there} newer={newest === "theirs"} />
        </div>
        {sameFor && <Checkbox label={sameFor} checked={same} onChange={setSame} />}
      </div>
      <Answers upload={upload} onAnswer={answer} />
    </Sheet>
  );
}

/**
 * Two files of one download that land on the same name here: README and
 * Readme from a server that tells case apart, onto a disk that does not.
 * The later one would replace the earlier.
 */
function BatchSheet({
  clash,
  file,
  rest,
  host,
  color,
  home,
  onAnswer,
}: {
  clash: Clash;
  file: FileEntry;
  rest: readonly Clash[];
  host: string;
  color: string;
  home: string;
  onAnswer(answer: Answer, sameForRest: boolean): void;
}) {
  const { t } = useTranslation();
  const [same, setSame] = useState(false);
  const earlier = clash.existing;
  const folder = tildePath(clash.into ?? clash.to, home);
  // The same name in another normal form looks the same on screen, so it is said in words.
  const otherForm = earlier.name.normalize("NFC") === file.name.normalize("NFC");
  const title = otherForm
    ? t("files.conflict.batchTitleForm", { name: file.name, folder })
    : t("files.conflict.batchTitle", { name: file.name, other: earlier.name });
  const os = useOs();
  const what = otherForm
    ? onThisMachine(os, { mac: t("files.conflict.batchFormMac"), windows: t("files.conflict.batchFormWindows"), other: t("files.conflict.batchForm") })
    : onThisMachine(os, { mac: t("files.conflict.batchMac"), windows: t("files.conflict.batchWindows"), other: t("files.conflict.batch") });
  const position = positionText(clash);
  const sameFor = sameForText(clash, rest);
  // Both are on the server: each is named by where it is in what is downloaded.
  const base = parentPath(clash.source.path);
  const shown = (entry: FileEntry) => (entry.path.startsWith(`${base}/`) ? entry.path.slice(base.length + 1) : entry.name);
  const newest = newer(earlier.modified, file.modified);
  const answer = (choice: Answer) => onAnswer(choice, same);

  return (
    <Sheet label={title} width={WIDTH[language()]} onClose={() => onAnswer("stop", false)} onSubmit={() => answer("replace")}>
      <SheetQuestion
        icon={<File size={28} style={{ strokeWidth: 1.5 }} />}
        title={<span className="break-words [overflow-wrap:anywhere]">{title}</span>}
      >
        <Para>{sentences(what, position)}</Para>
      </SheetQuestion>
      <div className="flex min-h-0 flex-col gap-3 pr-6 pb-5 pl-[66px]">
        <div className="flex flex-wrap gap-2.5">
          <Copy caption={shown(earlier)} mark={<HostMark color={color} />} entry={earlier} newer={newest === "ours"} title={host} />
          <Copy caption={shown(file)} mark={<HostMark color={color} />} entry={file} newer={newest === "theirs"} title={host} />
        </div>
        {sameFor && <Checkbox label={sameFor} checked={same} onChange={setSame} />}
      </div>
      <Answers upload={false} onAnswer={answer} />
    </Sheet>
  );
}

/** The name a question is about: the file inside a folder, or the source itself. */
function nameOf(clash: Clash): string {
  return clash.file?.name ?? clash.source.name;
}

/** "This is the first of 2 files with a name that is taken.", or nothing for a lone question. */
function positionText(clash: Clash): string {
  if (clash.of < 2) return "";
  return clash.index === 0
    ? t("files.conflict.first", { count: clash.of })
    : t("files.conflict.later", { count: clash.of, position: clash.index + 1 });
}

/** The box that gives the answer to the rest of the batch, or `null` when there is no rest. */
function sameForText(clash: Clash, rest: readonly Clash[]): string | null {
  if (rest.length === 0) return null;
  if (rest.length > 1) return t("files.conflict.sameForRest", { count: rest.length });
  return clash.of === 2
    ? t("files.conflict.sameForOther", { name: nameOf(rest[0]) })
    : t("files.conflict.sameForLast", { name: nameOf(rest[0]) });
}

/** Stop on the left, apart; Skip, Keep Both and Replace, the default, on the right. */
function Answers({ upload, onAnswer }: { upload: boolean; onAnswer(answer: Answer): void }) {
  const { t } = useTranslation();
  return (
    <SheetFooter
      danger={
        <Button size="lg" onClick={() => onAnswer("stop")}>
          {upload ? t("files.conflict.stopUpload") : t("files.conflict.stopDownload")}
        </Button>
      }
    >
      <Button size="lg" onClick={() => onAnswer("skip")}>
        {t("files.conflict.skip")}
      </Button>
      <Button size="lg" onClick={() => onAnswer("keepBoth")}>
        {t("files.conflict.keepBoth")}
      </Button>
      <Button kind="primary" size="lg" type="submit" keys="↵">
        {t("files.conflict.replace")}
      </Button>
    </SheetFooter>
  );
}

/** One of the two copies: where it is, how big, when it changed. */
export function Copy({
  caption,
  mark,
  entry,
  newer,
  title,
}: {
  caption: string;
  /** Where the copy is, when the caption is something else. */
  title?: string;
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
        <span className="min-w-0 flex-1 truncate" title={title ?? caption}>
          {caption}
        </span>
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
