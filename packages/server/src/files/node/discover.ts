// The Node binaries of this machine, found without running a shell or a profile: the version folders of nvm
// ($NVM_DIR, ~/.nvm, $XDG_CONFIG_HOME/nvm), fnm ($FNM_DIR and its default places), volta ($VOLTA_HOME, ~/.volta), asdf
// ($ASDF_DATA_DIR, ~/.asdf), mise ($MISE_DATA_DIR, $XDG_DATA_HOME/mise), n ($N_PREFIX, /usr/local) and Homebrew's Cellar
// (node and node@NN), each folder of PATH, and the daemon's own Node; on Windows nvm-windows ($NVM_HOME, %APPDATA%\nvm)
// and %ProgramFiles%\nodejs. A candidate counts only when it is a regular executable file; links to the same file are
// one entry with every source that led to it. Its version comes from the folder it sits in when that folder is named by
// a version; only otherwise is the binary asked (`--version`, a few seconds at most, no shell). The version managers'
// shims (asdf, mise, volta) are left out: they are not Node, and the Nodes they run are found in their own folders.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, sep } from "node:path";

import type { NodeSource } from "@jsnb/core";

import type { Version } from "./versionSpec.js";
import { newestFirst, parseVersion } from "./versionSpec.js";

type Env = Readonly<Record<string, string | undefined>>;

export type FoundNode = Version & {
  /** The path it was first found at (a version manager's folder before PATH). */
  readonly path: string;
  /** The file every path of it leads to. */
  readonly real: string;
  readonly sources: readonly NodeSource[];
};

export type DiscoverWhere = {
  readonly env?: Env;
  readonly home?: string;
  readonly platform?: NodeJS.Platform;
  /** The daemon's own Node and its version. */
  readonly daemon?: { readonly path: string; readonly version: string };
  /** How long a binary may take to say its version. */
  readonly askTimeoutMs?: number;
  /** Homebrew's prefixes; by default $HOMEBREW_PREFIX and the places it installs to. */
  readonly homebrew?: readonly (string | undefined)[];
};

type Candidate = {
  readonly path: string;
  readonly source: NodeSource;
  /** The version its folder names, when it does. */
  readonly version?: Version;
};

const isWindows = (where: DiscoverWhere) => (where.platform ?? process.platform) === "win32";

const nonEmpty = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === "" ? undefined : value;

/** The version-named folders of `dir`, each with the binary at `binary` below it. */
async function versionFolders(
  dir: string,
  binary: readonly string[],
  source: NodeSource,
): Promise<Candidate[]> {
  const names = await readdir(dir).catch((): string[] => []);
  return names.flatMap((name) => {
    const version = parseVersion(name.replace(/_\d+$/u, "")); // Homebrew's revision: 22.3.0_1
    return version === undefined ? [] : [{ path: join(dir, name, ...binary), source, version }];
  });
}

/** The folders each version manager keeps its Nodes in, as `[dir, binary below a version folder, source]`. */
function managerFolders(where: DiscoverWhere): [string, string[], NodeSource][] {
  const env = where.env ?? process.env;
  const home = where.home ?? homedir();
  if (isWindows(where)) {
    const nvmHome =
      nonEmpty(env.NVM_HOME) ?? join(env.APPDATA ?? join(home, "AppData", "Roaming"), "nvm");
    return [[nvmHome, ["node.exe"], "nvm-windows"]];
  }
  const xdgConfig = nonEmpty(env.XDG_CONFIG_HOME) ?? join(home, ".config");
  const xdgData = nonEmpty(env.XDG_DATA_HOME) ?? join(home, ".local", "share");
  const bin = ["bin", "node"];
  const nvm = nonEmpty(env.NVM_DIR);
  const fnm = nonEmpty(env.FNM_DIR);
  const n = nonEmpty(env.N_PREFIX) ?? "/usr/local";
  return [
    ...(nvm === undefined ? [join(home, ".nvm"), join(xdgConfig, "nvm")] : [nvm]).map(
      (dir): [string, string[], NodeSource] => [join(dir, "versions", "node"), bin, "nvm"],
    ),
    ...(fnm === undefined
      ? [
          join(xdgData, "fnm"),
          join(home, "Library", "Application Support", "fnm"),
          join(home, ".fnm"),
        ]
      : [fnm]
    ).map((dir): [string, string[], NodeSource] => [
      join(dir, "node-versions"),
      ["installation", ...bin],
      "fnm",
    ]),
    [
      join(nonEmpty(env.VOLTA_HOME) ?? join(home, ".volta"), "tools", "image", "node"),
      bin,
      "volta",
    ],
    [join(nonEmpty(env.ASDF_DATA_DIR) ?? join(home, ".asdf"), "installs", "nodejs"), bin, "asdf"],
    [join(nonEmpty(env.MISE_DATA_DIR) ?? join(xdgData, "mise"), "installs", "node"), bin, "mise"],
    [join(n, "n", "versions", "node"), bin, "n"],
  ];
}

/** Homebrew's formula folders of Node (`Cellar/node`, `Cellar/node@22`) under each prefix it may use. */
async function homebrewFolders(where: DiscoverWhere): Promise<Candidate[]> {
  if (isWindows(where)) return [];
  const env = where.env ?? process.env;
  const prefixes = where.homebrew ?? [
    nonEmpty(env.HOMEBREW_PREFIX),
    "/opt/homebrew",
    "/usr/local",
    "/home/linuxbrew/.linuxbrew",
  ];
  const cellars = [...new Set(prefixes.filter((dir) => dir !== undefined))].map((prefix) =>
    join(prefix, "Cellar"),
  );
  const formulas = await Promise.all(
    cellars.map(async (cellar) =>
      (await readdir(cellar).catch((): string[] => []))
        .filter((name) => /^node(?:@\d{1,3})?$/u.test(name))
        .map((name) => join(cellar, name)),
    ),
  );
  const found = await Promise.all(
    formulas.flat().map((dir) => versionFolders(dir, ["bin", "node"], "homebrew")),
  );
  return found.flat();
}

