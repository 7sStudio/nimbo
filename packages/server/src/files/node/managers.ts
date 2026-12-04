// The version managers node.install can run, found without a shell: nvm by its nvm.sh ($NVM_DIR, ~/.nvm,
// $XDG_CONFIG_HOME/nvm, Homebrew's opt/nvm), fnm, mise and asdf by their binaries on PATH or in their usual places.
// nvm is a shell function: it runs in a non-interactive bash (else zsh, else sh) that skips every profile and rc file,
// sources nvm.sh and runs `nvm install "$1"`, the version given as that argument, never written into the script. Every
// manager runs with a minimal environment: the home, PATH, the locale, the temporary folder, the proxy and certificate
// variables, the mirror, and the manager's own folders; nothing of the npm configuration (nvm refuses a prefix). nvm
// first; fnm, mise or asdf only when it is the one manager found. volta is left out: its install makes the version the
// user's default.
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import type { NodeManager } from "@jsnb/core";

type Env = Readonly<Record<string, string | undefined>>;

export type ManagersWhere = {
  readonly env?: Env;
  readonly home?: string;
  readonly platform?: NodeJS.Platform;
  /** Homebrew's prefixes, where its nvm, fnm, mise and asdf live; /opt/homebrew and /usr/local by default. */
  readonly homebrew?: readonly (string | undefined)[];
};

export type Installer =
  | {
      readonly manager: "nvm";
      readonly dir: string;
      readonly script: string;
      readonly shell: string;
    }
  | { readonly manager: Exclude<NodeManager, "nvm">; readonly command: string };

export type InstallerFound =
  | { readonly kind: "found"; readonly installer: Installer }
  | { readonly kind: "missing"; readonly reason: string };

const nonEmpty = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === "" ? undefined : value;

const isFile = async (path: string): Promise<boolean> =>
  (await stat(path).catch(() => undefined))?.isFile() === true;

const isExecutable = async (path: string): Promise<boolean> =>
  (await isFile(path)) &&
  (await access(path, constants.X_OK).then(
    () => true,
    () => false,
  ));

/** The first of `paths` that is an executable file. */
async function firstExecutable(paths: readonly string[]): Promise<string | undefined> {
  for (const path of paths) if (await isExecutable(path)) return path;
  return undefined;
}

/** `name` in each folder of PATH. */
const onPath = (env: Env, name: string): string[] =>
  (env.PATH ?? "")
    .split(delimiter)
    .filter((dir) => dir.trim() !== "")
    .map((dir) => join(dir, name));

/** nvm's folder and script: $NVM_DIR when it holds nvm.sh, else the places nvm and Homebrew install it. */
async function nvmOf(
  env: Env,
  home: string,
  prefixes: readonly string[],
): Promise<{ dir: string; script: string } | undefined> {
  const named = nonEmpty(env.NVM_DIR);
  if (named !== undefined)
    return (await isFile(join(named, "nvm.sh")))
      ? { dir: named, script: join(named, "nvm.sh") }
      : undefined;
  const xdg = nonEmpty(env.XDG_CONFIG_HOME) ?? join(home, ".config");
  for (const dir of [join(home, ".nvm"), join(xdg, "nvm")])
    if (await isFile(join(dir, "nvm.sh"))) return { dir, script: join(dir, "nvm.sh") };
  for (const prefix of prefixes) {
    const script = join(prefix, "opt", "nvm", "nvm.sh");
    if (await isFile(script)) return { dir: join(home, ".nvm"), script };
  }
  return undefined;
}

