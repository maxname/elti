import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { InspectorSection } from "../components/panes";
import { Button, Checkbox, FormRow, Hint, Popup, TextArea, TextField } from "../components/ui";
import type { RecipeResult, RecipeStep, SnippetParameter } from "../lib/api";
import { locale } from "../lib/i18n";
import { plainText } from "../lib/runs";
import { MAX_STEPS, MAX_VALUE_BYTES } from "../lib/snippetParameters";

export function RecipeSteps({ steps, onChange }: { steps: RecipeStep[]; onChange(steps: RecipeStep[]): void }) {
  const { t } = useTranslation();
  const id = useId();
  const update = (index: number, patch: Partial<RecipeStep>) =>
    onChange(steps.map((step, i) => i === index ? { ...step, ...patch } : step));
  const move = (index: number, offset: number) => {
    const next = [...steps];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange(next);
  };
  return (
    <>
      {steps.map((step, index) => (
        <FormRow key={index} label={t("snippetRecipe.step", { index: index + 2 })} htmlFor={`${id}-${index}`} top>
          <TextArea id={`${id}-${index}`} rows={3} value={step.script} onChange={(event) => update(index, { script: event.target.value })} />
          <Checkbox label={t("snippetRecipe.requiresSuccess")} checked={step.requiresSuccess}
            onChange={(requiresSuccess) => update(index, { requiresSuccess })} />
          <div className="flex flex-wrap gap-2">
            {steps.length > 1 && <>
              <Button size="sm" disabled={index === 0} onClick={() => move(index, -1)}>{t("snippetRecipe.moveUp")}</Button>
              <Button size="sm" disabled={index === steps.length - 1} onClick={() => move(index, 1)}>{t("snippetRecipe.moveDown")}</Button>
            </>}
            {steps.length > 1 && <Button size="sm" onClick={() => onChange(steps.filter((_, i) => i !== index))}>{t("snippetRecipe.removeStep")}</Button>}
          </div>
        </FormRow>
      ))}
      <FormRow label="">
        <Button size="sm" disabled={steps.length + 1 >= MAX_STEPS}
          onClick={() => onChange([...steps, { script: "", requiresSuccess: true }])}>{t("snippetRecipe.addStep")}</Button>
      </FormRow>
    </>
  );
}

export function ParameterDefinitions({ names, fields, onChange }: {
  names: string[];
  fields: Record<string, SnippetParameter>;
  onChange(name: string, field: SnippetParameter): void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {names.map((name) => {
        const field = Object.hasOwn(fields, name) ? fields[name] : { defaultValue: "", hint: "" };
        return (
          <FormRow key={name} label={name} top>
            <div className="flex min-w-0 flex-col gap-1">
              <TextField aria-label={t("snippetRecipe.defaultFor", { name })} placeholder={t("snippetRecipe.defaultValue")}
                maxLength={MAX_VALUE_BYTES} value={field.defaultValue}
                onChange={(event) => onChange(name, { ...field, defaultValue: event.target.value })} />
              <TextField aria-label={t("snippetRecipe.hintFor", { name })} placeholder={t("snippetRecipe.hint")}
                maxLength={MAX_VALUE_BYTES} value={field.hint}
                onChange={(event) => onChange(name, { ...field, hint: event.target.value })} />
            </div>
          </FormRow>
        );
      })}
      <FormRow label=""><Hint>{t("snippetRecipe.definitionHelp")}</Hint></FormRow>
    </>
  );
}

export function SavedRecipeResult({ history }: { history: RecipeResult[] }) {
  const { t } = useTranslation();
  const [runId, setRunId] = useState(history[0].id);
  const [picked, setPicked] = useState(0);
  const result = history.find((run) => run.id === runId) ?? history[0];
  const format = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "medium" });
  const index = Math.min(picked, result.steps.length - 1);
  return (
    <InspectorSection title={t("snippetRecipe.lastResults")}>
      <div className="flex min-w-0 flex-col gap-2 px-3.5">
        <Popup aria-label={t("snippetRecipe.history")} value={result.id} onChange={(event) => {
          setRunId(event.target.value);
          setPicked(0);
        }}>
          {history.map((run) => <option key={run.id} value={run.id}>{format.format(run.startedAt)}</option>)}
        </Popup>
        {result.stopped && <Hint>{t("snippetRecipe.stopped")}</Hint>}
        {result.finishedAt === null && <Hint>{t("snippetRecipe.incomplete")}</Hint>}
        {index >= 0 && (
          <>
            <Popup aria-label={t("snippetRecipe.resultStep")} value={index} onChange={(event) => setPicked(Number(event.target.value))}>
              {result.steps.map((_, i) => <option key={i} value={i}>{t("snippetRecipe.step", { index: i + 1 })}</option>)}
            </Popup>
            <ul className="max-h-48 overflow-y-auto text-[12px]">
              {result.steps[index].map((host) => (
                <li key={host.hostId} className="py-1">
                  <div className="flex flex-wrap justify-between gap-x-2">
                    <span className="min-w-0 break-all">{host.label}</span>
                    <span className="text-ink2">
                      {t(`snippetRecipe.result.${host.state}`)}
                      {host.exitCode !== null && host.exitCode !== 0 && ` · ${host.exitCode}`}
                    </span>
                  </div>
                  {host.outputTail && <pre className="selectable mt-1 break-all whitespace-pre-wrap text-ink2">{plainText(host.outputTail).trimEnd()}</pre>}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </InspectorSection>
  );
}
