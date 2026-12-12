// Update-check store: calls `app.updateCheck`, runs one silent background check when `updates.mode === "auto"`,
// and remembers a dismissed version per browser so the StatusBar notice stays quiet until a newer release ships.
import type { UpdateCheck } from "@jsnb/core";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";

import { useSettingsStore } from "./settings.js";
import { useSessionStore } from "./socket.js";

export const dismissStorageKey = "nimbo.update.dismissed";

/** Reads the dismissed release version from storage, or null when absent or blocked. */
export function readDismissedVersion(storage: Pick<Storage, "getItem"> | undefined): string | null {
  try {
    const raw = storage?.getItem(dismissStorageKey);
    return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
  } catch {
    return null;
  }
}

/** Saves a dismissed release version to storage, ignoring private-browsing quota errors. */
export function writeDismissedVersion(
  storage: Pick<Storage, "setItem"> | undefined,
  version: string,
): void {
  try {
    storage?.setItem(dismissStorageKey, version);
  } catch {
    // Private browsing or blocked storage: dismissal stays in memory for this page.
  }
}

const browserStorage = (): Storage | undefined =>
  typeof localStorage === "undefined" ? undefined : localStorage;

export const useUpdatesStore = defineStore("updates", () => {
  const session = useSessionStore();
  const settings = useSettingsStore();

  const result = ref<UpdateCheck | null>(null);
  const checking = ref(false);
  const dismissedVersion = ref<string | null>(readDismissedVersion(browserStorage()));

  let inflight: Promise<UpdateCheck | null> | null = null;
  let watching = false;
  let backgroundStarted = false;

  const availableVersion = computed<string | null>(() => {
    const current = result.value;
    if (current?.status !== "available" || current.latest === null) return null;
    return dismissedVersion.value === current.latest ? null : current.latest;
  });

  async function check(force = false): Promise<UpdateCheck | null> {
    const active = session.current;
    if (active === null) return null;
    if (inflight !== null) return inflight;

    checking.value = true;
    const task = (async (): Promise<UpdateCheck | null> => {
      try {
        const next = await active.client.app.updateCheck({ force });
        result.value = next;
        return next;
      } catch (error) {
        if (!force) return null;
        const message = error instanceof Error ? error.message : String(error);
        const fallback: UpdateCheck = {
          current: result.value?.current ?? "",
          latest: null,
          status: "error",
          releaseUrl: null,
          installMethod: result.value?.installMethod ?? "source",
          upgradeCommand: result.value?.upgradeCommand ?? "nimbo upgrade",
          checkedAt: new Date().toISOString(),
          error: `Could not check for updates (${message})`,
        };
        result.value = fallback;
        return fallback;
      } finally {
        checking.value = false;
        inflight = null;
      }
    })();

    inflight = task;
    return task;
  }

  /** Runs one silent update check per page load once connected and `updates.mode === "auto"`. */
  function startBackgroundCheck(): void {
    if (watching) return;
    watching = true;
    watch(
      () => [session.current !== null, settings.valueOf("updates.mode")] as const,
      ([connected, mode]) => {
        if (backgroundStarted || !connected || mode !== "auto") return;
        backgroundStarted = true;
        void check(false);
      },
      { immediate: true },
    );
  }

  function dismiss(version?: string): void {
    const target = version ?? result.value?.latest ?? null;
    if (target === null || target === "") return;
    dismissedVersion.value = target;
    writeDismissedVersion(browserStorage(), target);
  }

  return {
    result,
    checking,
    dismissedVersion,
    availableVersion,
    check,
    startBackgroundCheck,
    dismiss,
  };
});
