// How a request leaves this machine on a managed network: through the proxy the environment names (HTTPS_PROXY,
// HTTP_PROXY and NO_PROXY, in either case), trusting Node's own roots, the operating system's trust store and
// NODE_EXTRA_CA_CERTS (read from the environment given, so a daemon started without it in its own still honours a
// caller's), and why a connection failed, in kinds the callers word for their own settings.
import { readFileSync, statSync } from "node:fs";
import { getCACertificates } from "node:tls";

type Env = Readonly<Record<string, string | undefined>>;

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

/** The certificates of a PEM file, none when it is no regular file of at most 8 MiB. */
export function pemCertificates(path: string): readonly string[] {
  try {
    if (!statSync(path).isFile() || statSync(path).size > 8 * 1024 * 1024) return [];
    const text = readFileSync(path, "utf8");
    return text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu) ?? [];
  } catch {
    return [];
  }
}

/** What a request trusts: Node's and the system's roots, and the file NODE_EXTRA_CA_CERTS names in `env`. */
export function trustedIn(env: Env): readonly string[] {
  const extra = env.NODE_EXTRA_CA_CERTS ?? "";
  return extra === "" ? trustedByDefault() : [...trustedByDefault(), ...pemCertificates(extra)];
}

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

const firstSet = (...values: readonly (string | undefined)[]): string | undefined =>
  values.find((value) => value !== undefined && value !== "");

/** The proxy address `proxy` names, with http:// when it names no scheme; undefined when it is no address. */
export function proxyUrl(proxy: string): URL | undefined {
  const named = /^[a-z][a-z0-9+.-]*:\/\//iu.test(proxy) ? proxy : `http://${proxy}`;
  return URL.canParse(named) ? new URL(named) : undefined;
}

/** The proxy `url` goes through under `env`, as curl reads it: HTTPS_PROXY or HTTP_PROXY by the URL's protocol, in
 * either case, unless NO_PROXY names its host. */
export function envProxy(url: URL, env: Env): URL | undefined {
  const proxy =
    url.protocol === "https:"
      ? firstSet(env.HTTPS_PROXY, env.https_proxy)
      : firstSet(env.HTTP_PROXY, env.http_proxy);
  if (proxy === undefined || bypassesProxy(url, firstSet(env.NO_PROXY, env.no_proxy)))
    return undefined;
  return proxyUrl(proxy);
}

/** OpenSSL's codes for a chain that ends at no certificate this process trusts. */
const untrusted = new Set([
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_UNTRUSTED",
]);
const invalid = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_REVOKED",
  "CERT_SIGNATURE_FAILURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);
const unreachable = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ETIMEDOUT",
]);

/** Why a request got no answer. */
export type ConnectionFailure =
  | { readonly kind: "untrusted" | "invalid"; readonly code: string }
  | { readonly kind: "proxyRefused"; readonly code: string; readonly status: number | undefined }
  | { readonly kind: "proxyUnreachable" | "unresolved" | "refused"; readonly code: string }
  | { readonly kind: "other"; readonly code: string | undefined };

const codeOf = (error: unknown): string | undefined => {
  const code: unknown = error instanceof Error ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" ? code : undefined;
};

/** The kind of `error` from a request that went through a proxy when `proxied`. */
export function connectionFailure(error: unknown, proxied: boolean): ConnectionFailure {
  const code = codeOf(error);
  if (code === undefined) return { kind: "other", code };
  if (untrusted.has(code)) return { kind: "untrusted", code };
  if (invalid.has(code)) return { kind: "invalid", code };
  if (proxied && code === "ERR_PROXY_TUNNEL") {
    const status: unknown = error instanceof Error ? Reflect.get(error, "statusCode") : undefined;
    return { kind: "proxyRefused", code, status: typeof status === "number" ? status : undefined };
  }
  if (proxied && unreachable.has(code)) return { kind: "proxyUnreachable", code };
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return { kind: "unresolved", code };
  if (code === "ECONNREFUSED") return { kind: "refused", code };
  return { kind: "other", code };
}
