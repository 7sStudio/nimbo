// How packages.search reaches the npm registry, read from the npm configuration as the package manager reads it
// (npmrc.ts): the registry (the packages.searchRegistry setting, else `registry`, else registry.npmjs.org), the
// certificates to trust (`cafile`, `ca`, NODE_EXTRA_CA_CERTS and the system's store beside Node's own, `strict-ssl`),
// the proxy (`https-proxy`, `proxy` and `noproxy`, else HTTPS_PROXY, HTTP_PROXY and NO_PROXY in either case) and the
// credentials .npmrc holds for a URL: the `//host/path/:` keys nearest to it, walking up its path to its host as npm
// does, `_authToken` before `username` with `_password` before `_auth`. Credentials are looked up per request URL, so
// a registry .npmrc holds none for gets none, whichever registry the setting names. A yarn workspace with a
// .yarnrc.yml (its own or the user's) reads that in place of .npmrc, as yarn berry does, under the same rule.
import { getCACertificates } from "node:tls";

import { readRegularFile } from "../regularFile.js";
import type { NpmConfigWhere } from "./npmrc.js";
import { npmConfig } from "./npmrc.js";
import type { YarnConfig } from "./yarnrc.js";
import { registryKey, yarnConfig } from "./yarnrc.js";

const publicRegistry = "https://registry.npmjs.org";

