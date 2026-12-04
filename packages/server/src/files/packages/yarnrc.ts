// Yarn berry's configuration, for what packages.search and node.versions need when the workspace's package manager
// is yarn: the workspace's .yarnrc.yml over the user's ~/.yarnrc.yml, read as the small part of YAML these keys use.
// Top-level `key: value` lines (a plain, single- or double-quoted scalar, a `#` comment after it) and the two-level maps
// npmRegistries and npmScopes; anything else (lists, anchors, flow collections, other maps) is passed over, never an
// error. `${NAME}`, `${NAME:-default}` and `${NAME-default}` in a value are replaced from the environment. Written here
// rather than taken from a YAML library: no new dependency for a dozen keys, and nothing of the file is ever evaluated.
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { readRegularFile } from "../regularFile.js";

type Env = Readonly<Record<string, string | undefined>>;

/** The credentials a registry entry, a scope or the file itself holds. */
export type YarnCredentials = {
  readonly npmAuthToken?: string;
  readonly npmAuthIdent?: string;
};

export type YarnFile = {
  /** The top-level keys with a scalar value. */
  readonly values: ReadonlyMap<string, string>;
  /** npmRegistries: a registry's address (as written) and what it holds. */
  readonly registries: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** npmScopes: a scope's name (without @) and what it holds. */
  readonly scopes: ReadonlyMap<string, ReadonlyMap<string, string>>;
};

/** `text` with `${NAME}`, `${NAME:-default}` and `${NAME-default}` replaced; an unset name with no default is empty. */
export function envReplace(text: string, env: Env): string {
  return text.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?-)([^}]*))?\}/gu,
    (_whole, name: string, mode: string | undefined, fallback: string | undefined) => {
      const value = env[name];
      if (mode === ":-") return value === undefined || value === "" ? (fallback ?? "") : value;
      if (mode === "-") return value ?? fallback ?? "";
      return value ?? "";
    },
  );
}

/** A scalar and what follows it: a double-quoted one as JSON reads it, a single-quoted one with '' for ', a plain one
 * up to a ` #` comment. Undefined for a flow collection, an anchor, an alias, a tag or a block scalar. */
