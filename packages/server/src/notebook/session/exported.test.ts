// Export target safety: forbids overwriting notebook files or writing into .nimbo/ or .git/.
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { InvalidParams } from "@jsnb/core";
import { afterEach, describe, expect, it } from "vitest";

import type { SessionContext } from "./context.js";
import { exportNotebook } from "./exported.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function fakeContext(root: string): SessionContext {
  return {
    root,
    ref: "demo.nimbo.ts",
    cells: { list: () => [] },
  } as unknown as SessionContext;
}

describe("exportNotebook target validation", () => {
  it("refuses overwriting *.nimbo.ts, *.jsnb, .nimbo/, .git/, and symlinks into .nimbo/", async () => {
    const root = await mkdtemp(join(tmpdir(), "nimbo-export-safe-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, ".nimbo"), { recursive: true });
    await symlink(join(root, ".nimbo"), join(root, "link-to-nimbo"));

    const ctx = fakeContext(root);
    const id = (text: string) => text;

    await expect(
      exportNotebook(ctx, { format: "ts", outputs: false, path: "other.nimbo.ts" }, id),
    ).rejects.toThrow(InvalidParams);

    await expect(
      exportNotebook(ctx, { format: "ts", outputs: false, path: ".nimbo/hack.ts" }, id),
    ).rejects.toThrow(InvalidParams);

    await expect(
      exportNotebook(ctx, { format: "ts", outputs: false, path: ".git/hooks.ts" }, id),
    ).rejects.toThrow(InvalidParams);

    await expect(
      exportNotebook(ctx, { format: "ts", outputs: false, path: "link-to-nimbo/hack.ts" }, id),
    ).rejects.toThrow(InvalidParams);

    const ok = await exportNotebook(
      ctx,
      { format: "ts", outputs: false, path: "out/script.ts" },
      id,
    );
    expect(ok.path).toBe("out/script.ts");
  });
});
