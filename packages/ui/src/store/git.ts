// Read-only Git state for the active notebook: tracks branch, working-tree dirty state, and local branches via
// `git.info`, refreshing cleanly when a notebook loads, saves, or changes on disk without polling loops.
import type { GitInfo } from "@jsnb/core";
import { defineStore } from "pinia";
import { ref, watch } from "vue";

import { useNotebookStore } from "./notebook.js";
import { useSessionStore } from "./socket.js";

export const useGitStore = defineStore("git", () => {
  const session = useSessionStore();
  const notebook = useNotebookStore();

  const info = ref<GitInfo | null>(null);
  const loading = ref(false);

  let seq = 0;
  let watching = false;

  async function refresh(targetPath?: string): Promise<GitInfo | null> {
    const active = session.current;
    if (active === null) {
      info.value = null;
      return null;
    }
    const mine = (seq += 1);
    const path =
      targetPath ??
      notebook.mirror.notebook?.path ??
      (session.notebook !== "" ? session.notebook : undefined);
    loading.value = true;
    try {
      const next = await active.client.git.info(path === undefined ? {} : { notebook: path });
      if (mine !== seq) return info.value;
      info.value = next;
      return next;
    } catch {
      if (mine !== seq) return info.value;
      return null;
    } finally {
      if (mine === seq) loading.value = false;
    }
  }

  /** Keeps Git status current as the active notebook loads, saves, or changes on disk. */
  function startAutoRefresh(): void {
    if (watching) return;
    watching = true;
    watch(
      () =>
        [
          session.current !== null,
          notebook.mirror.notebook?.path ?? session.notebook,
          notebook.mirror.saveState,
          notebook.mirror.external,
        ] as const,
      ([connected, path, saveState], previous) => {
        if (!connected) {
          info.value = null;
          return;
        }
        const prevConnected = previous?.[0] ?? false;
        const prevPath = previous?.[1] ?? "";
        const prevSave = previous?.[2];
        const prevExternal = previous?.[3];
        const justConnected = !prevConnected;
        const pathChanged = path !== prevPath;
        const justSaved = saveState === "saved" && prevSave !== undefined && prevSave !== "saved";
        const externalChanged = previous !== undefined && notebook.mirror.external !== prevExternal;
        if (justConnected || pathChanged || justSaved || externalChanged) {
          void refresh(path === "" ? undefined : path);
        }
      },
      { immediate: true },
    );
  }

  return {
    info,
    loading,
    refresh,
    startAutoRefresh,
  };
});