function scalarOf(text: string): { readonly value: string; readonly rest: string } | undefined {
  if (text.startsWith('"')) {
    const end = /^"(?:[^"\\]|\\.)*"/u.exec(text)?.[0];
    if (end === undefined) return undefined;
    try {
      const value: unknown = JSON.parse(end);
      return typeof value === "string" ? { value, rest: text.slice(end.length) } : undefined;
    } catch {
      return undefined;
    }
  }
  if (text.startsWith("'")) {
    const end = /^'(?:[^']|'')*'/u.exec(text)?.[0];
    if (end === undefined) return undefined;
    return { value: end.slice(1, -1).replaceAll("''", "'"), rest: text.slice(end.length) };
  }
  if (/^[[{&*!|>%@`]/u.test(text)) return undefined;
  const value = text.replace(/(?:^|\s+)#.*$/u, "").trim();
  return { value, rest: "" };
}

type Line = { readonly indent: number; readonly key: string; readonly value: string | undefined };

/** A `key: value` or `key:` line; undefined for a blank line, a comment or anything else. */
function lineOf(raw: string): Line | undefined {
  const text = raw.trimStart();
  if (text === "" || text.startsWith("#") || raw.startsWith("\t")) return undefined;
  const indent = raw.length - text.length;
  let key: string;
  let after: string;
  if (text.startsWith('"') || text.startsWith("'")) {
    const quoted = scalarOf(text);
    if (quoted === undefined || !/^\s*:(?:\s|$)/u.test(quoted.rest)) return undefined;
    key = quoted.value;
    after = quoted.rest.replace(/^\s*:/u, "");
  } else {
    const plain = /^([^\s#'"][^#]*?):(?=\s|$)/u.exec(text);
    if (plain?.[1] === undefined) return undefined;
    key = plain[1].trim();
    after = text.slice(plain[0].length);
  }
  const rest = after.trim();
  if (rest === "" || rest.startsWith("#")) return { indent, key, value: undefined };
  const scalar = scalarOf(rest);
  return scalar === undefined ? undefined : { indent, key, value: scalar.value };
}

const maps = new Set(["npmRegistries", "npmScopes"]);

/** The settings of a .yarnrc.yml's text. */
export function parseYarnrc(text: string, env: Env): YarnFile {
  const values = new Map<string, string>();
  const nested = {
    npmRegistries: new Map<string, Map<string, string>>(),
    npmScopes: new Map<string, Map<string, string>>(),
  };
  let block: Map<string, Map<string, string>> | undefined;
  let entryIndent: number | undefined;
  let entry: Map<string, string> | undefined;
  for (const raw of text.split(/\r?\n/u)) {
    const line = lineOf(raw);
    if (line === undefined) continue;
    if (line.indent === 0) {
      entry = undefined;
      entryIndent = undefined;
      block = undefined;
      if (line.value !== undefined) values.set(line.key, envReplace(line.value, env));
      else if (maps.has(line.key))
        block = line.key === "npmScopes" ? nested.npmScopes : nested.npmRegistries;
      continue;
    }
    if (block === undefined) continue;
    entryIndent ??= line.indent;
    if (line.indent === entryIndent) {
      entry = line.value === undefined ? new Map() : undefined;
      if (entry !== undefined) block.set(line.key, entry);
    } else if (line.indent > entryIndent && entry !== undefined && line.value !== undefined)
      entry.set(line.key, envReplace(line.value, env));
  }
  return { values, registries: nested.npmRegistries, scopes: nested.npmScopes };
}

/** A registry's address as yarn matches it: `//host[:port]/path`, without a trailing slash; undefined when it is no
 * http or https address. */
export function registryKey(address: string): string | undefined {
  const text = address.trim();
  const url = text.startsWith("//") ? `https:${text}` : text;
  if (!URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
  return `//${parsed.host}${parsed.pathname}`.replace(/\/+$/u, "");
}

export type YarnConfig = {
  /** A top-level value, the workspace's file before the user's. */
  readonly get: (key: string) => string | undefined;
  /** A path a top-level key names, read from the folder of the file that set it. */
  readonly path: (key: string) => string | undefined;
  /** The registries that hold credentials, by registryKey, the workspace's file before the user's. */
  readonly credentials: ReadonlyMap<string, YarnCredentials>;
  readonly env: Env;
};

const credentialsOf = (entry: ReadonlyMap<string, string>): YarnCredentials => {
  const token = entry.get("npmAuthToken");
  const ident = entry.get("npmAuthIdent");
  return {
    ...(token === undefined || token === "" ? {} : { npmAuthToken: token }),
    ...(ident === undefined || ident === "" ? {} : { npmAuthIdent: ident }),
  };
};

const defaultRegistry = "https://registry.yarnpkg.com";

/** The credentials each registry gets from `files` (first wins): its npmRegistries entry, a scope naming it as its
 * npmRegistryServer, and the top-level ones for the file's own npmRegistryServer (yarn's registry when it names none). */
function credentialsFrom(files: readonly YarnFile[]): Map<string, YarnCredentials> {
  const found = new Map<string, YarnCredentials>();
  const add = (address: string | undefined, credentials: YarnCredentials) => {
    const key = address === undefined ? undefined : registryKey(address);
    if (key === undefined || Object.keys(credentials).length === 0 || found.has(key)) return;
    found.set(key, credentials);
  };
  for (const file of files)
    for (const [address, entry] of file.registries) add(address, credentialsOf(entry));
  for (const file of files)
    for (const scope of file.scopes.values())
      add(scope.get("npmRegistryServer"), credentialsOf(scope));
  for (const file of files)
    add(file.values.get("npmRegistryServer") ?? defaultRegistry, credentialsOf(file.values));
  return found;
}

async function fileAt(path: string, env: Env): Promise<YarnFile | undefined> {
  const read = await readRegularFile(path, 256 * 1024);
  return read.kind === "read" ? parseYarnrc(read.text, env) : undefined;
}

/** The yarn configuration of the workspace at `root`; undefined when neither it nor the user has a .yarnrc.yml. */
export async function yarnConfig(where: {
  readonly root: string;
  readonly env?: Env;
  readonly home?: string;
}): Promise<YarnConfig | undefined> {
  const env = where.env ?? process.env;
  const home = where.home ?? homedir();
  const paths = [join(where.root, ".yarnrc.yml"), join(home, ".yarnrc.yml")];
  const read = await Promise.all(paths.map((path) => fileAt(path, env)));
  const files = read.flatMap((file, at) =>
    file === undefined ? [] : [{ file, dir: dirname(paths[at] ?? "") }],
  );
  if (files.length === 0) return undefined;
  const owner = (key: string) => files.find(({ file }) => file.values.has(key));
  return {
    get: (key) => owner(key)?.file.values.get(key),
    path: (key) => {
      const found = owner(key);
      const value = found?.file.values.get(key);
      if (found === undefined || value === undefined || value === "") return undefined;
      if (value.startsWith("~/")) return join(home, value.slice(2));
      return isAbsolute(value) ? value : resolve(found.dir, value);
    },
    credentials: credentialsFrom(files.map(({ file }) => file)),
    env,
  };
}
