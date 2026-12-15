// What the body shows once a query has run: a JSONPath selection focuses the tree or grid; otherwise find's matches do.
import type { Ref } from "vue";
import { computed } from "vue";

import type { ShownView, ViewOption } from "../model/detect.js";
import { chooseView, viewsFor } from "../model/detect.js";
import { focusOf } from "../model/focus.js";
import type { ViewInput } from "../model/output.js";
import type { BoundedJson } from "../model/rawJson.js";
import { toBoundedJSON } from "../model/rawJson.js";
import { gridOf } from "../model/records.js";
import { rawLimit } from "./rawView.js";
import type { Checked } from "./useValue.js";
import type { QueryBar } from "./useQueryBar.js";
import type { Search } from "./useSearch.js";

export type ShownSource = {
  readonly checked: Readonly<Ref<Checked>>;
  readonly json: Readonly<Ref<unknown>>;
  readonly view: Readonly<Ref<ViewOption>>;
  readonly bar: QueryBar;
  readonly search: Search;
  /** The value refs resolve against for a JSON shown (the output's, when full screen shows a node of it). */
  readonly rootOf: (json: unknown) => unknown;
};

/** The text of the Raw view (bounded pretty JSON) or of the Text view (the repr, a display's data, a DOM's text). */
function textOf(
  input: ViewInput | undefined,
  shown: ShownView,
  json: unknown,
  root: unknown,
): BoundedJson {
  if (shown === "raw") return toBoundedJSON(json, root, rawLimit);
  if (input === undefined) return { text: "", truncated: false };
  if (input.kind === "value") return { text: input.repr, truncated: false };
  return { text: input.kind === "display" ? input.data : "", truncated: false };
}

export function useShown(source: ShownSource) {
  const input = computed(() => (source.checked.value.ok ? source.checked.value.input : undefined));
  const result = computed(() => source.bar.state.value.result);
  const json = computed(() => source.json.value);
  const shown = computed<ShownView>(() =>
    input.value ? chooseView(input.value, source.view.value) : "text",
  );
  const raw = computed(() =>
    textOf(input.value, shown.value, json.value, source.rootOf(json.value)),
  );
  return {
    input,
    json,
    shown,
    views: computed(() => (input.value ? viewsFor(input.value) : [])),
    grid: computed(() =>
      shown.value === "grid" ? gridOf(json.value, source.rootOf(json.value)) : undefined,
    ),
    text: computed(() => raw.value.text),
    rawTruncated: computed(() => raw.value.truncated),
    focus: computed(() =>
      result.value !== undefined
        ? focusOf(result.value.paths, source.bar.state.value.only)
        : source.search.focus.value,
    ),
    matches: computed(() => (result.value !== undefined ? undefined : source.search.matches.value)),
    current: computed(() => (result.value !== undefined ? undefined : source.search.current.value)),
  };
}