/** The layouts whose folder names the version: a link on PATH into a version manager's or Homebrew's folder. */
const layouts: readonly RegExp[] = [
  /[\\/]versions[\\/]node[\\/](v?\d+\.\d+\.\d+)[\\/]bin[\\/]node$/u,
  /[\\/]node-versions[\\/](v?\d+\.\d+\.\d+)[\\/]installation[\\/]bin[\\/]node$/u,
  /[\\/]tools[\\/]image[\\/]node[\\/](\d+\.\d+\.\d+)[\\/]bin[\\/]node$/u,
  /[\\/]installs[\\/]node(?:js)?[\\/](\d+\.\d+\.\d+)[\\/]bin[\\/]node$/u,
  /[\\/]Cellar[\\/]node(?:@\d+)?[\\/](\d+\.\d+\.\d+)(?:_\d+)?[\\/]bin[\\/]node$/u,
  /[\\/]nvm[\\/](v\d+\.\d+\.\d+)[\\/]node\.exe$/iu,
];

/** The version a known layout gives a binary's real path, else undefined. */
export function versionOfLayout(real: string): Version | undefined {
  for (const layout of layouts) {
    const named = layout.exec(real)?.[1];
    if (named !== undefined) return parseVersion(named);
  }
  return undefined;
}

/** A path a version manager's shim lives at, which runs whatever Node the manager picks. */
const shim = /[\\/](?:\.asdf[\\/]shims|mise[\\/]shims|\.volta[\\/]bin|\.nodenv[\\/]shims)[\\/]/u;

/** The PATH folders' Node binaries, and Windows' standard install. */
function pathCandidates(where: DiscoverWhere): Candidate[] {
  const env = where.env ?? process.env;
  const windows = isWindows(where);
  const name = windows ? "node.exe" : "node";
  const path = (windows ? (env.Path ?? env.PATH) : env.PATH) ?? "";
  const listed = path
    .split(windows ? ";" : delimiter)
    .filter((dir) => dir.trim() !== "" && !shim.test(`${dir}${sep}`))
    .map((dir): Candidate => ({ path: join(dir, name), source: "path" }));
  const programFiles = nonEmpty(env.ProgramFiles);
  return windows && programFiles !== undefined
    ? [...listed, { path: join(programFiles, "nodejs", name), source: "program-files" }]
    : listed;
}

/** The real path of `path` when it is a regular file this process may execute; undefined otherwise. */
async function executable(path: string, windows: boolean): Promise<string | undefined> {
  const stats = await stat(path).catch(() => undefined);
  if (stats?.isFile() !== true) return undefined;
  if (
    !windows &&
    (await access(path, constants.X_OK).then(
      () => false,
      () => true,
    ))
  )
    return undefined;
  return realpath(path).catch(() => undefined);
}

/** What `--version` prints, read as a Node version; undefined when it is no Node or does not answer in time. */
function askVersion(path: string, timeoutMs: number): Promise<Version | undefined> {
  return new Promise((resolve) => {
    try {
      execFile(
        path,
        ["--version"],
        { timeout: timeoutMs, maxBuffer: 4096, windowsHide: true, env: { PATH: process.env.PATH } },
        (error, stdout) => {
          resolve(error ? undefined : parseVersion(stdout.trim()));
        },
      );
    } catch {
      resolve(undefined);
    }
  });
}

type Entry = { first: Candidate; version: Version | undefined; sources: NodeSource[] };

/** Every Node binary of the machine, newest first; each file once, with every source that led to it. */
export async function discoverNodes(where: DiscoverWhere = {}): Promise<readonly FoundNode[]> {
  const windows = isWindows(where);
  const daemon = where.daemon ?? { path: process.execPath, version: process.versions.node };
  const folders = await Promise.all([
    ...managerFolders(where).map(([dir, binary, source]) => versionFolders(dir, binary, source)),
    homebrewFolders(where),
  ]);
  const daemonVersion = parseVersion(daemon.version);
  const candidates: Candidate[] = [
    ...folders.flat(),
    ...pathCandidates(where),
    { path: daemon.path, source: "daemon", ...(daemonVersion ? { version: daemonVersion } : {}) },
  ];
  const reals = await Promise.all(candidates.map((each) => executable(each.path, windows)));
  const byReal = new Map<string, Entry>();
  candidates.forEach((candidate, at) => {
    const real = reals[at];
    if (real === undefined) return;
    const entry = byReal.get(real);
    if (entry === undefined)
      byReal.set(real, {
        first: candidate,
        version: candidate.version ?? versionOfLayout(real),
        sources: [candidate.source],
      });
    else {
      if (!entry.sources.includes(candidate.source)) entry.sources.push(candidate.source);
      entry.version ??= candidate.version;
    }
  });
  const timeoutMs = where.askTimeoutMs ?? 3000;
  const found = await Promise.all(
    [...byReal].map(async ([real, entry]): Promise<FoundNode | undefined> => {
      const version = entry.version ?? (await askVersion(real, timeoutMs));
      return version === undefined
        ? undefined
        : { ...version, path: entry.first.path, real, sources: entry.sources };
    }),
  );
  return found
    .filter((each): each is FoundNode => each !== undefined)
    .sort((a, b) => newestFirst(a, b) || a.path.localeCompare(b.path));
}
