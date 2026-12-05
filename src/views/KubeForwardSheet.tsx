import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { EnvironmentSheet } from "../components/EnvironmentSheet";
import { Button, FormRow, Para, Refusal, SheetFooter, SheetForm, TextField } from "../components/ui";
import { api, type KubeTarget, type PortForward } from "../lib/api";
import { mutate } from "../lib/store";

interface Props {
  target: KubeTarget;
  ports?: number[];
  forward?: PortForward;
  copy?: boolean;
  onSaved: (rule: PortForward) => void;
  onClose: () => void;
}

export function KubeForwardSheet({ target, ports = [], forward, copy, onSaved, onClose }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const [label, setLabel] = useState(forward ? (copy ? t("forwards.copyName", { name: forward.label }) : forward.label) : "");
  const [local, setLocal] = useState(forward && !copy ? String(forward.bindPort) : "");
  const [port, setPort] = useState(forward ? String(forward.destPort) : ports[0]?.toString() ?? "");
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const editing = forward && !copy;
  const title = t(editing ? "kubernetes.forward.edit" : "kubernetes.forward.title");
  const validPort = (value: string) => /^\d{1,5}$/.test(value) && Number(value) > 0 && Number(value) <= 65535;
  const valid = validPort(local) && validPort(port);
  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setRefusal(null);
    const saved = await mutate(() => api.forwardSave({
      id: editing ? forward.id : undefined,
      label,
      kind: "kubernetes",
      kubernetes: { context: target.context, namespace: target.namespace, pod: target.pod },
      bindAddress: forward?.bindAddress ?? "127.0.0.1",
      bindPort: Number(local),
      destHost: "",
      destPort: Number(port),
      startOnLaunch: false,
    }), setRefusal);
    setSaving(false);
    if (!saved) return;
    onClose();
    onSaved(saved);
  };

  return (
    <EnvironmentSheet group="container" label={title} width={600} refusal={refusal} onClose={onClose} onSubmit={() => void save()}>
      <SheetForm>
        <Para><span className="break-all font-mono">{target.context} · {target.namespace}/{target.pod}</span></Para>
        <FormRow label={t("forwards.sheet.name")} htmlFor={`${id}-label`}>
          <TextField id={`${id}-label`} className="min-w-0 flex-1" value={label} onChange={(event) => setLabel(event.target.value)} />
        </FormRow>
        <FormRow label={t("kubernetes.forward.podPort")} htmlFor={`${id}-remote`}>
          <TextField id={`${id}-remote`} mono inputMode="numeric" maxLength={5} list={`${id}-ports`} value={port} onChange={(event) => setPort(event.target.value)} />
          <datalist id={`${id}-ports`}>{ports.map((p) => <option key={p} value={p} />)}</datalist>
        </FormRow>
        <FormRow label={t("kubernetes.forward.localPort")} htmlFor={`${id}-local`}>
          <TextField id={`${id}-local`} data-autofocus mono inputMode="numeric" maxLength={5} value={local} onChange={(event) => setLocal(event.target.value)} />
        </FormRow>
        {refusal && <Refusal>{refusal}</Refusal>}
      </SheetForm>
      <SheetFooter>
        <Button size="lg" onClick={onClose}>{t("common.cancel")}</Button>
        <Button kind="primary" size="lg" type="submit" disabled={!valid || saving}>
          {t(editing ? "common.save" : "kubernetes.forward.add")}
        </Button>
      </SheetFooter>
    </EnvironmentSheet>
  );
}
