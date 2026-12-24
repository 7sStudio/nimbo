// Local history as the page shows it: the versions of the open notebook (of one cell, or holding a text, when asked),
// read again whenever the daemon has a new one and only while something shows them; the cells deleted from it; and the
// restores, each of which can itself be undone.
import type { CellId, DeletedCell, HistoryVersion } from "@jsnb/core";
import { historyClear } from "@jsnb/core";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";

import { attempter, usePageReport } from "./attempt.js";
import { useNotebookStore } from "./notebook.js";
import { useSessionStore } from "./socket.js";
import { useUiStore } from "./ui.js";

const page = 50;

export const useHistoryStore = defineStore("history", () => {
  const session = useSessionStore();
  const notebook = useNotebookStore();
  const ui = useUiStore();
  const attempt = attempter(usePageReport());

  const versions = ref<readonly HistoryVersion[]>([]);
  const deletedCells = ref<readonly DeletedCell[]>([]);
  const more = ref(false);
  const loaded = ref(false);
  /** Why there is nothing to show: the daemon's own words. */
  const failure = ref<string | null>(null);
  /** The text looked for in the versions' changed cells. */
  const query = ref("");
  /** The one cell whose versions show, or null for the notebook's. */
  const cell = ref<CellId | null>(null);

  let asked = 0;
  async function read(limit: number): Promise<void> {
    const current = session.current;
    if (current === null) return;
    const mine = (asked += 1);
    const text = query.value.trim();
    try {
      const { client, notebook: ref } = current;
      const [found, deleted] = await Promise.all([
        client.history.list({
          notebook: ref,
          limit: Math.min(limit, 200),
          ...(text === "" ? {} : { query: text }),
          ...(cell.value === null ? {} : { cell: cell.value }),
        }),
        client.history.deletedCells({ notebook: ref }),
      ]);
      if (mine !== asked) return;
      versions.value = found.versions;
      more.value = found.more;
      deletedCells.value = deleted.cells;
      failure.value = null;
    } catch (error) {
      if (mine !== asked) return;
      versions.value = [];
      deletedCells.value = [];
      more.value = false;
      failure.value = error instanceof Error ? error.message : String(error);
    }
    loaded.value = true;
  }

  const refresh = (): Promise<void> => read(Math.max(page, versions.value.length));

  /** The versions before the last one shown, added to them. */
  async function older(): Promise<void> {
    const last = versions.value.at(-1);
    const current = session.current;
    if (last === undefined || current === null || !more.value) return;
    const mine = asked;
    const text = query.value.trim();
    const found = await attempt(() =>
      current.client.history.list({
        notebook: current.notebook,
        limit: page,
        before: last.id,
        ...(text === "" ? {} : { query: text }),
        ...(cell.value === null ? {} : { cell: cell.value }),
      }),
    );
    if (found === undefined || mine !== asked) return;
    versions.value = [...versions.value, ...found.versions];
    more.value = found.more;
  }

  /** Reads the versions now and whenever they, the cell or the text looked for change, until the answer is called. */
  function follow(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stops = [
      watch(
        [() => notebook.mirror.history, () => notebook.mirror.hydrations, cell],
        () => void refresh(),
        { immediate: true },
      ),
      watch(query, () => {
        clearTimeout(timer);
        timer = setTimeout(() => void read(page), 200);
      }),
    ];
    return () => {
      clearTimeout(timer);
      for (const stop of stops) stop();
    };
  }

  /** Brings back `version`, or its `cells` alone, and offers to undo that; `undoing` is that undo. */
  async function restore(
    version: number,
    cells?: readonly CellId[],
    undoing = false,
  ): Promise<void> {
    const { client, notebook: ref } = session.session();
    const before = (await attempt(() => client.history.list({ notebook: ref, limit: 1 })))
      ?.versions[0]?.id;
    const done = await attempt(() =>
      client.history.restore({
        notebook: ref,
        version,
        ...(cells === undefined ? {} : { cells: [...cells] }),
      }),
    );
    if (done === undefined) return;
    if (undoing) {
      ui.toast({ kind: "info", title: "Restore undone" });
      return;
    }
    const count = done.kept.length;
    const text =
      count === 0
        ? {}
        : {
            text: `${count === 1 ? "1 cell" : `${String(count)} cells`} kept: history hides a secret`,
          };
    if (done.version === null) {
      ui.toast({ kind: "info", title: "Nothing to restore", ...text });
      return;
    }
    ui.toast({
      kind: "success",
      title: cells === undefined ? "Notebook restored" : "Cell restored",
      ...text,
      ...(before === undefined
        ? {}
        : {
            action: {
              label: "Undo",
              command: "ui.history.restore",
              args: { version: before, undoing: true },
            },
          }),
    });
  }

  return {
    versions,
    deletedCells,
    more,
    loaded,
    failure,
    query,
    cell,
    follow,
    older,
    restore,
    clear: () => {
      const { client, notebook: ref } = session.session();
      return attempt(() => client.call(historyClear, { notebook: ref }));
    },
    /** The version the diff editor shows. */
    shown: computed(() =>
      ui.page === "diff" && ui.diff?.kind === "history" ? (ui.diff.version ?? null) : null,
    ),
  };
});
