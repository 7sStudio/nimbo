// Worker-backed (integration tier): the bounds that keep a select from holding the calling thread.
// Proves structurally via a tracked worker spawner, worker-only JSON serialization errors, and
// worker timeouts that out-of-bounds or slice-expired selects route to the worker while bounded
// values stay in the calling thread without spawning a worker.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { CompiledSelect, HoldingSelectEngine, SelectEngine } from "../engine.ts";
import { chargeList } from "../fixtures/records.ts";
import { spawnWorker } from "../worker/spawn.ts";
import type { JsonPathEngineOptions } from "./engine.ts";
import { createJsonPathEngineWith } from "./engine.ts";

const compiled = (engine: SelectEngine, query: string): CompiledSelect => {
  const result = engine.compile(query);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

type TrackedEngine = {
  readonly engine: HoldingSelectEngine;
  readonly spawns: () => number;
  readonly posts: () => number;
};

const createTrackedEngine = (options: JsonPathEngineOptions = {}): TrackedEngine => {
  let spawns = 0;
  let posts = 0;
  const engine = createJsonPathEngineWith(options, (kind, memoryMb, events) => {
    spawns += 1;
    const channel = spawnWorker(kind, memoryMb, events);
    return {
      post: (task) => {
        posts += 1;
        channel.post(task);
      },
      terminate: () => channel.terminate(),
    };
  });
  return { engine, spawns: () => spawns, posts: () => posts };
};

const routed = createTrackedEngine();
const stayLocal = createTrackedEngine();
const sliced = createTrackedEngine({ mainThreadSliceMs: 0 });
beforeAll(() => Promise.all([routed.engine.load(), stayLocal.engine.load(), sliced.engine.load()]));
afterAll(() =>
  Promise.all([routed.engine.dispose(), stayLocal.engine.dispose(), sliced.engine.dispose()]),
);

/** One member whose name is `length` characters long, holding `items` numbers. */
const longKey = (length: number, items: number) => ({
  ["k".repeat(length)]: Array.from({ length: items }, (_, index) => index),
});

/** A linked list `depth` levels deep, as a cell might print one: 2 × depth + 1 nodes. */
const linkedList = (depth: number): unknown => {
  let list: unknown = null;
  for (let index = 0; index < depth; index += 1) list = { value: index, next: list };
  return list;
};

/** One-element arrays nested 30 deep: 31 nodes. */
const chain: unknown = Array.from({ length: 30 }).reduce<unknown>((inner) => [inner], 1);

const workerRejectsBigInt = {
  ok: false,
  error: {
    kind: "runtime",
    message: expect.stringMatching(/^The value cannot be sent to the query worker/) as unknown,
  },
};

describe("createJsonPathEngine bounds on the value and the query", () => {
  it("sends a value deeper than 64 levels straight to the worker, where a 20 000-deep list stops at its timeout", async () => {
    const beforePosts = routed.posts();
    const shallowOverflow = await compiled(routed.engine, "$..value").select(linkedList(65));
    expect(shallowOverflow.ok && shallowOverflow.value.paths.length).toBe(65);
    expect(routed.posts()).toBe(beforePosts + 1);

    const postsBeforeTimeout = routed.posts();
    const result = await compiled(routed.engine, "$..value").select(linkedList(20_000), {
      timeoutMs: 200,
    });
    expect(routed.posts()).toBe(postsBeforeTimeout + 1);
    expect(result).toMatchObject({ ok: false, error: { kind: "timeout" } });
  });

  it("sends a bracket of several selectors straight to the worker, where a 2^22 fan-out stops at its timeout", async () => {
    const beforePosts = routed.posts();
    const result = await compiled(routed.engine, `$${"[0,0]".repeat(22)}`).select(chain, {
      timeoutMs: 200,
    });
    expect(routed.posts()).toBe(beforePosts + 1);
    expect(result).toMatchObject({ ok: false, error: { kind: "timeout" } });
  });
});

describe("createJsonPathEngine time slice", () => {
  it("moves a select that outlasts its time slice to the worker", async () => {
    const value = { ...chargeList(300), total: 10n };
    expect(await compiled(sliced.engine, "$..id").select(value)).toMatchObject(workerRejectsBigInt);

    const beforePosts = sliced.posts();
    const result = await compiled(sliced.engine, "$..id").select(chargeList(300));
    expect(sliced.posts()).toBe(beforePosts + 1);
    expect(result.ok && result.value.paths.length).toBe(300);
  });
});

describe("createJsonPathEngine on long member names and large character totals", () => {
  it("moves a 10 000-character name select to the worker once its slice expires, where it stops at its timeout", async () => {
    const beforePosts = sliced.posts();
    const result = await compiled(sliced.engine, "$.*[*]").select(longKey(10_000, 10_000), {
      timeoutMs: 200,
    });
    expect(sliced.posts()).toBe(beforePosts + 1);
    expect(result).toMatchObject({ ok: false, error: { kind: "timeout" } });
  });

  it("sends a value with a name over 10 000 characters straight to the worker", async () => {
    const unsendable = { ...longKey(20_000, 3), total: 10n };
    expect(await compiled(routed.engine, "$.*[*]").select(unsendable)).toMatchObject(
      workerRejectsBigInt,
    );

    const beforePosts = routed.posts();
    const valid = await compiled(routed.engine, "$.*[*]").select(longKey(20_000, 3));
    expect(routed.posts()).toBe(beforePosts + 1);
    expect(valid.ok && valid.value.paths.length).toBe(3);
  });

  it("sends a value of more than 4 000 000 characters straight to the worker", async () => {
    const lines = Array.from({ length: 50 }, () => "x".repeat(100_000));
    expect(await compiled(routed.engine, "$.lines[0]").select({ lines, total: 10n })).toMatchObject(
      workerRejectsBigInt,
    );

    const beforePosts = routed.posts();
    const valid = await compiled(routed.engine, "$.lines[0]").select({ lines });
    expect(routed.posts()).toBe(beforePosts + 1);
    expect(valid).toEqual({ ok: true, value: { paths: ["$['lines'][0]"] } });
  });

  it("keeps a 10 000-character name, a 64-deep value, and <= 100 000 nodes in the calling thread without spawning a worker", async () => {
    const named = await compiled(stayLocal.engine, "$.*[*]").select({
      ...longKey(10_000, 3),
      total: 10n,
    });
    expect(named.ok && named.value.paths.length).toBe(3);

    const deep = await compiled(stayLocal.engine, "$..value").select(linkedList(64));
    expect(deep.ok && deep.value.paths.length).toBe(64);

    const charges = await compiled(stayLocal.engine, "$.url").select({
      ...chargeList(9090),
      filler: [0, 1, 2],
      total: 10n,
    });
    expect(charges).toEqual({ ok: true, value: { paths: ["$['url']"] } });

    expect(stayLocal.spawns()).toBe(0);
    expect(stayLocal.posts()).toBe(0);
  });
});
