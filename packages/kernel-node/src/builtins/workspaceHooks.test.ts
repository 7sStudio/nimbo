// Tests transitive local module hot-reload via Node's module.registerHooks and ModuleVersionStore.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { constants, runInThisContext } from "node:vm";

import { afterEach, describe, expect, it } from "vitest";

import { createModuleVersions } from "./moduleVersions.js";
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
  it("appends ?v=<mtime> or ?nimbo_v=<n> for workspace modules and skips node_modules, .nimbo, and escaping symlinks", () => {
    const ws = tempWorkspace();
    const outside = tempWorkspace();
    const helper = write(ws, "lib/helper.mjs", "export const n = 1;\n");
    const pkg = write(ws, "node_modules/pkg/index.mjs", "export const p = 1;\n");
    const internal = write(ws, ".nimbo/loader.mjs", "export const load = (s) => import(s);\n");
    const secret = write(outside, "secret.mjs", "export const s = 1;\n");
    const escapeLink = join(ws, "lib/escape.mjs");
    symlinkSync(secret, escapeLink);

    const helperUrl = pathToFileURL(helper).href;
    const pkgUrl = pathToFileURL(pkg).href;
    const internalUrl = pathToFileURL(internal).href;
    const escapeUrl = pathToFileURL(escapeLink).href;

    expect(cacheBustedUrl(ws, helperUrl)).toMatch(/\?v=\d+/u);
    expect(cacheBustedUrl(ws, pkgUrl)).toBe(pkgUrl);
    expect(cacheBustedUrl(ws, internalUrl)).toBe(internalUrl);
    expect(cacheBustedUrl(ws, escapeUrl)).toBe(escapeUrl);
    expect(cacheBustedUrl(ws, "node:fs")).toBe("node:fs");

    const versions = createModuleVersions(ws);
    versions.apply({ "lib/helper.mjs": 3 });
    expect(cacheBustedUrl(ws, helperUrl, versions)).toBe(`${helperUrl}?nimbo_v=3`);
  });

  const hasRead = (value: unknown): value is { readonly read: () => number } =>
    typeof value === "object" &&
    value !== null &&
    "read" in value &&
    typeof value.read === "function";

  it("reloads a transitive local module via ?nimbo_v=<n> without touching the parent file on disk", async () => {
    const ws = tempWorkspace();
    write(ws, "lib/leaf.ts", "export const value: number = 1;\n");
    const entry = write(
      ws,
      "lib/entry.ts",
      'import { value } from "./leaf.ts";\nexport const read = (): number => value;\n',
    );

    const versions = createModuleVersions(ws);
    const hook = registerWorkspaceHooks(ws, versions);
    try {
      const first: unknown = await nativeImport(
        cacheBustedUrl(ws, pathToFileURL(entry).href, versions),
      );
      expect(hasRead(first)).toBe(true);
      if (hasRead(first)) expect(first.read()).toBe(1);

      write(ws, "lib/leaf.ts", "export const value: number = 99;\n");
      versions.apply({ "lib/leaf.ts": 1 });

      const nextUrl = cacheBustedUrl(ws, pathToFileURL(entry).href, versions);
      expect(nextUrl).toContain("?nimbo_v=");
      const second: unknown = await nativeImport(nextUrl);
      expect(hasRead(second)).toBe(true);
      if (hasRead(second)) expect(second.read()).toBe(99);
    } finally {
      hook.deregister();
    }
  });

  it("matches .nimbo/loader.mjs even when workspace is given through a symlink", async () => {
    const realWs = tempWorkspace();
    const linkParent = tempWorkspace();
    const linkedWs = join(linkParent, "linked-ws");
    symlinkSync(realWs, linkedWs);
    write(realWs, "lib/val.mjs", "export const v = 1;\n");
    const loader = write(realWs, ".nimbo/loader.mjs", "export const load = (s) => import(s);\n");
    const versions = createModuleVersions(linkedWs);
    const hook = registerWorkspaceHooks(linkedWs, versions);
    try {
      const mod: unknown = await nativeImport(pathToFileURL(loader).href);
      const loadFn: unknown =
        typeof mod === "object" && mod !== null ? Reflect.get(mod, "load") : undefined;
      expect(typeof loadFn).toBe("function");
      if (typeof loadFn !== "function") return;
      const first: unknown = await Reflect.apply(loadFn, undefined, ["../lib/val.mjs"]);
      expect(first).toMatchObject({ v: 1 });
      write(realWs, "lib/val.mjs", "export const v = 2;\n");
      versions.apply({ "lib/val.mjs": 1 });
      const second: unknown = await Reflect.apply(loadFn, undefined, ["../lib/val.mjs"]);
      expect(second).toMatchObject({ v: 2 });
    } finally {
      hook.deregister();
    }
  });

  it("reloads transitive workspace imports loaded through a symlinked workspace path", async () => {
    const realWs = tempWorkspace();
    const linkParent = tempWorkspace();
    const linkedWs = join(linkParent, "linked-ws");
    symlinkSync(realWs, linkedWs);
    write(realWs, "lib/b.mjs", "export const value = 10;\n");
    write(
      realWs,
      "lib/a.mjs",
      'import { value } from "./b.mjs";\nexport const read = () => value;\n',
    );

    const linkedEntryUrl = pathToFileURL(join(linkedWs, "lib/a.mjs")).href;
    const versions = createModuleVersions(linkedWs);
    const hook = registerWorkspaceHooks(linkedWs, versions);
    try {
      const firstUrl = cacheBustedUrl(linkedWs, linkedEntryUrl, versions);
      expect(firstUrl).toMatch(/\?v=\d+/u);
      const first: unknown = await nativeImport(firstUrl);
      expect(hasRead(first)).toBe(true);
      if (hasRead(first)) expect(first.read()).toBe(10);

      write(realWs, "lib/b.mjs", "export const value = 42;\n");
      versions.apply({ "lib/b.mjs": 1 });

      const nextUrl = cacheBustedUrl(linkedWs, linkedEntryUrl, versions);
      expect(nextUrl).toContain("?nimbo_v=");
      const second: unknown = await nativeImport(nextUrl);
      expect(hasRead(second)).toBe(true);
      if (hasRead(second)) expect(second.read()).toBe(42);
    } finally {
      hook.deregister();
    }
  });
});
