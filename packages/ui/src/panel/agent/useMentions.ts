// The composer's @ mentions: the token under the caret, the picker's ranked groups, and the chips attached to the
// next prompt.
import type { AgentMention, Binding, Cell, CellId } from "@jsnb/core";
import type { Ref } from "vue";
import { computed, nextTick, ref, shallowRef, watch } from "vue";

import type { CellDisplayMeta } from "../../agent/cellMeta";
import { cellDisplayMeta } from "../../agent/cellMeta";
import { useCellNames } from "../../cells/names";
import { useNotebookStore } from "../../store/notebook";
import { useWorkspaceStore } from "../../store/workspace";
import type { MentionCandidate, MentionToken } from "../useMentionPicker";
import {
  buildMentionCandidates,
  extractMentionToken,
  rankAndGroupMentions,
} from "../useMentionPicker";

export type SelectedMention = {
  readonly key: string;
  readonly chipLabel: string;
  readonly detail: string;
  readonly mention: AgentMention;
};

export function useMentions(
  draft: Ref<string>,
  input: Readonly<Ref<HTMLTextAreaElement | null>>,
  cellMetaById: () => ReadonlyMap<CellId, CellDisplayMeta>,
) {
  const store = useNotebookStore();
  const workspace = useWorkspaceStore();
  const names = useCellNames();

  const selected = ref<readonly SelectedMention[]>([]);
  const token = ref<MentionToken | null>(null);
  const dismissedAt = ref<number | null>(null);
  const activeIndex = ref(0);
  const liveBindings = shallowRef<readonly Binding[]>([]);
  const loadingVariables = ref(false);

  const open = computed(() => token.value !== null && dismissedAt.value !== token.value.start);

  const candidates = computed(() =>
    buildMentionCandidates({
      cells: store.cellsInOrder,
      names: names.value,
      diagnostics: store.mirror.diagnostics,
      executions: store.mirror.executions,
      graph: store.mirror.graph,
      liveBindings: liveBindings.value,
      notebooks: workspace.info?.notebooks ?? [],
      currentPath: store.mirror.notebook?.path,
    }),
  );
  const picker = computed(() =>
    token.value === null
      ? { items: [], groups: [] }
      : rankAndGroupMentions(candidates.value, token.value.query),
  );
  const items = computed<readonly MentionCandidate[]>(() => picker.value.items);

  const errorCells = computed(
    () => [...cellMetaById().values()].filter((meta) => meta.hasError).length,
  );

  const chips = computed(() =>
    selected.value.map((chip) => {
      const base = {
        key: chip.key,
        kind: chip.mention.kind,
        label: `@${chip.chipLabel}`,
        detail: chip.detail === "" ? undefined : chip.detail,
        cellType: undefined,
        hasError: false,
        title: chip.detail,
        cellId: undefined,
      };
      if (chip.mention.kind === "cell") {
        const meta = cellMetaById().get(chip.mention.cell);
        if (meta === undefined) return { ...base, detail: chip.detail, cellId: chip.mention.cell };
        return {
          ...base,
          label: meta.tag,
          detail: meta.title === "" ? chip.detail : meta.title,
          cellType: meta.type,
          hasError: meta.hasError,
          title: meta.title === "" ? chip.detail : `${meta.label}: ${meta.title}`,
          cellId: chip.mention.cell,
        };
      }
      if (chip.mention.kind === "errors") {
        const count = errorCells.value;
        return {
          ...base,
          label: "@errors",
          detail: count > 0 ? String(count) : undefined,
          hasError: count > 0,
        };
      }
      return base;
    }),
  );

  let scopeRequest = 0;
  /** Reads the live variables of both kernels, for the picker's Variables group. */
  async function refreshVariables(): Promise<void> {
    if (store.mirror.notebook === null) return;
    if (store.connection !== "live" && store.connection !== "viewOnly") return;
    const paused = store.mirror.notebook.kernel.state === "paused";
    const hasClient = store.cellsInOrder.some((c) => c.type === "client");
    scopeRequest += 1;
    const mine = scopeRequest;
    loadingVariables.value = true;
    try {
      const results = await Promise.all([
        ...(paused ? [] : [store.scope("server")]),
        ...(hasClient ? [store.scope("client")] : []),
      ]);
      if (mine !== scopeRequest) return;
      const byName = new Map<string, Binding>();
      for (const res of results) {
        if (!("bindings" in res)) continue;
        for (const b of res.bindings) if (!byName.has(b.name)) byName.set(b.name, b);
      }
      liveBindings.value = [...byName.values()];
    } finally {
      if (mine === scopeRequest) loadingVariables.value = false;
    }
  }

  watch(open, (isOpen) => {
    if (isOpen) void refreshVariables();
  });
  watch(items, (list) => {
    if (activeIndex.value >= list.length) activeIndex.value = 0;
  });

  function attach(item: SelectedMention): void {
    if (selected.value.some((m) => m.key === item.key)) return;
    selected.value = [...selected.value, item];
  }

  function closeToken(): void {
    token.value = null;
    dismissedAt.value = null;
  }

  /** Reads the token under the caret again, after typing or moving it. */
  function sync(): void {
    const el = input.value;
    const next = el === null ? null : extractMentionToken(draft.value, el.selectionStart);
    if (next === null) {
      token.value = null;
      if (el !== null) dismissedAt.value = null;
      return;
    }
    if (dismissedAt.value !== next.start) dismissedAt.value = null;
    token.value = next;
    activeIndex.value = 0;
  }

  function putCaret(at: number, then?: () => void): void {
    void nextTick(() => {
      const el = input.value;
      if (el !== null) {
        el.focus();
        el.setSelectionRange(at, at);
      }
      then?.();
    });
  }

  return {
    selected,
    chips,
    errorCells,
    open,
    items,
    groups: computed(() => picker.value.groups),
    activeIndex,
    loadingVariables,
    sync,
    /** Types an @ at the caret, which opens the picker. */
    insertTrigger: (): void => {
      const el = input.value;
      const current = draft.value;
      const before = current.slice(0, el?.selectionStart ?? current.length);
      const after = current.slice(el?.selectionEnd ?? current.length);
      const inserted = before !== "" && !/\s$/u.test(before) ? " @" : "@";
      draft.value = `${before}${inserted}${after}`;
      dismissedAt.value = null;
      putCaret(before.length + inserted.length, sync);
    },
    /** Puts a candidate in the prompt in place of the token, and attaches its chip. */
    pick: (item: MentionCandidate): void => {
      const current = token.value;
      if (current !== null) {
        const before = draft.value.slice(0, current.start);
        const after = draft.value.slice(current.end);
        draft.value = `${before}${item.label}${/^\s/u.test(after) ? "" : " "}${after}`;
        putCaret(before.length + item.label.length + 1);
      }
      attach({
        key: item.key,
        chipLabel: item.chipLabel,
        detail: item.detail,
        mention: item.mention,
      });
      closeToken();
    },
    /** Attaches a cell and answers the name its chip has, without the @. */
    attachCell: (cell: Cell, index: number): string => {
      const meta =
        cellMetaById().get(cell.id) ?? cellDisplayMeta(cell, index + 1, names.value.get(cell.id));
      const chipLabel = meta.tag.slice(1);
      attach({
        key: `cell:${cell.id}`,
        chipLabel,
        detail: meta.title === "" ? cell.type : meta.title,
        mention: { kind: "cell", cell: cell.id },
      });
      return chipLabel;
    },
    remove: (key: string): void => {
      selected.value = selected.value.filter((m) => m.key !== key);
    },
    /** Closes the picker until the caret is on another token. */
    dismiss: (): void => {
      if (token.value !== null) dismissedAt.value = token.value.start;
    },
    clear: (): void => {
      selected.value = [];
      closeToken();
    },
  };
}
