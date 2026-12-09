// What can be done to a container from its list, where its engine offers
// it: started, shut down, restarted, stopped by force (Proxmox LXC; Docker
// and Podman offer Start), and for a virtual machine (Proxmox VM) suspended
// and let go on too. The context menu, the inspector and the phone's long
// press all take these from here. A shutdown waits for the container
// (Proxmox gives it a minute, a machine two); stopping by force asks first.
// Elti never does any of them by itself.
//
// And the asking again: an engine that tells of no changes (Proxmox has no
// events as Docker does) is listed anew now and then while Environments is
// on the screen, over a connection that is open to its host anyway.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Confirm } from "../components/ui";
import { type ContainerAction, type ContainerEngine, type EnvironmentList, type EnvironmentProfile, type Id, api } from "../lib/api";
import type { MenuAction } from "../lib/contextMenu";
import { hostsAskedAgain, isVm } from "../lib/environments";
import { t } from "../lib/i18n";
import { notifyError, useStore } from "../lib/store";

/** The order they are offered in; the one that destroys work last. */
export const LIFECYCLE: ContainerAction[] = ["start", "shutdown", "restart", "suspend", "resume", "forceStop"];

/** Whether `action` can be done to a container in `state`: nothing to start in one that runs, nothing to stop in one that does not, nothing to let go on in one that is not held. */
export function actionFits(action: ContainerAction, state: string | undefined): boolean {
  const running = state === "running";
  const paused = state === "paused";
  switch (action) {
    case "start":
      return !running && !paused;
    case "resume":
      return paused;
    case "forceStop":
      return running || paused;
    default:
      return running;
  }
}

/** How often an engine without events is asked again while its list is on the screen. */
export const ASK_AGAIN_MS = 15_000;

/** The actions of `profile`'s container that `engine` offers, as the menu and the inspector show them; `busy`: the one under way. */
export function lifecycleActions(
  profile: EnvironmentProfile,
  engine: ContainerEngine | null,
  busy: ContainerAction | null,
  does: (profile: EnvironmentProfile, action: ContainerAction) => void,
): MenuAction[] {
  const current = profile.container?.current ?? null;
  const offered = engine?.problem ? [] : (engine?.actions ?? []);
  // A template is started by nobody: Proxmox makes machines of it.
  const template = !!current?.vm?.template;
  return LIFECYCLE.filter((action) => offered.includes(action)).map((action) => ({
    id: action,
    label: busy === action ? t(`containers.actions.busy.${action}`) : t(`containers.actions.${action}`),
    // What fits its state, and one thing at a time.
    disabled: !current || busy !== null || !actionFits(action, current.state) || (action === "start" && template),
    danger: action === "forceStop",
    run: () => does(profile, action),
  }));
}

/**
 * Runs the actions, one a container at a time: which is under way (`busy`),
 * `ask` to do one (stopping by force asks first), and the question's sheet.
 * How it went is said in the status bar; the list is the engine's own by then.
 */
export function useContainerLifecycle() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<Record<Id, ContainerAction>>({});
  const [forcing, setForcing] = useState<EnvironmentProfile | null>(null);

  const run = async (profile: EnvironmentProfile, action: ContainerAction) => {
    setBusy((now) => ({ ...now, [profile.id]: action }));
    try {
      await api.containerAction(profile.id, action);
      useStore.getState().notify(t(`containers.actions.done.${action}`, { name: profile.name }));
    } catch (error) {
      notifyError(error, { tryAgain: () => void run(profile, action) });
    } finally {
      setBusy((now) => {
        const { [profile.id]: _done, ...rest } = now;
        return rest;
      });
      // Whatever came of it, the list says how the container is now.
      await useStore.getState().refreshEnvironments();
    }
  };

  const ask = (profile: EnvironmentProfile, action: ContainerAction) => {
    if (busy[profile.id]) return;
    if (action === "forceStop") setForcing(profile);
    else void run(profile, action);
  };

  const element = forcing && (
    <Confirm
      title={t("containers.actions.forceTitle", { name: forcing.name })}
      confirm={t("containers.actions.forceConfirm")}
      // Not waited for: the sheet goes, and the row says it is being stopped.
      onConfirm={() => void run(forcing, "forceStop")}
      onClose={() => setForcing(null)}
    >
      {isVm(forcing) ? t("vms.actions.forceText") : t("containers.actions.forceText")}
    </Confirm>
  );

  return { busy, ask, element };
}

/**
 * Asks the hosts whose engines tell of no changes again, every
 * {@link ASK_AGAIN_MS}, for as long as the screen that calls it is shown and
 * the window is: the core asks over a connection already open to the host,
 * and does nothing where there is none.
 */
export function useAskedAgain(list: EnvironmentList | null) {
  const hosts = hostsAskedAgain(list).join(" ");
  useEffect(() => {
    if (!hosts) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      for (const host of hosts.split(" ")) void api.containerLookAgain(host).catch(() => undefined);
    }, ASK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [hosts]);
}
