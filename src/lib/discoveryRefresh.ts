import { useEffect } from "react";
import { api } from "./api";
import { t } from "./i18n";
import { useStore } from "./store";

/** Poll only opted-in sources while the vault is unlocked. A periodic check
 * never applies the preview: endpoint changes and removals need review. The
 * core notes on each source how its check ended, for Host Sources to show. */
export function useDiscoveryRefresh(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let disposed = false,
      busy = false;
    const tick = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        for (const source of await api.discoverySources()) {
          if (disposed) return;
          if (!source.periodic) continue;
          try {
            const batch = await api.sourcePreview(source.id);
            if (
              !disposed &&
              (batch.preview.vanished.length || batch.preview.rows.some((r) => r.status === "new" || r.status === "changed"))
            ) {
              useStore
                .getState()
                .notify(t("clientImport.discovery.changedNotice", { name: source.name }), "info", {
                  label: t("clientImport.discovery.reviewAction"),
                  run: () => useStore.getState().openHostSources({ source: source.id, review: true }),
                });
            }
          } catch {
            /* Keep the vault unchanged and retry next interval. */
          }
        }
      } catch {
        /* The vault may have locked during this tick. */
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(() => void tick(), 15 * 60_000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [enabled]);
}
