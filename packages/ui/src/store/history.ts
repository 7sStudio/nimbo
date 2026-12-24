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

const cellsOf = (count: number): string => (count === 1 ? "1 cell" : `${String(count)} cells`);

/** What did not come back as it was, as a toast's text. */
export function partWords(done: {
  readonly kept?: readonly CellId[];
  readonly masked: readonly CellId[];
}): { readonly text?: string } {
  const kept = done.kept?.length ?? 0;
  const masked = done.masked.length;
  const words = [
    ...(masked > 0 ? [`${cellsOf(masked)} with *** for a secret or data not kept`] : []),
    ...(kept > 0 ? [`${cellsOf(kept)} left as is: history lacks the whole code`] : []),
  ];
  return words.length === 0 ? {} : { text: words.join(". ") };
}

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
  /** What the versions shown are of: only a list of the same is added to. */
  let listed = "";
  async function read(): Promise<void> {
    const current = session.current;
    if (current === null) return;
    const mine = (asked += 1);
    const text = query.value.trim();
    const { client, notebook: ref } = current;
    const of = JSON.stringify([ref, cell.value, text]);
    try {
      const [found, deleted] = await Promise.all([
        client.history.list({
          notebook: ref,
          limit: page,
          ...(text === "" ? {} : { query: text }),
          ...(cell.value === null ? {} : { cell: cell.value }),
        }),
        client.history.deletedCells({ notebook: ref }),
      ]);
      if (mine !== asked) return;
      // the pages read before stay under the newest one
      const last = found.versions.at(-1);
      const earlier =
        of === listed && found.more && last !== undefined
          ? versions.value.filter((version) => version.id < last.id)
          : [];
      listed = of;
      versions.value = [...found.versions, ...earlier];
      if (earlier.length === 0) more.value = found.more;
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

  /** The versions before the last one shown, added to them. */
  let reading = false;
  async function older(): Promise<void> {
    if (reading) return;
    reading = true;
    try {
      await readOlder();
    } finally {
      reading = false;
    }
  }
  async function readOlder(): Promise<void> {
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
        () => void read(),
        { immediate: true },
      ),
      watch(query, () => {
        clearTimeout(timer);
        timer = setTimeout(() => void read(), 200);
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
    const done = await attempt(() =>
      client.history.restore({
        notebook: ref,
        version,
        ...(cells === undefined ? {} : { cells: [...cells] }),
      }),
    );
    if (done === undefined) return;
    const touched = [...done.changed, ...done.masked];
    if (undoing) {
      ui.toast({ kind: "info", title: "Restore undone" });
      return;
    }
    const text = partWords(done);
    if (touched.length === 0) {
      ui.toast({ kind: "info", title: "Nothing to restore", ...text });
      return;
    }
    ui.toast({
      kind: "success",
      title: cells === undefined ? "Notebook restored" : "Cell restored",
      ...text,
      action: {
        label: "Undo",
        command: "ui.history.restore",
        // only the cells a cell's restore changed: the user or an agent may have gone on with others since
        args: {
          version: done.before,
          undoing: true,
          ...(cells === undefined ? {} : { cells: touched }),
        },
      },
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
