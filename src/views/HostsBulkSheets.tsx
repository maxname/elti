// The sheets of several selected hosts: which group they go to, which tags
// they gain and lose, and the question before many sessions open at once.
// What the sheets do to the vault is in ./hostActions.ts.

import { MonitorUp } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { tagsByUse } from "../components/chrome";
import { Button, Checkbox, FormRow, Hint, Para, Popup, Refusal, Sheet, SheetFooter, SheetForm, SheetQuestion, SheetTitle, TextField } from "../components/ui";
import { type Group, type Host, api } from "../lib/api";
import { mutate } from "../lib/store";
import { moveHosts, parseTags, tagHosts } from "./hostActions";

const NO_GROUP = "";
const NEW_GROUP = "__new__";

/** Where the selected hosts go: a group there is, a new one, or out of every group. */
export function MoveHostsSheet({ hosts, groups, onClose }: { hosts: readonly Host[]; groups: readonly Group[]; onClose(): void }) {
  const { t } = useTranslation();
  // The first group that would change something, so that Enter does.
  const [choice, setChoice] = useState<string>(
    () => groups.find((group) => hosts.some((host) => host.groupId !== group.id))?.id ?? (groups.length === 0 ? NEW_GROUP : NO_GROUP),
  );
  const [name, setName] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = t("hosts.moveSheet.title", { count: hosts.length });
  const ready = choice !== NEW_GROUP || !!name.trim();

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setRefusal(null);
    let group: Pick<Group, "id" | "name"> | null = groups.find((each) => each.id === choice) ?? null;
    if (choice === NEW_GROUP) {
      const created = await mutate(() => api.groupSave({ name: name.trim() }), setRefusal);
      if (!created) {
        setBusy(false);
        return;
      }
      group = created;
    }
    await moveHosts(hosts, group);
    onClose();
  };

  return (
    <Sheet label={title} width={440} refusal={refusal} onClose={onClose} onSubmit={submit}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <FormRow label={t("hostEditor.group")} htmlFor="move-group" top={choice === NEW_GROUP}>
          <Popup id="move-group" className="min-w-0 flex-1" data-autofocus value={choice} onChange={(event) => setChoice(event.target.value)}>
            <option value={NO_GROUP}>{t("common.none")}</option>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
            <option value={NEW_GROUP}>{t("hostEditor.newGroup")}</option>
          </Popup>
          {choice === NEW_GROUP && (
            <TextField
              autoFocus
              className="basis-full"
              value={name}
              placeholder={t("hostEditor.newGroupName")}
              aria-label={t("hostEditor.newGroupName")}
              aria-invalid={refusal ? true : undefined}
              onChange={(event) => setName(event.target.value)}
            />
          )}
          <Refusal>{refusal}</Refusal>
        </FormRow>
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!ready || busy}>
          {t("hosts.moveSheet.confirm")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** Tags for the selected hosts: new ones typed in, and those some of them carry ticked to be taken off. */
export function TagHostsSheet({ hosts, onClose }: { hosts: readonly Host[]; onClose(): void }) {
  const { t } = useTranslation();
  const carried = useMemo(() => tagsByUse(hosts), [hosts]);
  const [adding, setAdding] = useState("");
  const [removing, setRemoving] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const title = t("hosts.tagsSheet.title", { count: hosts.length });
  const add = parseTags(adding);
  const ready = add.length > 0 || removing.size > 0;

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    // A tag both typed and ticked is wanted: typing it is the later word.
    await tagHosts(hosts, add, [...removing].filter((tag) => !add.includes(tag)));
    onClose();
  };

  return (
    <Sheet label={title} width={460} dirty={ready} onClose={onClose} onSubmit={submit}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <FormRow label={t("hosts.tagsSheet.add")} htmlFor="tags-add" top>
          <TextField id="tags-add" data-autofocus className="min-w-0 flex-1" value={adding} onChange={(event) => setAdding(event.target.value)} />
          <Hint>{t("hosts.tagsSheet.addHint")}</Hint>
        </FormRow>
        {carried.length > 0 && (
          <FormRow label={t("hosts.tagsSheet.remove")} top>
            <div role="group" aria-label={t("hosts.tagsSheet.remove")} className="flex max-h-[168px] min-w-0 flex-1 flex-col gap-1 overflow-y-auto py-[3px]">
              {carried.map(([tag, count]) => (
                <Checkbox
                  key={tag}
                  className="min-w-0"
                  label={
                    <>
                      <span className="break-all">{tag}</span>{" "}
                      <span className="tnum text-[11px] text-ink3">{t("hosts.tagsSheet.onHosts", { on: count, total: hosts.length })}</span>
                    </>
                  }
                  checked={removing.has(tag)}
                  onChange={(checked) =>
                    setRemoving((previous) => {
                      const next = new Set(previous);
                      if (checked) next.add(tag);
                      else next.delete(tag);
                      return next;
                    })
                  }
                />
              ))}
            </div>
          </FormRow>
        )}
      </SheetForm>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" disabled={!ready || busy}>
          {t("hosts.tagsSheet.confirm")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}

/** Asked before more than a few sessions open at once: each is a tab and a sign-in. */
export function ConnectAllSheet({ count, onConnect, onClose }: { count: number; onConnect(): void; onClose(): void }) {
  const { t } = useTranslation();
  const title = t("hosts.connectAll.title", { count });
  const connect = () => {
    onClose();
    onConnect();
  };
  return (
    <Sheet label={title} width={480} discardFreely onClose={onClose} onSubmit={connect}>
      <SheetQuestion icon={<MonitorUp size={28} style={{ strokeWidth: 1.5 }} />} title={title}>
        <Para>{t("hosts.connectAll.text")}</Para>
      </SheetQuestion>
      <SheetFooter>
        <Button size="lg" keys="esc" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button kind="primary" size="lg" type="submit" keys="↵" data-autofocus>
          {t("common.connect")}
        </Button>
      </SheetFooter>
    </Sheet>
  );
}
