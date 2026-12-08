import { ArrowDown, ArrowUp } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button, Checkbox } from "../../components/ui";
import { useStore } from "../../lib/store";
import { useKeyLabel } from "./KeyRow";
import { type KeyId, DEFAULT_KEYS, configuredKeys } from "./keys";

export function PhoneKeySettings() {
  const { t } = useTranslation();
  const label = useKeyLabel();
  const preference = useStore((state) => state.settings.terminal.mobileKeys);
  const keys = configuredKeys(preference);
  const hidden = DEFAULT_KEYS.filter((key) => !keys.includes(key));
  const isDefault = hidden.length === 0 && keys.every((key, index) => key === DEFAULT_KEYS[index]);

  const save = (mobileKeys: readonly KeyId[]) => {
    void useStore.getState().saveSettings((settings) => ({
      ...settings, terminal: { ...settings.terminal, mobileKeys: [...mobileKeys] },
    }));
  };

  const move = (index: number, offset: number) => {
    const next = [...keys];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    save(next);
  };

  return (
    <details className="my-3 border-y border-edge">
      <summary className="min-h-11 cursor-pointer py-3 text-[14px] font-semibold">{t("phone.keys.settings")}</summary>
      <p className="pb-2 text-[13px] leading-5 text-ink2">{t("phone.keys.settingsNote")}</p>
      <ul className="divide-y divide-edge">
        {[...keys, ...hidden].map((key, index) => {
          const shown = index < keys.length;
          const name = label(key);
          return (
            <li key={key} className="flex items-center">
              <Checkbox
                label={name}
                checked={shown}
                className="min-h-11 flex-1"
                onChange={(on) => save(on ? [...keys, key] : keys.filter((item) => item !== key))}
              />
              {shown && <>
                <Button className="!size-11 !p-0" aria-label={t("phone.keys.moveUp", { key: name })} disabled={index === 0} onClick={() => move(index, -1)}>
                  <ArrowUp size={16} aria-hidden />
                </Button>
                <Button className="!size-11 !p-0" aria-label={t("phone.keys.moveDown", { key: name })} disabled={index === keys.length - 1} onClick={() => move(index, 1)}>
                  <ArrowDown size={16} aria-hidden />
                </Button>
              </>}
            </li>
          );
        })}
      </ul>
      <Button className="my-2 !min-h-11" disabled={isDefault} onClick={() => save(DEFAULT_KEYS)}>{t("phone.keys.reset")}</Button>
    </details>
  );
}
