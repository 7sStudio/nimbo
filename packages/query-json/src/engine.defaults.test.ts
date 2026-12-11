// Unit tier: what each engine applies when given no options. Its worker is a real MessageChannel whose far end never
// answers, and the clock is faked, so the 5 000 ms limit runs in microseconds.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { CompiledSelect } from "./engine.ts";
import { queryDefaults } from "./engine.ts";
import { channelWorkers } from "./fixtures/channels.ts";
import { createJsonPathEngineWith } from "./jsonpath/engine.ts";

const timedOutAt5000 = {
  ok: false,
  error: {
    kind: "timeout",
    message:
      "The query ran longer than 5000 ms and was stopped. Narrow it, or raise query.timeoutMs.",
  },
};

/** Moves the fake clock to 4 999 ms, checks `run` is still pending, then to 5 000 ms and returns what it settled to. */
const pastTheDefault = async (run: Promise<unknown>): Promise<unknown> => {
  let settled = false;
  void run.then(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(4999);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  return run;
};

/** Loaded and compiled before the tests, so the test measures only the select and its timer. */
const jsonpathWorkers = channelWorkers();
const jsonpath = createJsonPathEngineWith({}, jsonpathWorkers.spawn);
let quadratic: CompiledSelect;
beforeAll(async () => {
  await jsonpath.load();
  const compiled = jsonpath.compile("$[?count($[*]) > 0]");
  if (!compiled.ok) throw new Error(compiled.error.message);
  quadratic = compiled.value;
});
afterAll(async () => {
  jsonpathWorkers.close();
  await jsonpath.dispose();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("engine defaults", () => {
  it("are query.timeoutMs 5 000 ms, 100 000 nodes and 100 ms in the calling thread, 512 MB in a worker", () => {
    expect(queryDefaults).toEqual({
      timeoutMs: 5000,
      mainThreadNodeLimit: 100_000,
      mainThreadSliceMs: 100,
      memoryMb: 512,
    });
  });

  it("stop a JSONPath select after 5 000 ms when the engine has no timeout option", async () => {
    expect(await pastTheDefault(quadratic.select([1, 2, 3]))).toEqual(timedOutAt5000);
  });
});
