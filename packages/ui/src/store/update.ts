// The app's update as the page shows it, as VS Code's: the daemon's update.status, followed through the update.state
// events (the same in every tab, and back after a reload or a lost socket); one toast when a new version is found or
// is ready, never again for that version once dismissed (Later), and one when a release is refused; the actions of the gear's item and of About; and the
// page's own build checked against the daemon's version once the socket is back, so a page left on an older UI after
// Restart to Update loads the new one.
import type { About, EventEnvelope, UpdateStatus } from "@jsnb/core";
import { defineStore } from "pinia";
import { shallowRef, watch } from "vue";

import { attempter, usePageReport } from "./attempt.js";
import { errorName } from "./report.js";
import { useSessionStore } from "./socket.js";
import { useUiStore } from "./ui.js";

/** The version this page was built as; none outside a Vite build (the tests). */
const pageVersion = typeof __JSNB_VERSION__ === "string" ? __JSNB_VERSION__ : undefined;

/** The daemon version this tab last reloaded for. */
const reloadedKey = "nimbo.update.reloadedFor";

/** The versions whose notice was dismissed, by notice: a later version notices again. */
const dismissedKey = "nimbo.update.dismissed";

type Notice = "available" | "ready" | "updated" | "restartFailed" | "refused";

const dismissed = (storage: Storage | undefined): Record<string, string> => {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(dismissedKey) ?? "{}");
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
};

/** The page's storage of `kind`, when the browser gives one. */
const storageOf = (kind: "localStorage" | "sessionStorage"): Storage | undefined =>
  kind in globalThis ? globalThis[kind] : undefined;

/** What the gear's item and About's button say and do in each state; null when there is nothing to do. */
export function updateAction(
  status: UpdateStatus | null,
): { readonly label: string; readonly command: string | null } | null {
  if (status === null) return null;
  const update = status.update;
  switch (update.state) {
    case "notApplicable":
    case "disabled":
      return null;
    case "checking":
      return { label: "Checking for Updates…", command: null };
    case "available":
      return { label: "Download Update", command: "update.install" };
    case "downloading": {
      const percent =
        update.total > 0 ? Math.floor((update.received / update.total) * 100) : undefined;
      return {
        label: percent === undefined ? "Downloading…" : `Downloading… ${String(percent)}%`,
        command: null,
      };
    }
    case "installing":
      return { label: "Installing…", command: null };
    case "ready":
      return { label: "Restart to Update", command: "update.restart" };
    case "restarting":
      return { label: "Restarting…", command: null };
    case "failed":
      if (update.refused === true) return { label: "Update Refused", command: "update.check" };
      return update.retry === "install"
        ? { label: "Download Update", command: "update.install" }
        : update.retry === "restart"
          ? { label: "Restart to Update", command: "update.restart" }
          : { label: "Check for Updates…", command: "update.check" };
    case "idle":
      return { label: "Check for Updates…", command: "update.check" };
  }
}

