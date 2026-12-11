// The page's modules at /npm/: esbuild's builds under a signal that cancels them (esbuild's
// context().cancel()), and a workspace module (a relative specifier) served as its own source, TypeScript stripped,
// its imports rewritten to /npm/ URLs (a relative one to the /npm/ path of the file it resolves to, as Node and
// TypeScript resolve it: relativeImport.ts). A workspace module's build holds that module alone: the
// plugin resolves every one of its imports (static, dynamic, require, whatever loader the file would take) and keeps it
// external when the path rule (spec.ts) allows the file it resolves to, else refuses the module, so no JSON, text,
// style or asset file is ever read into a build. A bare import points where a package's does (bareImport.ts), as Node
// resolves it from the module's real folder (a monorepo package's own dependency). A workspace
// CommonJS file's literal requires get the prelude of requires.ts and its named exports those Node gives. A `.vue`
// file is compiled first (vueFile.ts). A relative import's URL carries a stand-in for its version (`?v=`), which the
// caller fills in once it knows what the imported file and everything it imports in turn are now (freshness.ts).
// A package's bundle is packageBundle.ts. A refusal is a result (`Built`), which the caller answers
// with a bare 404; a build that fails throws.
import { realpath } from "node:fs/promises";
import { dirname, relative, sep } from "node:path";

import type { BuildOptions, Metafile, Plugin } from "esbuild";
import { context } from "esbuild";
import { z } from "zod";

import type { Resolver } from "./bareImport.js";
import { bareUrlOf } from "./bareImport.js";
import { commonJsNames, withNamedExports } from "./commonJsExports.js";
import { resolveRelative } from "./relativeImport.js";
import type { Required } from "./requires.js";
import { commonJsMark, requirePrelude } from "./requires.js";
import { loadVueFile } from "./vueFile.js";

/** A module the path rule allows, or its refusal (one of its imports or of its bundle's files breaks the rule). */
export type Built = { readonly ok: true; readonly text: string } | { readonly ok: false };

/** A refusal of the path rule. */
export const refusal: { readonly ok: false } = { ok: false };

/** A workspace file's path below the workspace, as the page names it (`./lib/prices.ts`). */
const belowOf = (root: string, path: string): string =>
  `./${relative(root, path).split(sep).join("/")}`;

/** The /npm/ URL of a workspace file, from its absolute path. */
const fileUrl = (root: string, path: string): string =>
  `/npm/${encodeURIComponent(belowOf(root, path))}`;

/** What one transform saw: whether the rule refused an import, its literal requires, the files it imports. */
type Seen = {
  refused: boolean;
  readonly requires: Required[];
  /** The workspace files its relative imports resolve to, in the order of their version stand-ins. */
  readonly links: string[];
};

/** A workspace module as transformed: its text with a stand-in for each relative import's version. */
export type Transformed =
  | {
      readonly ok: true;
      readonly text: string;
      /** The real paths of the files it imports; the n-th one's version replaces `versionMark(n)`. */
      readonly links: readonly string[];
      /** The files its compile read besides (the types a component's `<script setup>` imports). */
      readonly reads: readonly string[];
      /** Whether it has a default export. */
      readonly hasDefault: boolean;
    }
  | { readonly ok: false };

/** The stand-in for the version of a transform's `at`-th relative import, unique to this daemon. */
export const versionMark = (at: number): string => `__nimbo_${markNonce}_${String(at)}__`;

const markNonce = Math.random().toString(36).slice(2, 10);

/**
 * Where an import of a workspace module from its real folder `from` points: a relative one at the /npm/ URL of the
 * file it resolves to (the path as written when nothing is there, which the page is then told is missing), refused
 * when the rule refuses that file; a bare one where Node resolves it (bareImport.ts), else at /npm/<spec>, which the
 * page is told is missing. Whether it found something, for a require.
 */
async function targetOf(
  resolver: Resolver,
  spec: string,
  from: string,
  links: string[],
): Promise<{ readonly url: string; readonly found: boolean } | undefined> {
  if (!/^\.\.?(?:\/|$)/.test(spec)) {
    const url = await bareUrlOf(resolver, spec, from);
    return { url: url ?? `/npm/${spec}`, found: url !== undefined };
  }
  const resolved = await resolveRelative(resolver.root, from, spec);
  if (resolved.kind === "refused") return undefined;
  const url = fileUrl(resolver.root, resolved.path);
  if (resolved.kind === "missing") return { url, found: false };
  const real = await realpath(resolved.path).catch(() => undefined); // gone meanwhile: no version to give
  if (real === undefined) return { url, found: true };
  const at = links.indexOf(real);
  const mark = versionMark(at < 0 ? links.push(real) - 1 : at);
  return { url: `${url}?v=${mark}`, found: true };
}

/**
 * Leaves every import but the entry external: bare ones as /npm/<spec>, relative ones as the /npm/ URL of the file
 * they resolve to when the path rule allows it, else the build fails and `seen` says so; notes each literal require.
 */
function externals(resolver: Resolver, seen: Seen): Plugin {
  return {
    name: "nimbo-npm-externals",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind === "entry-point") return undefined;
        const spec = args.path;
        if (spec.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(spec))
          return { path: spec, external: true };
        const target = await targetOf(resolver, spec, args.resolveDir, seen.links);
        if (target === undefined) {
          seen.refused = true;
          return { errors: [{ text: `${spec} is no module of the workspace` }] };
        }
        if (args.kind === "require-call")
          seen.requires.push({ url: target.url, spec, found: target.found });
        return { path: target.url, external: true };
      });
    },
  };
}

