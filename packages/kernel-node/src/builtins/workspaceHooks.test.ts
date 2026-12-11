// Tests transitive local module hot-reload via Node's module.registerHooks.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { constants, runInThisContext } from "node:vm";

import { afterEach, describe, expect, it } from "vitest";

import { cacheBustedUrl, registerWorkspaceHooks } from "./workspaceHooks.js";

type Load = (url: string) => Promise<unknown>;
const isLoad = (value: unknown): value is Load => typeof value === "function";

function nativeImportOf(): Load {
  const compiled: unknown = runInThisContext("(url) => import(url)", {
    importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
  });
  if (!isLoad(compiled)) throw new Error("no native import()");
  return compiled;
}

const nativeImport = nativeImportOf();

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempWorkspace(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "nimbo-hooks-")));
  dirs.push(dir);
  return dir;
}

function write(dir: string, rel: string, content: string): string {
  const path = join(dir, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

describe("workspaceHooks", () => {
  it("appends ?v=<mtime> for workspace modules and skips node_modules and external files", () => {
    const ws = tempWorkspace();
    const helper = write(ws, "lib/helper.mjs", "export const n = 1;\n");
    const pkg = write(ws, "node_modules/pkg/index.mjs", "export const p = 1;\n");
    const helperUrl = pathToFileURL(helper).href;
    const pkgUrl = pathToFileURL(pkg).href;

    expect(cacheBustedUrl(ws, helperUrl)).toMatch(/\?v=\d+/u);
    expect(cacheBustedUrl(ws, pkgUrl)).toBe(pkgUrl);
    expect(cacheBustedUrl(ws, "node:fs")).toBe("node:fs");
  });

  const hasRead = (value: unknown): value is { readonly read: () => number } =>
    typeof value === "object" &&
    value !== null &&
    "read" in value &&
    typeof value.read === "function";

  it("reloads a transitive local module after it changes on disk", async () => {
    const ws = tempWorkspace();
    const leaf = write(ws, "lib/leaf.mjs", "export const value = 1;\n");
    const entry = write(
      ws,
      "lib/entry.mjs",
      'import { value } from "./leaf.mjs";\nexport const read = () => value;\n',
    );

    const hook = registerWorkspaceHooks(ws);
    try {
      const first: unknown = await nativeImport(cacheBustedUrl(ws, pathToFileURL(entry).href));
      expect(hasRead(first)).toBe(true);
      if (hasRead(first)) expect(first.read()).toBe(1);

      const later = new Date(Date.now() + 5000);
      write(ws, "lib/leaf.mjs", "export const value = 99;\n");
      utimesSync(leaf, later, later);
      utimesSync(entry, later, later);

      const second: unknown = await nativeImport(cacheBustedUrl(ws, pathToFileURL(entry).href));
      expect(hasRead(second)).toBe(true);
      if (hasRead(second)) expect(second.read()).toBe(99);
    } finally {
      hook.deregister();
    }
  });
});
