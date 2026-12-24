// The product's name and version, the one source of truth for both. A release build stamps the
// version it builds, its commit and the public keys its releases are signed with into the built copy of this module,
// so the CLI, the daemon and the page all report what was shipped; a checkout reports the version below, no commit and
// no key. Kept free of imports: the release tools read this file directly.

/** The command and the product: what the launcher, the help and the installer call it. */
export const productName = "nimbo";

/** Its package on npm: the plain name belongs to an unrelated package there. */
export const productPackage = "@7sstudio/nimbo";

/** An Ed25519 public key a release may be signed with: its short id and its SubjectPublicKeyInfo DER in base64. */
export type SigningKey = { readonly id: string; readonly key: string };

/** What a release build stamps: the version, the release's short commit and its commit's time (both "" when this is
 * not one), and the signing keys. */
const stamped: {
  readonly version: string;
  readonly commit: string;
  readonly date: string;
  readonly keys: readonly SigningKey[];
} = {
  version: "0.9.3",
  commit: "",
  date: "",
  keys: [],
};

export const productVersion = stamped.version;

/** The release's short commit, "" when this is not a release build. */
export const productCommit = stamped.commit;

/** When the release's commit was made (ISO 8601), "" when this is not a release build. */
export const productDate = stamped.date;

/**
 * The keys a release must be signed with to be installed by this build, any one of them; none in a checkout or a build
 * made without keys, which then verifies nothing.
 */
export const productSigningKeys: readonly SigningKey[] = stamped.keys;

type Env = Readonly<Record<string, string | undefined>>;

const xdgDefaults = { XDG_CONFIG_HOME: ".config", XDG_DATA_HOME: ".local/share" } as const;

/**
 * An XDG base folder, the one rule for every XDG variable the product reads: its value when it is an absolute path,
 * else `<home>/<default>` (the XDG specification: an unset, empty or relative value is ignored).
 */
export function xdgDir(env: Env, variable: keyof typeof xdgDefaults, home: string): string {
  const value = env[variable] ?? "";
  return value.startsWith("/") ? value : `${home}/${xdgDefaults[variable]}`;
}

/** The user config folder: `%APPDATA%\nimbo` on Windows, else `$XDG_CONFIG_HOME/nimbo`. */
export function productConfigDir(env: Env, home: string, platform: string): string {
  if (platform === "win32") {
    const appData =
      env.APPDATA === undefined || env.APPDATA === "" ? `${home}\\AppData\\Roaming` : env.APPDATA;
    return `${appData}\\${productName}`;
  }
  return `${xdgDir(env, "XDG_CONFIG_HOME", home)}/${productName}`;
}

/**
 * The product's data folder on macOS and Linux: `$XDG_DATA_HOME/nimbo`, else `~/.local/share/nimbo`. The installed
 * versions and the on-demand DuckDB binding live there, outside any one version, so an upgrade keeps them.
 */
export function productDataDir(env: Env, home: string): string {
  return `${xdgDir(env, "XDG_DATA_HOME", home)}/${productName}`;
}

/** Where local history lives, outside every workspace: `%LOCALAPPDATA%\nimbo` on Windows, else the data folder. */
export function productHistoryDir(env: Env, home: string, platform: string): string {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA ?? "";
    return `${local === "" ? `${home}\\AppData\\Local` : local}\\${productName}\\history`;
  }
  return `${productDataDir(env, home)}/history`;
}
