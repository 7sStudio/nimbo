// The npm configuration as the package managers read it, for what packages.search needs: `npm_config_*` of the
// environment, then the workspace's .npmrc, then the user's (npm_config_userconfig, else ~/.npmrc). An .npmrc is read
// as npm's ini: `key = value` lines, `;` and `#` comments, quoted values, `key[]` lists, `${NAME}` and `${NAME?}`
// replaced from the environment in keys and values; the lines under a `[section]` are not npm's settings.
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { readRegularFile } from "../regularFile.js";

type Value = string | readonly string[];
type Env = Readonly<Record<string, string | undefined>>;

/** `text` with `${NAME}` replaced by the environment's NAME; unset, it stays as written, or is empty with `?`. A
 * backslash before the `$` keeps it as written. */
function envReplace(text: string, env: Env): string {
  return text.replace(
    /(?<!\\)(\\*)\$\{([^${}?]+)(\?)?\}/gu,
    (whole, escapes: string, name: string, optional: string | undefined) => {
      if (escapes.length % 2 === 1) return whole.slice((escapes.length + 1) / 2);
      const value = env[name] ?? (optional === "?" ? "" : `\${${name}}`);
      return `${escapes.slice(escapes.length / 2)}${value}`;
    },
  );
}

/** An ini value: a quoted one unquoted, else cut at the first `;` or `#` not escaped, trimmed. */
function iniValue(raw: string): string {
  const text = raw.trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === "string") return parsed;
    } catch {
      // ini keeps such a value without its quotes
    }
    return text.slice(1, -1);
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1);
  let value = "";
  let escaped = false;
  for (const char of text) {
    if (escaped) {
      value += ";#\\".includes(char) ? char : `\\${char}`;
      escaped = false;
    } else if (char === "\\") escaped = true;
    else if (char === ";" || char === "#") break;
    else value += char;
  }
  return (escaped ? `${value}\\` : value).trim();
}

/** The settings of an .npmrc's text. */
export function parseNpmrc(text: string, env: Env): ReadonlyMap<string, Value> {
  const values = new Map<string, Value>();
  let inSection = false;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === "" || line.startsWith(";") || line.startsWith("#")) continue;
    if (/^\[[^\]]*\]$/u.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection) continue;
    const equals = line.indexOf("=");
    const rawKey = iniValue(equals < 0 ? line : line.slice(0, equals));
    const value = equals < 0 ? "true" : envReplace(iniValue(line.slice(equals + 1)), env);
    const key = envReplace(rawKey, env);
    if (key.endsWith("[]")) {
      const name = key.slice(0, -2);
      const before = values.get(name);
      values.set(name, [...(typeof before === "object" ? before : []), value]);
    } else values.set(key, value);
  }
  return values;
}

/** The `npm_config_*` variables as npm names them: lower case with dashes, a `//` key kept as written. */
function envConfig(env: Env): ReadonlyMap<string, Value> {
  const values = new Map<string, Value>();
  for (const [name, value] of Object.entries(env)) {
    if (!/^npm_config_/iu.test(name) || value === undefined || value === "") continue;
    const key = name.slice("npm_config_".length);
    values.set(key.startsWith("//") ? key : key.replace(/(?!^)_/gu, "-").toLowerCase(), value);
  }
  return values;
}

async function npmrcAt(path: string, env: Env): Promise<ReadonlyMap<string, Value>> {
  const read = await readRegularFile(path, 256 * 1024);
  return read.kind === "read" ? parseNpmrc(read.text, env) : new Map();
}

export type NpmConfig = {
  /** The value of `key` in the first place that sets it: the environment, the workspace, the user. */
  readonly get: (key: string) => string | undefined;
  readonly list: (key: string) => readonly string[] | undefined;
  /** A path the configuration names, as the package manager reads it from the workspace: `~/` from the home. */
  readonly path: (value: string) => string;
  readonly env: Env;
};

export type NpmConfigWhere = {
  readonly root: string;
  readonly env?: Env;
  readonly home?: string;
};

/** The npm configuration of the workspace at `root`. */
export async function npmConfig(where: NpmConfigWhere): Promise<NpmConfig> {
  const env = where.env ?? process.env;
  const home = where.home ?? homedir();
  const named = env.npm_config_userconfig ?? env.NPM_CONFIG_USERCONFIG;
  const userFile =
    named === undefined || named === "" ? join(home, ".npmrc") : resolve(where.root, named);
  const layers = [
    envConfig(env),
    await npmrcAt(join(where.root, ".npmrc"), env),
    await npmrcAt(userFile, env),
  ];
  const first = (key: string): Value | undefined =>
    layers.find((layer) => layer.has(key))?.get(key);
  return {
    get: (key) => {
      const value = first(key);
      return typeof value === "string" ? value : value?.at(-1);
    },
    list: (key) => {
      const value = first(key);
      return value === undefined ? undefined : typeof value === "string" ? [value] : value;
    },
    path: (value) =>
      value.startsWith("~/")
        ? join(home, value.slice(2))
        : isAbsolute(value)
          ? value
          : resolve(where.root, value),
    env,
  };
}
