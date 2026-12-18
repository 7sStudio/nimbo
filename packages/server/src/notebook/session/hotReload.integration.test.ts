// Server integration tests for local server module hot-reload: editing a directly imported
// `./lib/calc.ts` and a transitively imported `./shared/base.ts` marks the importing server cell
// (and its downstream DAG dependents) stale immediately via `cells.stale` and re-running returns
// the updated value without restarting the kernel.
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { withDaemon } from "../../fixtures/daemon.js";
import { createNotebook, valueOf } from "../../fixtures/notebook.js";
import { scanLocalSpecifiers } from "./hotReload.js";

async function writeWorkspaceFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

describe("scanLocalSpecifiers", () => {
  it("extracts relative static import/export and dynamic import specifiers while ignoring comments and bare packages", () => {
    const source = [
      'import { a } from "./a.ts";',
      'import type { T } from "./types.ts";',
      'import "./side-effect.js";',
      'export { b as c } from "../shared/b.mts";',
      'export * from "./reexport.mjs";',
      'import data from "./data.json" with { type: "json" };',
      'import { z } from "zod";',
      '// import { fake } from "./commented.ts";',
      '/* export * from "./block-commented.ts"; */',
      'export const load = () => import("./lazy.ts");',
      'const text = "import x from \\"./in-string.ts\\"";',
    ].join("\n");

    expect(scanLocalSpecifiers(source)).toEqual([
      "./a.ts",
      "./types.ts",
      "../shared/b.mts",
      "./reexport.mjs",
      "./data.json",
      "./side-effect.js",
      "./lazy.ts",
    ]);
  });
});

describe("local server module hot-reload", () => {
  it("marks dependent cells stale and reloads fresh code on direct and transitive edits without kernel restart", async () => {
    await withDaemon(async (daemon, ws) => {
      await writeWorkspaceFile(ws.path("shared/base.ts"), "export const factor: number = 2;\n");
      await writeWorkspaceFile(
        ws.path("lib/calc.ts"),
        'import { factor } from "../shared/base.ts";\nexport const calc = (n: number): number => n * factor;\n',
      );
      await writeWorkspaceFile(ws.path("lib/unrelated.ts"), "export const unused = 1;\n");

      const book = await createNotebook(daemon);
      const { notebook } = book;

      const first = await book.ran(
        'import { calc } from "./lib/calc.ts"\nconst total = calc(5)\ntotal',
      );
      const downstream = await book.ran("total + 1");

      expect(valueOf(first.execution)).toBe(10);
      expect(valueOf(downstream.execution)).toBe(11);

      const statusBefore = await daemon.client.kernel.status({ notebook });
      expect(statusBefore.pid).toBeTypeOf("number");

      // Editing a direct import marks both the importing cell and its downstream DAG dependent stale.
      const directStale = daemon.events.until(
        "cells.stale",
        (event) =>
          event.data.cells.includes(first.cell) && event.data.cells.includes(downstream.cell),
      );
      await writeWorkspaceFile(
        ws.path("lib/calc.ts"),
        'import { factor } from "../shared/base.ts";\nexport const calc = (n: number): number => n * factor + 3;\n',
      );
      const directEvent = await directStale;

      const stateAfterDirect = await daemon.client.notebook.get({ notebook });
      expect(stateAfterDirect.notebook.cells.find((c) => c.id === first.cell)?.stale).toBe(true);
      expect(stateAfterDirect.notebook.cells.find((c) => c.id === downstream.cell)?.stale).toBe(
        true,
      );

      const rerunDirect = await daemon.client.cell.run({ notebook, cell: first.cell, wait: true });
      expect(valueOf(rerunDirect.execution)).toBe(13);
      const rerunDownstream = await daemon.client.cell.run({
        notebook,
        cell: downstream.cell,
        wait: true,
      });
      expect(valueOf(rerunDownstream.execution)).toBe(14);
      expect((await daemon.client.kernel.status({ notebook })).pid).toBe(statusBefore.pid);

      // Editing a transitive import in another directory marks both cells stale and reloads fresh code.
      const transitiveStale = daemon.events.until(
        "cells.stale",
        (event) =>
          event.seq > directEvent.seq &&
          event.data.cells.includes(first.cell) &&
          event.data.cells.includes(downstream.cell),
      );
      await writeWorkspaceFile(ws.path("shared/base.ts"), "export const factor: number = 10;\n");
      await transitiveStale;

      const stateAfterTransitive = await daemon.client.notebook.get({ notebook });
      expect(stateAfterTransitive.notebook.cells.find((c) => c.id === first.cell)?.stale).toBe(
        true,
      );
      expect(stateAfterTransitive.notebook.cells.find((c) => c.id === downstream.cell)?.stale).toBe(
        true,
      );

      const rerunTransitive = await daemon.client.cell.run({
        notebook,
        cell: first.cell,
        wait: true,
      });
      expect(valueOf(rerunTransitive.execution)).toBe(53);
      expect((await daemon.client.kernel.status({ notebook })).pid).toBe(statusBefore.pid);
    });
  });

  it("ignores symlinks escaping the workspace root", async () => {
    const outside = await mkdtemp(join(tmpdir(), "nimbo-outside-hotreload-"));
    try {
      await writeWorkspaceFile(join(outside, "ext.ts"), "export const secret = 1;\n");
      await withDaemon(async (daemon, ws) => {
        await mkdir(ws.path("lib"), { recursive: true });
        await symlink(join(outside, "ext.ts"), ws.path("lib/escape.ts"));
        await writeWorkspaceFile(ws.path("lib/local.ts"), "export const value = 7;\n");

        const book = await createNotebook(daemon);
        const { notebook } = book;
        const escapedOnly = await book.ran('import { secret } from "./lib/escape.ts"\nsecret');
        const ran = await book.ran(
          'import { value } from "./lib/local.ts"\nimport { secret } from "./lib/escape.ts"\nvoid secret\nvalue',
        );
        expect(valueOf(escapedOnly.execution)).toBe(1);
        expect(valueOf(ran.execution)).toBe(7);

        // Edit the escaped target first, then edit the legitimate workspace file as the ordering
        // barrier: once `cells.stale` arrives for `ran`, `escapedOnly` must have received zero stale events.
        const beforeSeq = daemon.events.all().at(-1)?.seq ?? 0;
        const stale = daemon.events.until(
          "cells.stale",
          (event) => event.seq > beforeSeq && event.data.cells.includes(ran.cell),
        );
        await writeWorkspaceFile(join(outside, "ext.ts"), "export const secret = 99;\n");
        await writeWorkspaceFile(ws.path("lib/local.ts"), "export const value = 42;\n");
        await stale;

        const staleCells = daemon.events
          .all()
          .flatMap((event) =>
            event.type === "cells.stale" && event.seq > beforeSeq ? event.data.cells : [],
          );
        expect(staleCells).not.toContain(escapedOnly.cell);
        const state = await daemon.client.notebook.get({ notebook });
        expect(state.notebook.cells.find((c) => c.id === escapedOnly.cell)?.stale).toBe(false);
        expect(state.notebook.cells.find((c) => c.id === ran.cell)?.stale).toBe(true);

        const rerun = await daemon.client.cell.run({ notebook, cell: ran.cell, wait: true });
        expect(valueOf(rerun.execution)).toBe(42);
      });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