/** The manager node.install runs on this machine, or why there is none. */
export async function findInstaller(where: ManagersWhere = {}): Promise<InstallerFound> {
  const env = where.env ?? process.env;
  const home = where.home ?? homedir();
  if ((where.platform ?? process.platform) === "win32")
    return { kind: "missing", reason: "nvm not found" };
  const prefixes = (where.homebrew ?? ["/opt/homebrew", "/usr/local"]).filter(
    (prefix): prefix is string => prefix !== undefined,
  );
  const brewed = (name: string) => prefixes.map((prefix) => join(prefix, "bin", name));
  const nvm = await nvmOf(env, home, prefixes);
  if (nvm !== undefined) {
    const shell = await firstExecutable([
      "/bin/bash",
      ...onPath(env, "bash"),
      "/bin/zsh",
      "/bin/sh",
    ]);
    if (shell !== undefined) return { kind: "found", installer: { manager: "nvm", ...nvm, shell } };
  }
  const xdgData = nonEmpty(env.XDG_DATA_HOME) ?? join(home, ".local", "share");
  const places: readonly [Exclude<NodeManager, "nvm">, readonly string[]][] = [
    [
      "fnm",
      [
        ...onPath(env, "fnm"),
        join(xdgData, "fnm", "fnm"),
        join(home, ".fnm", "fnm"),
        ...brewed("fnm"),
      ],
    ],
    ["mise", [...onPath(env, "mise"), join(home, ".local", "bin", "mise"), ...brewed("mise")]],
    [
      "asdf",
      [
        ...onPath(env, "asdf"),
        join(nonEmpty(env.ASDF_DIR) ?? join(home, ".asdf"), "bin", "asdf"),
        ...brewed("asdf"),
      ],
    ],
  ];
  const found = (
    await Promise.all(
      places.map(async ([manager, paths]) => {
        const command = await firstExecutable(paths);
        return command === undefined ? undefined : { manager, command };
      }),
    )
  ).filter((each) => each !== undefined);
  const [only] = found;
  if (found.length === 1 && only !== undefined) return { kind: "found", installer: only };
  if (found.length > 1)
    return {
      kind: "missing",
      reason: `several managers (${found.map((each) => each.manager).join(", ")}), no nvm`,
    };
  return { kind: "missing", reason: "nvm not found" };
}

/** The variables a manager keeps from the daemon's environment: where it lives, the network's, the locale's. */
const kept = [
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "NODE_EXTRA_CA_CERTS",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "FNM_DIR",
  "MISE_DATA_DIR",
  "MISE_CONFIG_DIR",
  "ASDF_DIR",
  "ASDF_DATA_DIR",
  "ASDF_CONFIG_FILE",
] as const;

export type InstallRun = {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
};

/** The script nvm runs in: nvm.sh sourced without switching Node, then the install of the version given as $1. */
const nvmScript =
  'nimbo_version="$1"; \\. "$NIMBO_NVM_SCRIPT" --no-use && nvm install "$nimbo_version"';

/** The process that installs `version` (already checked against the strict pattern) with `installer`; `mirror` is
 * the distribution index's base when it is not nodejs.org's. */
export function installRun(
  installer: Installer,
  version: string,
  options: { readonly env?: Env; readonly mirror?: string } = {},
): InstallRun {
  const source = options.env ?? process.env;
  const env: Record<string, string> = { TERM: "dumb", NO_COLOR: "1" };
  for (const name of kept) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  const { mirror } = options;
  switch (installer.manager) {
    case "nvm":
      return {
        command: installer.shell,
        args: ["--noprofile", "--norc", "-c", nvmScript, "nimbo-nvm", version],
        env: {
          ...env,
          NVM_DIR: installer.dir,
          NIMBO_NVM_SCRIPT: installer.script,
          ...(mirror === undefined ? {} : { NVM_NODEJS_ORG_MIRROR: mirror }),
        },
      };
    case "fnm":
      return {
        command: installer.command,
        args: ["install", version],
        env: { ...env, ...(mirror === undefined ? {} : { FNM_NODE_DIST_MIRROR: mirror }) },
      };
    case "mise":
      return {
        command: installer.command,
        args: ["install", `node@${version.replace(/^v/u, "")}`],
        env: { ...env, ...(mirror === undefined ? {} : { MISE_NODE_MIRROR_URL: mirror }) },
      };
    case "asdf": {
      const plain = version.replace(/^v/u, "");
      const exact = /^\d+\.\d+\.\d+$/u.test(plain);
      return {
        command: installer.command,
        args: ["install", "nodejs", exact ? plain : `latest:${plain}`],
        env: { ...env, ...(mirror === undefined ? {} : { NODEJS_ORG_MIRROR: mirror }) },
      };
    }
  }
}
