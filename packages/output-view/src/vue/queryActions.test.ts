// Tests the query bar's history walk on its own (no viewer mounted, no engine needed): ↑ recalls the newest query, then
// the one before, and ↓ empties the input past the newest.
import { describe, expect, it } from "vitest";
import { ref } from "vue";

import { barOf, recall } from "./queryActions.js";

/** A bar over two records on a tree, with no engines. */
function bar() {
  return barOf({
    engines: ref({}),
    json: ref([{ a: 1 }, { a: 2 }]),
    view: ref("tree"),
    pin: undefined,
    filter: undefined,
    onPin: () => undefined,
  });
}

describe("history", () => {
  it("recalls the newest query with ↑, then the one before, and empties past the newest with ↓", () => {
    const tree = bar();
    tree.state.value = { ...tree.state.value, history: { jsonpath: ["$.b", "$.a"] } };
    const text = () => tree.state.value.text;
    recall(tree, 1);
    expect(text()).toBe("$.b");
    recall(tree, 1);
    expect(text()).toBe("$.a");
    recall(tree, 1);
    expect(text()).toBe("$.a");
    recall(tree, -1);
    recall(tree, -1);
    expect(text()).toBe("");
  });
});
