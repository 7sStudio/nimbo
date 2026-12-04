// What the workspace asks of Node: its root's .nvmrc, else its .node-version (the spec as written), and the root
// package.json's engines.node as a weaker hint, shown and never followed. Read as untrusted files: regular files only,
// small, never through a FIFO. Also the LTS lines nvm's own aliases name ($NVM_DIR/alias/lts/<name>), so `lts/<name>`
// matches lines newer than the ones known here.
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { readRegularFile } from "../regularFile.js";
import type { LtsLines, VersionSpec } from "./versionSpec.js";
import { parseSpec, parseVersion, specText } from "./versionSpec.js";

export type WantedFile = ".nvmrc" | ".node-version";

export type Wanted = {
  readonly file: WantedFile;
  /** As written: `22`, `v22.3.0`, `lts/jod`. */
  readonly spec: string;
  /** Undefined when nvm would not read it as a version. */
  readonly parsed: VersionSpec | undefined;
};

export type WorkspaceNode = {
  readonly wanted: Wanted | null;
  readonly engines: string | null;
  /** What the files were when read (each one's text), so a change is seen without parsing again. */
  readonly stamp: string;
};

const wantedFiles: readonly WantedFile[] = [".nvmrc", ".node-version"];

async function textOf(path: string, maxBytes: number): Promise<string | undefined> {
  const read = await readRegularFile(path, maxBytes);
  return read.kind === "read" ? read.text : undefined;
}

/** engines.node of a package.json's text, one line of at most 100 characters; null when it has none. */
function enginesOf(text: string | undefined): string | null {
  if (text === undefined) return null;
  try {
    const json: unknown = JSON.parse(text);
    const engines: unknown =
      typeof json === "object" && json !== null ? Reflect.get(json, "engines") : undefined;
    const node: unknown =
      typeof engines === "object" && engines !== null ? Reflect.get(engines, "node") : undefined;
    if (typeof node !== "string") return null;
    const line = node.replace(/\s+/gu, " ").trim();
    return line === "" || line.length > 100 ? null : line;
  } catch {
    return null;
  }
}

/** The workspace's .nvmrc or .node-version (the first with a spec in it) and engines.node. */
export async function readWorkspaceNode(root: string): Promise<WorkspaceNode> {
  const [nvmrc, nodeVersion, manifest] = await Promise.all([
    textOf(join(root, ".nvmrc"), 4096),
    textOf(join(root, ".node-version"), 4096),
    textOf(join(root, "package.json"), 1024 * 1024),
  ]);
  const texts = [nvmrc, nodeVersion];
  const at = texts.findIndex((text) => text !== undefined && specText(text) !== undefined);
  const file = wantedFiles[at];
  const spec = specText(texts[at] ?? "");
  const wanted =
    file === undefined || spec === undefined ? null : { file, spec, parsed: parseSpec(spec) };
  return {
    wanted,
    engines: enginesOf(manifest),
    stamp: JSON.stringify([nvmrc ?? null, nodeVersion ?? null, enginesOf(manifest)]),
  };
}

/** The LTS lines nvm's aliases name: `alias/lts/<name>` holding a version like `v22.12.0`. */
export async function nvmLtsLines(nvmDir: string | undefined): Promise<LtsLines> {
  if (nvmDir === undefined) return new Map();
  const dir = join(nvmDir, "alias", "lts");
  const names = (await readdir(dir).catch((): string[] => [])).filter((name) =>
    /^[a-z]{2,20}$/u.test(name),
  );
  const lines = await Promise.all(
    names.map(async (name): Promise<[number, string] | undefined> => {
      const version = parseVersion((await textOf(join(dir, name), 256))?.trim() ?? "");
      return version === undefined ? undefined : [version.major, name];
    }),
  );
  return new Map(lines.filter((line) => line !== undefined));
}
