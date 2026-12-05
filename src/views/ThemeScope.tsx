import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Popup } from "../components/ui";
import { api, type EnvironmentProfile } from "../lib/api";
import { useStore } from "../lib/store";

export function ThemeScope({ value, onChange }: { value: string; onChange(value: string): void }) {
  const { t } = useTranslation();
  const hosts = useStore((s) => s.vault.hosts);
  const [profiles, setProfiles] = useState<EnvironmentProfile[]>([]);
  useEffect(() => {
    let live = true;
    api
      .environments()
      .then((list) => {
        if (live) setProfiles(list?.profiles ?? []);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return (
    <Popup aria-label={t("settings.terminal.gallery.scope")} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("settings.terminal.gallery.global")}</option>
      {hosts.map((h) => (
        <option key={h.id} value={`host:${h.id}`}>
          {t("settings.terminal.gallery.host", { name: h.label })}
        </option>
      ))}
      {profiles
        .filter((p) => !p.hidden && !p.missing)
        .map((p) => (
          <option key={p.id} value={`profile:${p.id}`}>
            {t("settings.terminal.gallery.profile", { name: p.name })}
          </option>
        ))}
    </Popup>
  );
}