export const useUpdateStore = defineStore("update", () => {
  const session = useSessionStore();
  const ui = useUiStore();
  const attempt = attempter(usePageReport());
  const status = shallowRef<UpdateStatus | null>(null);
  const about = shallowRef<About | null>(null);
  const storage = storageOf("localStorage");
  const client = () => session.session().client;

  /** The notice for `version`, once: not again after it was dismissed. */
  function notice(kind: Notice, version: string, show: () => void): void {
    if (dismissed(storage)[kind] === version) return;
    show();
    // shown is enough: the same notice is not repeated on the next reload or in the next tab
    storage?.setItem(dismissedKey, JSON.stringify({ ...dismissed(storage), [kind]: version }));
  }

  /** The toast of a version found, taken down once the state moves on (a download started anywhere). */
  let availableToast: number | undefined;

  function announce(previous: UpdateStatus | null, next: UpdateStatus): void {
    const update = next.update;
    const was = previous?.update.state;
    if (update.state !== "available" && availableToast !== undefined) {
      ui.dismiss(availableToast);
      availableToast = undefined;
    }
    // under auto the download starts by itself: only its end is news, as VS Code's Restart to Update
    if (update.state === "available" && was !== "available" && next.mode !== "auto")
      notice("available", update.version, () => {
        availableToast = ui.toast({
          kind: "info",
          title: `nimbo ${update.version} is available`,
          action: { label: "Download", command: "ui.update.install" },
          secondary: { label: "Later" },
          sticky: true,
        });
      });
    if (update.state === "ready" && was !== "ready")
      notice("ready", update.version, () => {
        ui.toast({
          kind: "info",
          title: `nimbo ${update.version} is ready`,
          ...(next.behind.length === 0
            ? {}
            : {
                text:
                  next.behind.length === 1
                    ? "1 other workspace keeps its version until it restarts"
                    : `${String(next.behind.length)} other workspaces keep their version until they restart`,
              }),
          action: { label: "Restart to Update", command: "ui.update.restart" },
          secondary: { label: "Later" },
          sticky: true,
        });
      });
    // a refused release may mean the release host is compromised: said once, wherever the refusal was found
    if (update.state === "failed" && update.refused === true && was !== "failed")
      notice("refused", update.reason, () => {
        ui.toast({
          kind: "error",
          title: "An update was refused",
          text: update.reason,
          sticky: true,
        });
      });
    // any other failure the person did not ask for stays in the gear's item; a restart's is said once
    if (update.state === "failed" && update.retry === "restart" && was !== "failed")
      notice("restartFailed", update.version ?? "", () => {
        ui.toast({ kind: "error", title: "Could not restart to update", text: update.reason });
      });
    if (previous === null && next.updatedFrom !== undefined)
      notice("updated", next.current, () => {
        ui.toast({ kind: "success", title: `Updated to nimbo ${next.current}`, sticky: true });
      });
  }

  const take = (next: UpdateStatus): void => {
    const previous = status.value;
    status.value = next;
    announce(previous, next);
  };

  /** The page reloads onto the daemon's UI when the daemon runs another version than the one it was built as; once per
   * version and tab, so a daemon whose UI says another version than itself never makes the page reload in a loop. */
  const reloadWhenStale = (next: UpdateStatus): boolean => {
    if (pageVersion === undefined || next.current === pageVersion) return false;
    if (next.update.state === "restarting") return false;
    const tab = storageOf("sessionStorage");
    if (tab?.getItem(reloadedKey) === next.current) return false;
    tab?.setItem(reloadedKey, next.current);
    location.reload();
    return true;
  };

  const refresh = async (): Promise<void> => {
    const next = await client()
      .update.status({})
      .catch(() => undefined);
    if (next === undefined || reloadWhenStale(next)) return;
    take(next);
  };

  /** A refusal is said by its own notice once the state says it: not a second time as the call's failure. */
  const reportUnlessRefused = async <T>(call: Promise<T>): Promise<T | undefined> => {
    try {
      return await call;
    } catch (error) {
      const now = await client()
        .update.status({})
        .catch(() => undefined);
      if (now !== undefined) take(now);
      const update = status.value?.update;
      if (update?.state === "failed" && update.refused === true) return undefined;
      throw error;
    }
  };

  const onEvent = (event: EventEnvelope): void => {
    if (event.type === "update.state") take(event.data);
  };

  return {
    status,
    about,
    /** Follows the daemon's update state; read again after a gap, the version checked once the socket is back. */
    start: async () => {
      session.session().onWorkspaceEvent(onEvent);
      session.session().onWorkspaceGap(() => void refresh());
      watch(
        () => session.status,
        (now, before) => {
          if (now === "live" && before === "reconnecting") void refresh();
        },
      );
      await refresh();
    },
    check: async () => {
      const next = await attempt(() => reportUnlessRefused(client().update.check({})));
      if (next === undefined) return;
      take(next);
      if (next.update.state === "idle")
        ui.toast({ kind: "info", title: `nimbo ${next.current} is the latest` });
    },
    install: () => attempt(() => reportUnlessRefused(client().update.install({}))),
    /** Restart to Update; running cells ask first, as VS Code asks before reloading with running tasks. */
    restart: async (force = false) => {
      try {
        await client().update.restart({ force });
      } catch (error) {
        if (errorName(error) === "RunsInProgress") {
          ui.overlay = { kind: "confirmUpdate" };
          return;
        }
        usePageReport()(error);
      }
    },
    loadAbout: async () => {
      about.value = (await attempt(() => client().app.about({}))) ?? about.value;
    },
  };
});
