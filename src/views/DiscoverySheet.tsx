import { open } from "@tauri-apps/plugin-dialog";
import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Button, Checkbox, Popup, TextField, Sheet, SheetTitle, SheetFooter, SheetForm, FormRow, Refusal, Hint } from "../components/ui";
import { api } from "../lib/api";
import { providers, type Source, type Provider, type Batch } from "../lib/discovery";
import { errorText } from "../lib/errors";
import { useStore } from "../lib/store";
function blank(): Source {
  return {
    id: crypto.randomUUID(),
    name: "",
    provider: "ansible",
    location: "",
    profile: "default",
    privateIp: false,
    periodic: false,
    username: "root",
  };
}
export function DiscoverySheet({ close }: { close(): void }) {
  const { t } = useTranslation();
  const [sources, setSources] = useState<Source[]>([]),
    [draft, setDraft] = useState(blank),
    [id, setId] = useState(""),
    [token, setToken] = useState(""),
    [batch, setBatch] = useState<Batch | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState<string[]>([]),
    [remove, setRemove] = useState<string[]>([]),
    [profiles, setProfiles] = useState<string[]>([]),
    [page, setPage] = useState(0);
  const saved = sources.find((s) => s.id === id);
  const config = saved ?? draft;
  const provider = config.provider;
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void api
      .discoverySources()
      .then(setSources)
      .catch((e) => setError(errorText(e)));
  }, []);
  const preview = async () => {
    let source = id;
    if (!saved) {
      await api.sourceSave({ ...draft, token });
      source = draft.id;
      setSources(await api.discoverySources());
      setId(source);
      setToken("");
      setDraft(blank());
    }
    const data = await api.sourcePreview(source);
    setBatch(data);
    setSelected(data.preview.rows.filter((r) => r.status !== "duplicate").map((r) => r.host.key));
    setRemove([]);
    setPage(0);
  };
  const access = ["hetzner", "digitalOcean", "proxmox"].includes(provider);
  const title = t("clientImport.discovery.title");
  const patch = (value: Partial<Source>) => setDraft((prev) => ({ ...prev, ...value }));
  return (
    <Sheet label={title} width={650} onClose={close}>
      <SheetTitle>{title}</SheetTitle>
      <SheetForm>
        <FormRow label={t("clientImport.source")} htmlFor="discover-source">
          <Popup
            id="discover-source"
            disabled={busy}
            value={id}
            onChange={(e) => {
              setId(e.target.value);
              setBatch(null);
              setError("");
            }}
          >
            <option value="">{t("clientImport.discovery.add")}</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Popup>
        </FormRow>
        {!saved ? (
          <>
            <FormRow label={t("clientImport.discovery.provider")} htmlFor="discover-provider">
              <Popup
                id="discover-provider"
                value={provider}
                onChange={(e) => {
                  const p = e.target.value as Provider;
                  patch({ provider: p, location: "" });
                  setToken("");
                  if (p === "aws")
                    void api
                      .awsProfiles()
                      .then(setProfiles)
                      .catch(() => {});
                }}
              >
                {providers.map((p) => (
                  <option key={p} value={p}>
                    {t(`clientImport.discovery.${p}`)}
                  </option>
                ))}
              </Popup>
            </FormRow>
            <FormRow label={t("clientImport.name")} htmlFor="discover-name">
              <TextField id="discover-name" value={draft.name} maxLength={128} onChange={(e) => patch({ name: e.target.value })} />
            </FormRow>
            <FormRow label={t("hostEditor.user")} htmlFor="discover-user">
              <TextField id="discover-user" value={draft.username} onChange={(e) => patch({ username: e.target.value })} />
            </FormRow>
            {provider === "aws" && (
              <FormRow label={t("clientImport.discovery.profile")} htmlFor="discover-profile">
                <TextField
                  id="discover-profile"
                  list="aws-profiles"
                  value={draft.profile}
                  onChange={(e) => patch({ profile: e.target.value })}
                />
                <datalist id="aws-profiles">
                  {profiles.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </datalist>
              </FormRow>
            )}
            {provider === "ansible" && (
              <FormRow label={t("clientImport.file")}>
                <Button
                  onClick={() =>
                    void act(async () => {
                      const p = await open({ multiple: false });
                      if (p) patch({ location: p });
                    })
                  }
                >
                  {t("clientImport.choose")}
                </Button>
                <Hint>{draft.location}</Hint>
              </FormRow>
            )}
            {(provider === "aws" || provider === "proxmox") && (
              <FormRow
                label={t(provider === "aws" ? "clientImport.discovery.regions" : "clientImport.discovery.endpoint")}
                htmlFor="discover-location"
              >
                <TextField id="discover-location" value={draft.location} onChange={(e) => patch({ location: e.target.value })} />
              </FormRow>
            )}
            {access && (
              <FormRow label={t("clientImport.discovery.token")} htmlFor="discover-token">
                <TextField
                  id="discover-token"
                  type="password"
                  autoComplete="off"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
              </FormRow>
            )}
            {["aws", "hetzner", "digitalOcean"].includes(provider) && (
              <Checkbox
                label={t("clientImport.discovery.private")}
                checked={draft.privateIp}
                onChange={(privateIp) => patch({ privateIp })}
              />
            )}
          </>
        ) : (
          <Button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await api.sourceForget(id);
                setSources(await api.discoverySources());
                setId("");
                setBatch(null);
                await useStore.getState().refreshVault();
              })
            }
          >
            {t("clientImport.discovery.forget")}
          </Button>
        )}
        <Checkbox
          label={t("clientImport.discovery.periodic")}
          checked={config.periodic}
          disabled={busy}
          onChange={(on) =>
            saved
              ? void act(async () => {
                  await api.sourcePeriodic(id, on);
                  setSources(await api.discoverySources());
                })
              : patch({ periodic: on })
          }
        />
        {batch && (
          <div className="max-h-52 overflow-auto">
            <p>{t("clientImport.discovery.review")}</p>
            {batch.preview.rows.slice(page * 100, page * 100 + 100).map(({ host, status }) => (
              <Checkbox
                key={host.key}
                label={`${host.name} · ${host.username}@${host.address}:${host.port} · ${t(`clientImport.discovery.${status}`)}`}
                checked={selected.includes(host.key)}
                disabled={status === "duplicate"}
                onChange={(on) => setSelected((old) => (on ? [...old, host.key] : old.filter((k) => k !== host.key)))}
              />
            ))}
            {batch.preview.rows.length > 100 && (
              <>
                <Button disabled={!page} onClick={() => setPage(page - 1)}>
                  {t("clientImport.previous")}
                </Button>
                <Button disabled={(page + 1) * 100 >= batch.preview.rows.length} onClick={() => setPage(page + 1)}>
                  {t("clientImport.next")}
                </Button>
              </>
            )}
            {batch.preview.vanished.map(([key, name]) => (
              <Checkbox
                key={key}
                checked={remove.includes(key)}
                label={t("clientImport.discovery.remove", { name })}
                onChange={(on) => setRemove((old) => (on ? [...old, key] : old.filter((k) => k !== key)))}
              />
            ))}
          </div>
        )}
        <Refusal>{error}</Refusal>
      </SheetForm>
      <SheetFooter>
        <Button keys="esc" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          disabled={
            busy ||
            (!saved &&
              (!draft.name.trim() ||
                !draft.username.trim() ||
                (access && !token.trim()) ||
                (["ansible", "aws", "proxmox"].includes(provider) && !draft.location.trim())))
          }
          onClick={() => void act(preview)}
        >
          {t("clientImport.discovery.refresh")}
        </Button>
        {batch && (
          <Button
            kind="primary"
            disabled={busy || (!selected.length && !remove.length)}
            onClick={() =>
              void act(async () => {
                await api.sourceApply(id, batch.nonce, selected, remove);
                await useStore.getState().refreshVault();
                close();
              })
            }
          >
            {t("importConfig.import")}
          </Button>
        )}
      </SheetFooter>
    </Sheet>
  );
}
