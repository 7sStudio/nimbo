// Real-kernel integration tests for local module hot-reload: importing a local TypeScript file
// (directly and transitively), modifying it on disk, invalidating via moduleVersions IPC, and
// re-running in the SAME kernel process (same pid) returns the updated value.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { KernelEvent } from "@jsnb/core";
import { compileCell } from "@jsnb/test-tools/kernel";
import { beforeAll, describe, expect, it } from "vitest";

import { withKernel } from "./fixtures/kernelWorld.js";
import { cellBook } from "./fixtures/realmHarness.js";

const book = cellBook({
  direct: 'import { helper } from "./helper.ts"\nhelper(3)',
  transitive: 'import { calc } from "./lib/calc.ts"\ncalc(4)',
});

beforeAll(() => {
  book.compile(compileCell);
});

function valueOf(events: readonly KernelEvent[]): unknown {
  const found = events.find((event) => event.kind === "output" && event.output.kind === "value");
  return found?.kind === "output" && found.output.kind === "value" ? found.output.json : undefined;
}

async function writeWorkspaceFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

describe("local module hot-reload in a real kernel", () => {
  it("reloads an edited ./helper.ts after moduleVersions invalidation in the same kernel process", async () => {
    await withKernel(async ({ kernel, run, ws }) => {
      await writeWorkspaceFile(
        ws.path("helper.ts"),
        "export const helper = (n: number): number => n + 1;\n",
      );

      const pidBefore = kernel.pid();
      expect(pidBefore).toBeTypeOf("number");
      expect(valueOf(await run(book.cell("direct")))).toBe(4);

      await writeWorkspaceFile(
        ws.path("helper.ts"),
        "export const helper = (n: number): number => n * 10;\n",
      );
      kernel.moduleVersions({ "helper.ts": 1 });

      expect(valueOf(await run(book.cell("direct")))).toBe(30);
      expect(kernel.pid()).toBe(pidBefore);

      await writeWorkspaceFile(
        ws.path("helper.ts"),
        "export const helper = (n: number): number => n * 100;\n",
      );
      kernel.moduleVersions({ "helper.ts": 2 });

      expect(valueOf(await run(book.cell("direct")))).toBe(300);
      expect(kernel.pid()).toBe(pidBefore);
    });
  });

  it("reloads a transitive local dependency ./lib/base.ts when only the leaf changes on disk", async () => {
    await withKernel(async ({ kernel, run, ws }) => {
      await writeWorkspaceFile(ws.path("lib/base.ts"), "export const factor: number = 2;\n");
      await writeWorkspaceFile(
        ws.path("lib/calc.ts"),
        'import { factor } from "./base.ts";\nexport const calc = (n: number): number => n * factor;\n',
      );

      const pidBefore = kernel.pid();
      expect(valueOf(await run(book.cell("transitive")))).toBe(8);

      await writeWorkspaceFile(ws.path("lib/base.ts"), "export const factor: number = 25;\n");
      kernel.moduleVersions({ "lib/base.ts": 1 });

      expect(valueOf(await run(book.cell("transitive")))).toBe(100);
      expect(kernel.pid()).toBe(pidBefore);
    });
  });
});
