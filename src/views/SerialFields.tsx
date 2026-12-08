import { useTranslation } from "react-i18next";
import { FormRow, Popup, Refusal, TextField } from "../components/ui";
import type { SerialConfig } from "../lib/api";

export const DEFAULT_SERIAL: SerialConfig = {kind:"serial", baud:115200, dataBits:8, parity:"none", stopBits:1, flow:"none"};
export function SerialBaudField({ value, change, problem }: {
  value: SerialConfig;
  change(value: SerialConfig): void;
  problem: string | null;
}) {
  const { t } = useTranslation();
  return (
    <FormRow label={t("hostEditor.line.baud")} htmlFor="serial-baud">
      <TextField
        id="serial-baud"
        inputMode="numeric"
        type="number"
        min={1}
        max={4000000}
        value={value.baud || ""}
        aria-invalid={!!problem}
        aria-describedby={problem ? "serial-baud-error" : undefined}
        onChange={(event) => change({ ...value, baud: Number(event.target.value) })}
      />
      {problem && <Refusal><span id="serial-baud-error">{problem}</span></Refusal>}
    </FormRow>
  );
}

export function SerialFields({value,change}:{value:SerialConfig;change(v:SerialConfig):void}) {
  const {t}=useTranslation();
  return <>
    {([['dataBits',[5,6,7,8]],['stopBits',[1,2]]] as const).map(([field, options])=><FormRow key={field} label={t(`hostEditor.line.${field}`)} htmlFor={field}><Popup id={field} value={value[field]} onChange={e=>change({...value,[field]:Number(e.target.value)})}>{options.map(n=><option key={n}>{n}</option>)}</Popup></FormRow>)}
    {([['parity',['none','even','odd']],['flow',['none','hardware','software']]] as const).map(([field,options])=><FormRow key={field} label={t(`hostEditor.line.${field}`)} htmlFor={field}><Popup id={field} value={value[field]} onChange={e=>change({...value,[field]:e.target.value})}>{options.map(option=><option key={option} value={option}>{t(`hostEditor.line.${option}`)}</option>)}</Popup></FormRow>)}
  </>;
}
