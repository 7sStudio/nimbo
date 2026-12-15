// Find inside an output (⌘F): the matches of the text in keys, values or both, the current one for
// ↩ and ⇧↩, the counter, and the focus that folds what has no match into "n hidden" rows until "Show all".
import type { Path } from "@jsnb/core";
import type { Ref } from "vue";
import { computed, onScopeDispose, ref, watch } from "vue";

import { focusOf } from "../model/focus.js";
import { thousands } from "../model/preview.js";
import type { SearchResult, SearchScope } from "../model/search.js";
import { matchesById, search, step } from "../model/search.js";
import type { Focus } from "../model/tree.js";
import { keyed } from "./keyed.js";

/** Inputs larger than this node count debounce search input so typing stays responsive. */
const largeNodeThreshold = 2000;
const largeDebounceMs = 120;

export type SearchSource = {
  readonly json: Readonly<Ref<unknown>>;
  readonly timeZone: Readonly<Ref<string | undefined>>;
  readonly initial?: string | undefined;
};

function exceedsNodes(json: unknown, limit: number): boolean {
  if (typeof json !== "object" || json === null) return false;
  const stack: unknown[] = [json];
  let count = 0;
  while (stack.length > 0) {
    const node = stack.pop();
    count += 1;
    if (count > limit) return true;
    if (typeof node !== "object" || node === null) continue;
    if (Array.isArray(node)) {
      if (count + node.length > limit) return true;
      for (const item of node) {
        if (typeof item === "object" && item !== null) stack.push(item);
        else count += 1;
      }
      if (count > limit) return true;
    } else {
      for (const key in node) {
        if (!Object.hasOwn(node, key)) continue;
        const val: unknown = Reflect.get(node, key);
        if (typeof val === "object" && val !== null) stack.push(val);
        else count += 1;
        if (count > limit) return true;
      }
    }
  }
  return false;
}

/** `2 / 14`, `0` once something is typed and nothing matches, nothing before. */
function counterOf(result: SearchResult | undefined, index: number): string {
  if (result === undefined || result.query === "") return "";
  return index < 0 ? "0" : `${String(index + 1)} / ${thousands(result.total)}`;
}

export function useSearch(source: SearchSource) {
  const text = ref(source.initial ?? "");
  const scope = ref<SearchScope>("both");
  const isLarge = computed(() => exceedsNodes(source.json.value, largeNodeThreshold));
  const debouncedText = ref(text.value);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  watch(
    text,
    (next) => {
      clearTimer();
      if (!isLarge.value || next === "") {
        debouncedText.value = next;
        return;
      }
      timer = setTimeout(() => {
        timer = undefined;
        debouncedText.value = next;
      }, largeDebounceMs);
    },
    { flush: "sync" },
  );

  onScopeDispose(clearTimer);

  const activeText = computed(() => (isLarge.value ? debouncedText.value : text.value));
  const outcome = computed(() =>
    search(source.json.value, activeText.value, {
      scope: scope.value,
      ...(source.timeZone.value === undefined ? {} : { timeZone: source.timeZone.value }),
    }),
  );
  const result = computed(() => (outcome.value.ok ? outcome.value.value : undefined));
  // A new query (or value) starts at its first match and folds again.
  const index = keyed(
    () => result.value,
    (next): number => (next && next.matches.length > 0 ? 0 : -1),
  );
  const showAll = keyed(
    () => result.value,
    (): boolean => false,
  );
  const current = computed(() => result.value?.matches[index.value]);
  const paths = computed(() => result.value?.matches.map((match) => match.path) ?? []);
  return {
    text,
    scope,
    showAll,
    error: computed(() => (outcome.value.ok ? undefined : outcome.value.error.message)),
    matches: computed(() => (result.value ? matchesById(result.value) : undefined)),
    focus: computed<Focus | undefined>(() =>
      paths.value.length > 0 ? focusOf(paths.value, !showAll.value) : undefined,
    ),
    counter: computed(() => counterOf(result.value, index.value)),
    current,
    /** Steps to the next (1) or previous (-1) match and answers its path. */
    move: (direction: 1 | -1): Path | undefined => {
      if (result.value === undefined) return undefined;
      index.value = step(result.value, index.value, direction);
      return current.value?.path;
    },
  };
}

export type Search = ReturnType<typeof useSearch>;
