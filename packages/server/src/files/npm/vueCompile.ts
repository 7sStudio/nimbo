// The compile of a Vue single-file component, run in a Node child of its own (vueFile.ts starts it with this file as
// its entry), since the compiler is a package of the workspace and the daemon never loads one: under the permission
// model (reads only), with an environment of NODE_ENV alone and a heap limit. It loads the compiler whose path it is
// given, then answers each request over IPC with the module's code, or the problems that stop it, each with its line
// and column in the file. The module: `<script>` and `<script setup>` (JavaScript or `lang="ts"`) as one component,
// the `<template>` compiled to its render function, and `<style>` (plain CSS, `scoped` too, `v-bind()` in it) put into
// the page's head when the module loads, in one element per file whose text is replaced when the file changed. What a
// bundler's Vue plugin would add (a preprocessor, CSS modules, custom blocks, `src` imports, JSX) is a problem naming
// its block. The file needs nothing but Node and the compiler, so Node runs it as it is, TypeScript included.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, relative, sep } from "node:path";

import type * as Sfc from "@vue/compiler-sfc";

type Compiler = typeof Sfc;

/** A position in the file, 1-based. */
export type Position = { readonly line: number; readonly column: number };

/** A compile error: its text and, when known, where it is. */
type Problem = { readonly text: string; readonly at?: Position | undefined };

/** One component to compile. */
export type CompileRequest = {
  readonly id: number;
  readonly path: string;
  readonly text: string;
  /** How messages name it; its scope id is a hash of it. */
  readonly name: string;
  /** Where a template's relative asset URLs point; left as written when absent. */
  readonly assetBase?: string;
  /** The files a `<script setup>` may read imported types from: below `root`, nothing hidden, module source only. */
  readonly types: { readonly root: string; readonly modulesOnly: boolean };
  /** Pre-verified imported type files read by the parent so the child never needs read permission on workspace root. */
  readonly typeSources?: Readonly<Record<string, string>>;
  /** Realpath mapping for pre-verified type files. */
  readonly typeRealpaths?: Readonly<Record<string, string>>;
};

/** The compiled module, or the problems that stop it. */
export type Compiled =
  | {
      readonly ok: true;
      readonly code: string;
      readonly typed: boolean;
      /** The files of imported types it read. */
      readonly deps: readonly string[];
    }
  | { readonly ok: false; readonly problems: readonly Problem[] };

const moduleExtensions = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".vue",
]);

/** A types file, read here: far above any hand-written one. */
const maxTypesBytes = 8 * 1024 * 1024;

/** The position under the first caret of a code frame the compiler wrote into a message (`3  |  code` then `|  ^`). */
function framePosition(message: string): Position | undefined {
  const lines = message.split("\n");
  for (let at = 1; at < lines.length; at += 1) {
    const code = /^\s*(\d+)\s*\|  ?/.exec(lines[at - 1] ?? "");
    const caret = /^\s*\|  ?( *)\^/.exec(lines[at] ?? "");
    if (code !== null && caret !== null) {
      return { line: Number(code[1]), column: (caret[1] ?? "").length + 1 };
    }
  }
  return undefined;
}

/** A thrown compiler error: its first line without the compiler's tag and the parser's own position. */
function thrown(error: unknown): Problem {
  const message = error instanceof Error ? error.message : String(error);
  const first = (message.split("\n")[0] ?? "")
    .replace(/^\[@?vue\/compiler-sfc\]\s*/, "")
    .replace(/\s*\(\d+:\d+\)$/, "");
  const at = framePosition(message);
  return at === undefined ? { text: first } : { text: first, at };
}

/** A compiler error with a source location (the descriptor's and the template's are the file's own). */
function located(error: Sfc.CompilerError | SyntaxError | string): Problem {
  if (typeof error === "string") return { text: error };
  const start = "loc" in error ? error.loc.start : undefined;
  const text = error.message.replace(/\s*\(\d+:\d+\)(?=\.?$)/, ""); // the parser's position inside the expression
  return start === undefined ? { text } : { text, at: { line: start.line, column: start.column } };
}

/** Where a block's content starts. */
const startOf = (block: Sfc.SFCBlock): Position => ({
  line: block.loc.start.line,
  column: block.loc.start.column,
});

