// Sidecar transient state: serialized writes, flush, move, remove, and transient meta helpers.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FileCellMeta } from "@jsnb/core";
import { afterEach, describe, expect, it } from "vitest";

import {
  flushSidecarState,
  mergeTransientMeta,
  moveSidecarState,
  readSidecarState,
  removeSidecarState,
  stripTransientMeta,
  writeSidecarState,
} from "./sidecarState.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

describe("sidecarState", () => {
  it("serializes concurrent writes in order and flushes cleanly", async () => {
    const root = await mkdtemp(join(tmpdir(), "nimbo-sidecar-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));

    const p1 = writeSidecarState(root, "a.nimbo.ts", [{ id: "c_1", meta: { collapsed: true } }]);
    const p2 = writeSidecarState(root, "a.nimbo.ts", [
      { id: "c_1", meta: { collapsed: false, outputsHidden: true } },
    ]);
    await flushSidecarState(root, "a.nimbo.ts");
    await Promise.all([p1, p2]);

    const read = await readSidecarState(root, "a.nimbo.ts");
    expect(read.get("c_1")).toEqual({ collapsed: false, outputsHidden: true });

    await moveSidecarState(root, "a.nimbo.ts", "b.nimbo.ts");
    expect((await readSidecarState(root, "a.nimbo.ts")).size).toBe(0);
    expect((await readSidecarState(root, "b.nimbo.ts")).get("c_1")).toEqual({
      collapsed: false,
      outputsHidden: true,
    });

    await removeSidecarState(root, "b.nimbo.ts");
    expect((await readSidecarState(root, "b.nimbo.ts")).size).toBe(0);
  });

  it("strips transient keys while keeping durable and unknown keys, and merges transient keys back", () => {
    const full: FileCellMeta = {
      title: "Chart",
      collapsed: true,
      outputsHidden: true,
      customUnknown: 42,
    };
    const durable = stripTransientMeta(full);
    expect(durable).toEqual({ title: "Chart", customUnknown: 42 });

    const merged = mergeTransientMeta({ title: "Updated" }, full);
    expect(merged).toEqual({ title: "Updated", collapsed: true, outputsHidden: true });
  });
});
