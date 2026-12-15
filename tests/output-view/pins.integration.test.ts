// Pins on the real JSONPath engine: ⌘↩ runs and pins, Esc unpins and closes, a pin saved in
// meta.outputQuery runs again when the viewer mounts, and a readonly viewer keeps its pin to itself.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createNodeEngines } from "./engines.node.js";
import { pressInQuery, typeQuery } from "./fixtures/query.js";
import { mountOutput, settle, until, valueOutput } from "./fixtures/viewer.js";

const engines = createNodeEngines();
beforeAll(() => engines.jsonpath.load());
afterAll(() => engines.dispose());

describe("pins", () => {
  it("pins with ⌘↩ and unpins on Esc", async () => {
    const { wrapper, emitted } = mountOutput({ output: valueOutput("listResponse"), engines });
    await wrapper.get('[aria-label="Query"]').trigger("click");
    typeQuery("$.data[0]");
    // CodeMirror's Mod is ⌘ on macOS and Ctrl elsewhere; happy-dom is not a Mac.
    pressInQuery("Enter", { ctrlKey: true });
    await until(() => {
      expect(emitted("query-change")).toEqual([[{ mode: "jsonpath", query: "$.data[0]" }]]);
    });
    pressInQuery("Escape");
    await settle();
    expect(emitted("query-change")?.[1]).toEqual([undefined]);
    expect(wrapper.find('[data-part="query-bar"]').exists()).toBe(false);
  });

  it("runs a pin saved in meta.outputQuery when it mounts", async () => {
    const saved = mountOutput({
      output: valueOutput("listResponse"),
      engines,
      query: { mode: "jsonpath", query: "$.data[0]" },
    });
    await until(() => {
      expect(saved.wrapper.text()).toContain("1 node");
    });
  });

  it("re-executes an active or pinned query when output json updates on cell re-run", async () => {
    const { wrapper, state, emitted } = mountOutput({
      output: {
        kind: "value",
        json: { items: [{ ok: true }, { ok: false }] },
        repr: "",
        truncated: false,
      },
      engines,
      query: { mode: "jsonpath", query: "$.items[?@.ok == true]" },
    });
    await until(() => {
      expect(wrapper.get('[data-part="query-row"] [data-part="count"]').text()).toBe("1 node");
    });

    state.output = {
      kind: "value",
      json: { items: [{ ok: true }, { ok: true }, { ok: true }] },
      repr: "",
      truncated: false,
    };
    await until(() => {
      expect(wrapper.get('[data-part="query-row"] [data-part="count"]').text()).toBe("3 nodes");
    });
    // Auto re-execution on new output does not emit spurious query-change pin events.
    expect(emitted("query-change")).toBeUndefined();
    wrapper.unmount();
  });

  it("aborts an in-flight query when OutputView unmounts", async () => {
    let seenSignal: AbortSignal | undefined;
    const observingEngine = {
      ...engines.jsonpath,
      compile: (query: string) => {
        const compiled = engines.jsonpath.compile(query);
        if (!compiled.ok) return compiled;
        return {
          ok: true as const,
          value: {
            select: (json: unknown, options?: { readonly signal?: AbortSignal }) => {
              seenSignal = options?.signal;
              return compiled.value.select(json, options);
            },
          },
        };
      },
    };
    const numbers = Array.from({ length: 20_000 }, (_, i) => i);
    const { wrapper } = mountOutput({
      output: { kind: "value", json: numbers, repr: "", truncated: false },
      engines: { jsonpath: observingEngine },
      query: { mode: "jsonpath", query: "$[?count($[*]) > 0]" },
    });
    await until(() => {
      expect(seenSignal).toBeDefined();
    });
    expect(seenSignal?.aborted).toBe(false);
    wrapper.unmount();
    expect(seenSignal?.aborted).toBe(true);
  });
});

describe("readonly pins", () => {
  it("keeps a pin to itself when readonly", async () => {
    const { wrapper, emitted } = mountOutput({
      output: valueOutput("listResponse"),
      engines,
      options: { readonly: true },
    });
    await wrapper.get('[aria-label="Query"]').trigger("click");
    typeQuery("$.data[0]");
    pressInQuery("Enter", { ctrlKey: true });
    await until(() => {
      expect(wrapper.text()).toContain("1 node");
    });
    expect(emitted("query-change")).toBeUndefined();
  });
});