/** Where a block's opening tag starts. */
function tagOf(source: string, block: Sfc.SFCBlock): Position {
  const offset = source.lastIndexOf(`<${block.type}`, block.loc.start.offset);
  if (offset < 0) return startOf(block);
  const before = source.slice(0, offset).split("\n");
  return { line: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
}

/** What the file uses that is not compiled here, each a problem at its block. */
function unsupported(descriptor: Sfc.SFCDescriptor): Problem[] {
  const problems: Problem[] = [];
  const at = (block: Sfc.SFCBlock): Position => tagOf(descriptor.source, block);
  const blocks = [
    descriptor.template,
    descriptor.script,
    descriptor.scriptSetup,
    ...descriptor.styles,
  ];
  for (const block of blocks) {
    if (block?.src !== undefined) {
      const text = `<${block.type} src="${block.src}"> is not supported: write the block in the file`;
      problems.push({ text, at: at(block) });
    }
  }
  const template = descriptor.template;
  if (template?.lang !== undefined && template.lang !== "html") {
    const text = `<template lang="${template.lang}"> is not supported: write the template in HTML`;
    problems.push({ text, at: at(template) });
  }
  for (const script of [descriptor.script, descriptor.scriptSetup]) {
    if (script?.lang !== undefined && !["js", "ts"].includes(script.lang)) {
      const text = `<script lang="${script.lang}"> is not supported: use lang="ts" or plain JavaScript (no JSX)`;
      problems.push({ text, at: at(script) });
    }
  }
  for (const style of descriptor.styles) {
    if (style.lang !== undefined && style.lang !== "css") {
      problems.push({
        text: `<style lang="${style.lang}"> is not supported: write plain CSS`,
        at: at(style),
      });
    }
    if (style.module !== undefined && style.module !== false) {
      const text = "<style module> (CSS modules) is not supported: use <style> or <style scoped>";
      problems.push({ text, at: at(style) });
    }
  }
  for (const block of descriptor.customBlocks) {
    const text = `<${block.type}> blocks are not supported: a component holds <script>, <template> and <style> only`;
    problems.push({ text, at: at(block) });
  }
  return problems;
}

const realOf = (file: string): string | undefined => {
  try {
    return realpathSync(file);
  } catch {
    return undefined; // nothing there
  }
};

/** A regular file of at most `maxTypesBytes`, opened without blocking (a FIFO is no file); undefined otherwise. */
function readRegular(file: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const stats = fstatSync(fd);
    return stats.isFile() && stats.size <= maxTypesBytes ? readFileSync(fd, "utf8") : undefined;
  } catch {
    return undefined; // unreadable: no such types
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The file system a `<script setup>` reads imported types through: pre-verified parent snapshots or allowed paths. */
function typeFiles(
  request: CompileRequest,
  read: Set<string>,
): NonNullable<Sfc.SFCScriptCompileOptions["fs"]> {
  const { types, typeSources, typeRealpaths } = request;
  if (typeSources !== undefined) {
    const resolved = (file: string): string =>
      typeRealpaths !== undefined && Object.hasOwn(typeRealpaths, file)
        ? (typeRealpaths[file] ?? file)
        : file;
    return {
      fileExists: (file) =>
        Object.hasOwn(typeSources, file) || Object.hasOwn(typeSources, resolved(file)),
      readFile: (file) => {
        const direct = Object.hasOwn(typeSources, file) ? typeSources[file] : undefined;
        const target = resolved(file);
        const text =
          direct ?? (Object.hasOwn(typeSources, target) ? typeSources[target] : undefined);
        if (text !== undefined) read.add(target);
        return text;
      },
      realpath: resolved,
    };
  }
  const allowed = (file: string): boolean => {
    const real = realOf(file);
    if (real?.startsWith(`${types.root}${sep}`) !== true) return false;
    const hidden = relative(types.root, real)
      .split(sep)
      .some((segment) => segment.startsWith("."));
    return !hidden && (!types.modulesOnly || moduleExtensions.has(extname(real).toLowerCase()));
  };
  return {
    fileExists: (file) => allowed(file) && readRegular(file) !== undefined,
    readFile: (file) => {
      if (!allowed(file)) return undefined;
      read.add(file);
      return readRegular(file);
    },
    realpath: (file) => realOf(file) ?? file,
  };
}

/** The script blocks as one `const _sfc_main`, or an empty component when there is none. */
function scriptOf(
  compiler: Compiler,
  descriptor: Sfc.SFCDescriptor,
  id: string,
  request: CompileRequest,
) {
  if (descriptor.script === null && descriptor.scriptSetup === null) {
    const deps: readonly string[] = [];
    return { code: "const _sfc_main = {};", bindings: undefined, deps };
  }
  const read = new Set<string>();
  try {
    const script = compiler.compileScript(descriptor, {
      id,
      isProd: false,
      sourceMap: false,
      inlineTemplate: false,
      genDefaultAs: "_sfc_main",
      fs: typeFiles(request, read),
    });
    return { code: script.content, bindings: script.bindings, deps: script.deps ?? [] };
  } finally {
    // the compiler keeps what it read of each types file by name: the next compile reads an edited one again
    for (const file of read) compiler.invalidateTypeCache(file);
  }
}

/** The style element's script: one element per component, its text replaced, so a module loaded again adds none. */
const injection = (id: string, css: string): string => `if (typeof document !== "undefined") {
  const css = ${JSON.stringify(css)};
  let style = document.head.querySelector('style[data-nimbo-vue="${id}"]');
  if (style === null) {
    style = document.createElement("style");
    style.setAttribute("data-nimbo-vue", "${id}");
    document.head.append(style);
  }
  if (style.textContent !== css) style.textContent = css;
}`;

const numberIn = (value: object, key: string): number | undefined => {
  const found: unknown = Reflect.get(value, key);
  return typeof found === "number" ? found : undefined;
};

/** PostCSS's syntax error, whose line and column count from the style's content, at its place in the file. */
function styleProblem(error: Error, style: Sfc.SFCStyleBlock): Problem {
  const start = startOf(style);
  const line = numberIn(error, "line");
  const column = numberIn(error, "column") ?? 1;
  const reason: unknown = Reflect.get(error, "reason");
  const text = typeof reason === "string" ? reason : error.message;
  if (line === undefined) return { text, at: start };
  return {
    text,
    at: { line: start.line + line - 1, column: line === 1 ? start.column + column - 1 : column },
  };
}

/** Compiles the component of the request. */
function compile(compiler: Compiler, request: CompileRequest): Compiled {
  const { descriptor, errors } = compiler.parse(request.text, {
    filename: request.path,
    sourceMap: false,
  });
  if (errors.length > 0) return { ok: false, problems: errors.map(located) };
  const blocked = unsupported(descriptor);
  if (blocked.length > 0) return { ok: false, problems: blocked };
  const id = createHash("sha256").update(request.name).digest("hex").slice(0, 8);
  const scoped = descriptor.styles.some((style) => style.scoped === true);
  const typed = [descriptor.script, descriptor.scriptSetup].some((block) => block?.lang === "ts");
  let script: ReturnType<typeof scriptOf>;
  try {
    script = scriptOf(compiler, descriptor, id, request);
  } catch (error) {
    return { ok: false, problems: [thrown(error)] };
  }
  const parts = [script.code];
  if (descriptor.template !== null) {
    const template = compiler.compileTemplate({
      source: descriptor.template.content,
      ...(descriptor.template.ast === undefined ? {} : { ast: descriptor.template.ast }),
      filename: request.path,
      id,
      scoped,
      slotted: descriptor.slotted,
      isProd: false,
      transformAssetUrls:
        request.assetBase === undefined
          ? false
          : { base: request.assetBase, includeAbsolute: false },
      compilerOptions: {
        ...(script.bindings === undefined ? {} : { bindingMetadata: script.bindings }),
        ...(typed ? { expressionPlugins: ["typescript" as const] } : {}),
      },
    });
    if (template.errors.length > 0) return { ok: false, problems: template.errors.map(located) };
    parts.push(
      template.code.replace(/\bexport function render\(/, "function _sfc_render("),
      "_sfc_main.render = _sfc_render;",
    );
  }
  if (scoped) parts.push(`_sfc_main.__scopeId = "data-v-${id}";`);
  parts.push(`_sfc_main.__file = ${JSON.stringify(request.name)};`);
  const css: string[] = [];
  for (const style of descriptor.styles) {
    const made = compiler.compileStyle({
      source: style.content,
      filename: request.path,
      id: `data-v-${id}`,
      scoped: style.scoped === true,
      isProd: false,
      trim: true,
    });
    const [error] = made.errors;
    if (error !== undefined) return { ok: false, problems: [styleProblem(error, style)] };
    css.push(made.code);
  }
  if (css.length > 0) parts.push(injection(id, css.join("\n")));
  parts.push("export default _sfc_main;");
  return { ok: true, code: parts.join("\n"), typed, deps: script.deps };
}

const isCompiler = (value: unknown): value is Compiler =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "parse") === "function" &&
  typeof Reflect.get(value, "compileScript") === "function";

/** The child's loop: the compiler from argv, then one answer per request, the compiler's own failure as a problem. */
function serve(): void {
  const send = process.send?.bind(process);
  if (send === undefined) return;
  const path = process.argv[2] ?? "";
  const compiler: unknown = createRequire(path)(path);
  if (!isCompiler(compiler)) throw new Error(`${path} is no Vue compiler`);
  process.on("message", (message: CompileRequest) => {
    let compiled: Compiled;
    try {
      compiled = compile(compiler, message);
    } catch (error) {
      compiled = { ok: false, problems: [thrown(error)] };
    }
    send({ id: message.id, compiled });
  });
}

if (import.meta.main) serve();