const common = {
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
  logLevel: "silent",
  // Vue's ESM builds read three compile-time flags a bundler defines, and warn on every load without them.
  define: {
    "process.env.NODE_ENV": '"development"',
    __VUE_OPTIONS_API__: "true",
    __VUE_PROD_DEVTOOLS__: "false",
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
  },
} as const;

/** What one esbuild run made: the first output's text, every output (a split build has several), what it read. */
export type Made = {
  readonly text: string;
  readonly files: readonly { readonly path: string; readonly text: string }[];
  readonly metafile: Metafile;
};

/** Whether the build's entry is CommonJS: its module then marks itself for the modules that require it. */
export const fromCommonJs = (made: Made): boolean => {
  const entry = Object.values(made.metafile.outputs)[0]?.entryPoint;
  return entry !== undefined && made.metafile.inputs[entry]?.format === "cjs";
};

/** One build that `signal` cancels: esbuild stops it, and the call rejects with the signal's reason. */
export async function buildUnder(options: BuildOptions, signal: AbortSignal): Promise<Made> {
  signal.throwIfAborted();
  const builder = await context({ ...common, ...options, metafile: true });
  const cancel = (): void => void builder.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted(); // aborted while esbuild prepared the build (its listener came after): it never starts
    const result = await builder.rebuild();
    signal.throwIfAborted();
    const files = (result.outputFiles ?? []).map(({ path, text }) => ({ path, text }));
    return { text: files[0]?.text ?? "", files, metafile: result.metafile };
  } catch (error) {
    signal.throwIfAborted(); // a cancelled build fails with esbuild's own message; the reason is the signal's
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    await builder.dispose();
  }
}

/** Compiles the workspace's `.vue` files, which read types only from the workspace's own modules. */
function workspaceVue(root: string, reads: Set<string>): Plugin {
  return {
    name: "nimbo-vue",
    setup(builder) {
      builder.onLoad({ filter: /\.vue$/, namespace: "file" }, async (args) => {
        const name = belowOf(root, args.path).slice("./".length);
        const loaded = await loadVueFile({
          path: args.path,
          name,
          types: { root, modulesOnly: true },
        });
        for (const file of loaded.watchFiles ?? []) reads.add(file);
        return loaded;
      });
    },
  };
}

/** Compiles workspace `.css` files into ES modules that upsert a `<style data-nimbo-css>` tag in `<head>`. */
function workspaceCss(root: string): Plugin {
  return {
    name: "nimbo-css",
    setup(builder) {
      builder.onLoad({ filter: /\.css$/, namespace: "file" }, async (args) => {
        const { readFile } = await import("node:fs/promises");
        const css = await readFile(args.path, "utf8");
        const id = belowOf(root, args.path).slice("./".length);
        const contents = [
          `const id = ${JSON.stringify(id)};`,
          `const css = ${JSON.stringify(css)};`,
          'if (typeof document !== "undefined") {',
          '  let el = document.querySelector(`style[data-nimbo-css="${CSS.escape(id)}"]`);',
          "  if (!el) {",
          '    el = document.createElement("style");',
          "    el.dataset.nimboCss = id;",
          "    document.head.appendChild(el);",
          "  }",
          "  el.textContent = css;",
          "}",
          "export default css;",
        ].join("\n");
        return { contents, loader: "js" };
      });
    },
  };
}

/**
 * The workspace module `path` (a real path the rule allows) as a browser module of its own; refused when one of its
 * imports breaks the path rule.
 */
export async function transformFile(
  resolver: Resolver,
  path: string,
  signal: AbortSignal,
): Promise<Transformed> {
  const seen: Seen = { refused: false, requires: [], links: [] };
  const reads = new Set<string>();
  const plugins = [
    externals(resolver, seen),
    workspaceVue(resolver.root, reads),
    workspaceCss(resolver.root),
  ];
  try {
    const options = {
      entryPoints: [path],
      absWorkingDir: dirname(path),
      jsx: "automatic" as const,
      plugins,
    };
    const made = await buildUnder(options, signal);
    const commonJs = fromCommonJs(made);
    const text = commonJs ? withNamedExports(made.text, await commonJsNames(path)) : made.text;
    const prelude = requirePrelude(seen.requires, belowOf(resolver.root, path), text);
    const exported = Object.values(made.metafile.outputs)[0]?.exports ?? [];
    return {
      ok: true,
      text: `${prelude}${commonJs ? commonJsMark : ""}${text}`,
      links: seen.links,
      reads: [...reads],
      hasDefault: commonJs || exported.includes("default"),
    };
  } catch (error) {
    if (seen.refused) return refusal;
    throw error;
  }
}

const BuildErrors = z
  .array(
    z.object({
      text: z.string(),
      location: z.object({ file: z.string(), line: z.number(), column: z.number() }).nullish(),
    }),
  )
  .min(1);

/** esbuild's errors as `file:line:column: text` lines (1-based columns, as an editor counts them), else the message. */
export function buildFailure(error: unknown): string {
  const errors = BuildErrors.safeParse(
    error instanceof Error ? Reflect.get(error, "errors") : undefined,
  ).data;
  if (errors === undefined) return error instanceof Error ? error.message : String(error);
  return errors
    .map(({ text, location }) =>
      location == null
        ? text
        : `${location.file}:${String(location.line)}:${String(location.column + 1)}: ${text}`,
    )
    .join("\n");
}
