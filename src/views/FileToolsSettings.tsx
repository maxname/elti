import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, FormRow, Para, Popup, Sheet, SheetFooter, SheetForm, SheetTitle, TextField } from "../components/ui";
import { api, type FilesSettings, type FileTools } from "../lib/api";
import { useStore } from "../lib/store";

const DEFAULT: FilesSettings = { editor: "system", editorCommand: "", diff: "builtin", diffCommand: "" };

export function FileToolsSettings({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const field = useId();
  const [value, setValue] = useState(useStore.getState().settings.files ?? DEFAULT);
  const [available, setAvailable] = useState<FileTools | null>(null);
  useEffect(() => {
    let alive = true;
    void api.fileToolsAvailable().then((tools) => {
      if (alive) setAvailable(tools);
    }, () => undefined);
    return () => { alive = false; };
  }, []);

  const title = t("fileEditor.settings");
  const save = () => {
    void useStore.getState().saveSettings((settings) => ({ ...settings, files: value }));
    onClose();
  };
  const editorKeys = ["system", "vsCode", "zed", "sublime", "custom"] as const;
  const diffKeys = ["builtin", "vsCode", "custom"] as const;
  const label = (key: (typeof editorKeys)[number] | (typeof diffKeys)[number]) => {
    const name = t(`fileEditor.tools.${key}`);
    const missing = available && (key === "vsCode" || key === "sublime" || key === "zed") && !available[key];
    return missing ? t("fileEditor.unavailable", { tool: name }) : name;
  };
  return (
    <Sheet label={title} width={640} onClose={onClose} onSubmit={save}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <FormRow label={t("fileEditor.editor")} htmlFor={field}>
          <Popup id={field} value={value.editor} onChange={(event) => setValue({ ...value, editor: event.target.value as FilesSettings["editor"] })}>
            {editorKeys.map((key) => <option key={key} value={key}>{label(key)}</option>)}
          </Popup>
        </FormRow>
        {value.editor === "custom" && (
          <FormRow label={t("fileEditor.command")} htmlFor={`${field}-editor`} top>
            <TextField id={`${field}-editor`} className="w-full" mono required value={value.editorCommand} maxLength={4096} onChange={(event) => setValue({ ...value, editorCommand: event.target.value })} />
            <Para>{t("fileEditor.editorCommandHint")}</Para>
          </FormRow>
        )}
        <FormRow label={t("fileEditor.diffTool")} htmlFor={`${field}-diff`}>
          <Popup id={`${field}-diff`} value={value.diff} onChange={(event) => setValue({ ...value, diff: event.target.value as FilesSettings["diff"] })}>
            {diffKeys.map((key) => <option key={key} value={key}>{label(key)}</option>)}
          </Popup>
        </FormRow>
        {value.diff === "custom" && (
          <FormRow label={t("fileEditor.command")} htmlFor={`${field}-diff-command`} top>
            <TextField id={`${field}-diff-command`} className="w-full" mono required value={value.diffCommand} maxLength={4096} onChange={(event) => setValue({ ...value, diffCommand: event.target.value })} />
            <Para>{t("fileEditor.diffCommandHint")}</Para>
          </FormRow>
        )}
      </SheetForm>
      <SheetFooter>
        <Button size="lg" onClick={onClose}>{t("common.cancel")}</Button>
        <Button kind="primary" size="lg" type="submit">{t("common.save")}</Button>
      </SheetFooter>
    </Sheet>
  );
}