/** The registry an address names, or undefined when it is no http or https address: its origin and path only. */
function registryOf(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = value.trim().replace(/^["']|["']$/gu, "");
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  return `${url.origin}${url.pathname}`.replace(/\/+$/u, "");
}

export type RegistryAccess = {
  /** The registry's origin and path, without a trailing slash. */
  readonly registry: string;
  /** The Authorization header .npmrc gives `url`, or undefined. */
  readonly authorization: (url: URL) => string | undefined;
  /** Certificates trusted beside Node's own and the system's (`cafile`, `ca`, NODE_EXTRA_CA_CERTS). */
  readonly ca: readonly string[];
  readonly strictSsl: boolean;
  /** The proxy `url` goes through, or undefined. */
  readonly proxy: (url: URL) => URL | undefined;
};

let systemCertificates: readonly string[] | undefined;

/** Node's own roots, NODE_EXTRA_CA_CERTS as Node loaded it, and the operating system's trust store, read once. */
export function trustedByDefault(): readonly string[] {
  if (systemCertificates === undefined) {
    let system: readonly string[] = [];
    try {
      system = getCACertificates("system");
    } catch {
      // a system store that cannot be read leaves Node's own roots
    }
    systemCertificates = [...new Set([...getCACertificates("default"), ...system])];
  }
  return systemCertificates;
}

/** The first value set: neither empty, nor null nor false as npm writes them. */
const firstSet = (...values: readonly (string | undefined)[]): string | undefined =>
  values.find(
    (value) => value !== undefined && value !== "" && value !== "null" && value !== "false",
  );

/** Whether `url`'s host is one `noProxy` lists (`*`, a host, `.domain`, `*.domain`, with an optional port). */
export function bypassesProxy(url: URL, noProxy: string | undefined): boolean {
  if (noProxy === undefined) return false;
  const host = url.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return noProxy
    .split(/[,\s]+/u)
    .filter((entry) => entry !== "")
    .some((entry) => {
      if (entry === "*") return true;
      const [, name = "", wanted] = /^(.*?)(?::(\d+))?$/u.exec(entry.toLowerCase()) ?? [];
      const domain = name.replace(/^\*?\./u, "").replace(/^\[|\]$/gu, "");
      if (domain === "" || (wanted !== undefined && wanted !== port)) return false;
      return host === domain || host.endsWith(`.${domain}`);
    });
}

/** The credentials of the `//host/path/:` keys nearest to `url`, as an Authorization header. */
function authorizationOf(get: (key: string) => string | undefined, url: URL): string | undefined {
  let key = `//${url.host}${url.pathname}`;
  while (key.length > 2) {
    const token = get(`${key}:_authToken`);
    if (token !== undefined && token !== "") return `Bearer ${token}`;
    const username = get(`${key}:username`);
    const password = get(`${key}:_password`);
    if (username !== undefined && password !== undefined && password !== "") {
      const plain = Buffer.from(password, "base64").toString("utf8");
      return `Basic ${Buffer.from(`${username}:${plain}`).toString("base64")}`;
    }
    const auth = get(`${key}:_auth`);
    if (auth !== undefined && auth !== "") return `Basic ${auth}`;
    key = key.replace(/(?:[^/]+|\/)$/u, "");
  }
  return undefined;
}

/** The certificates of a PEM file, none when it is no regular file of at most 8 MiB. */
async function pemFile(path: string): Promise<readonly string[]> {
  const read = await readRegularFile(path, 8 * 1024 * 1024);
  if (read.kind !== "read") return [];
  return read.text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu) ?? [];
}

export type RegistryWhere = NpmConfigWhere & {
  /** The packages.searchRegistry setting: null follows the configuration. */
  readonly setting?: string | null;
  /** The workspace's package manager: yarn reads .yarnrc.yml when there is one, in place of .npmrc. */
  readonly manager?: string;
};

/** The proxy `url` goes through, of the address the configuration gives for its protocol, unless noProxy names it. */
function proxyFor(
  url: URL,
  proxies: { readonly "https:": string | undefined; readonly "http:": string | undefined },
  noProxy: string | undefined,
): URL | undefined {
  const proxy = url.protocol === "https:" ? proxies["https:"] : proxies["http:"];
  if (proxy === undefined || bypassesProxy(url, noProxy)) return undefined;
  const named = /^[a-z][a-z0-9+.-]*:\/\//iu.test(proxy) ? proxy : `http://${proxy}`;
  return URL.canParse(named) ? new URL(named) : undefined;
}

/** The Authorization header yarn's configuration gives `url`: the credentials of the registry it lies under, the
 * nearest one first. An npmAuthIdent of `user:password` is encoded, one without a colon is taken as encoded. */
function yarnAuthorization(yarn: YarnConfig, url: URL): string | undefined {
  const key = registryKey(url.href);
  if (key === undefined) return undefined;
  const owner = [...yarn.credentials.keys()]
    .filter((registry) => key === registry || key.startsWith(`${registry}/`))
    .sort((a, b) => b.length - a.length)[0];
  const credentials = owner === undefined ? undefined : yarn.credentials.get(owner);
  if (credentials?.npmAuthToken !== undefined) return `Bearer ${credentials.npmAuthToken}`;
  const ident = credentials?.npmAuthIdent;
  if (ident === undefined) return undefined;
  return `Basic ${ident.includes(":") ? Buffer.from(ident).toString("base64") : ident}`;
}

/** How a yarn workspace reaches its registry: npmRegistryServer, caFilePath (or httpsCaFilePath), enableStrictSsl,
 * httpsProxy and httpProxy (else the environment's), and the credentials of the registry a request goes to. */
async function yarnAccess(where: RegistryWhere, yarn: YarnConfig): Promise<RegistryAccess> {
  const { env } = yarn;
  const cafile = yarn.path("httpsCaFilePath") ?? yarn.path("caFilePath");
  const extra = firstSet(env.NODE_EXTRA_CA_CERTS);
  const ca = [
    ...(cafile === undefined ? [] : await pemFile(cafile)),
    ...(extra === undefined ? [] : await pemFile(extra)),
  ];
  const proxies = {
    "https:": firstSet(
      yarn.get("httpsProxy"),
      env.HTTPS_PROXY,
      env.https_proxy,
      env.HTTP_PROXY,
      env.http_proxy,
    ),
    "http:": firstSet(yarn.get("httpProxy"), env.HTTP_PROXY, env.http_proxy),
  };
  const noProxy = firstSet(env.NO_PROXY, env.no_proxy);
  return {
    registry:
      registryOf(where.setting) ?? registryOf(yarn.get("npmRegistryServer")) ?? publicRegistry,
    authorization: (url) => yarnAuthorization(yarn, url),
    ca,
    strictSsl: yarn.get("enableStrictSsl") !== "false",
    proxy: (url) => proxyFor(url, proxies, noProxy),
  };
}

/** How the workspace at `root` reaches its registry. */
export async function registryAccess(where: RegistryWhere): Promise<RegistryAccess> {
  if (where.manager === "yarn") {
    const yarn = await yarnConfig(where);
    if (yarn !== undefined) return yarnAccess(where, yarn);
  }
  const config = await npmConfig(where);
  const { env } = config;
  const registry =
    registryOf(where.setting) ?? registryOf(config.get("registry")) ?? publicRegistry;
  const cafile = firstSet(config.get("cafile"));
  const extra = firstSet(env.NODE_EXTRA_CA_CERTS);
  const ca = [
    ...(cafile === undefined ? [] : await pemFile(config.path(cafile))),
    ...(config.list("ca") ?? []).filter((each) => each.includes("-----BEGIN CERTIFICATE-----")),
    ...(extra === undefined ? [] : await pemFile(extra)),
  ];
  const proxyOf = {
    "https:": firstSet(
      config.get("https-proxy"),
      config.get("proxy"),
      env.HTTPS_PROXY,
      env.https_proxy,
      env.HTTP_PROXY,
      env.http_proxy,
    ),
    "http:": firstSet(config.get("proxy"), env.HTTP_PROXY, env.http_proxy),
  };
  const noProxy = firstSet(config.get("noproxy"), env.NO_PROXY, env.no_proxy);
  return {
    registry,
    authorization: (url) => authorizationOf(config.get, url),
    ca,
    strictSsl: config.get("strict-ssl") !== "false",
    proxy: (url) => proxyFor(url, proxyOf, noProxy),
  };
}
