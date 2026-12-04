// packages.search: one GET of the registry's search endpoint (`/-/v1/search?text=&size=&from=`), reached as the
// package manager reaches it (registryGet.ts). Only the query and the paging go in the URL; the headers are Accept, a
// User-Agent naming nimbo and its version, and the Authorization .npmrc holds for that registry, if any: no cookie,
// nothing of the workspace. A registry without the endpoint (404, 405, 501) is asked for the abbreviated packument of
// the package named exactly as the query, and the answer says exactOnly. Each answer is capped in time and in bytes,
// read as untrusted data: each result's texts cut to one line of capped length, its links kept only when they are http
// or https, a version that is not semantic left out, a result without a valid name dropped. A registry that cannot be
// reached, answers an error or something else than the search shape is PackageSearchFailed with a reason the page
// shows as it is: never a credential, nor a proxy's.
import { JsnbError } from "@jsnb/core";
import { z } from "zod";

import { serverVersion } from "../version.js";
import type { RegistryAccess } from "./registry.js";
import type { RegistryAnswer } from "./registryGet.js";
import { registryGet } from "./registryGet.js";

type SearchResult = {
  readonly name: string;
  readonly version?: string;
  readonly description: string;
  readonly keywords: readonly string[];
  readonly date?: string;
  readonly links: {
    readonly npm?: string;
    readonly homepage?: string;
    readonly repository?: string;
    readonly bugs?: string;
  };
  readonly publisher?: string;
  readonly weeklyDownloads?: number;
};

export type SearchAnswer = {
  readonly registry: string;
  readonly total: number;
  readonly results: readonly SearchResult[];
  readonly exactOnly?: true;
};

type Failure = { readonly registry: string; readonly reason: string };

/** The registry did not answer the search usefully. */
export class PackageSearchFailed extends JsnbError {
  declare readonly data: Failure;
  constructor(data: Failure, options: { readonly cause?: unknown } = {}) {
    super({
      name: "PackageSearchFailed",
      message: `The search on ${data.registry} failed: ${data.reason}.`,
      data,
      ...options,
    });
  }
}

export const searchUserAgent = `nimbo/${serverVersion}`;

/** The most a search may take, and the most bytes its answer may hold. */
const searchLimits = { timeoutMs: 10_000, maxBytes: 2 * 1024 * 1024 } as const;

const text = z
  .unknown()
  .optional()
  .transform((value) => (typeof value === "string" ? value : undefined));

const Answer = z.looseObject({
  total: z.number().optional(),
  objects: z.array(
    z.looseObject({
      package: z.looseObject({
        name: text,
        version: text,
        description: text,
        keywords: z.unknown().optional(),
        date: text,
        links: z.record(z.string(), z.unknown()).optional().catch(undefined),
        publisher: z.looseObject({ username: text }).optional().catch(undefined),
      }),
      downloads: z.looseObject({ weekly: z.number().optional() }).optional().catch(undefined),
    }),
  ),
});

/** A semantic version: three numbers, an optional pre-release and build, 64 characters at most. */
const semver = /^(?=.{5,64}$)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

const packageName = /^(?:@[a-z0-9~][a-z0-9-._~]*\/)?[a-z0-9~][a-z0-9-._~]*$/u;

/* eslint-disable no-control-regex -- the control characters are what this flattens */
const unsafe =
  /[\s\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]+/gu;
/* eslint-enable no-control-regex */

/** `value` as one line of at most `max` characters: control, zero-width and bidirectional characters and runs of white
 * space become one space, and a longer text is cut with an ellipsis. */
function line(value: string | undefined, max: number): string {
  const flat = (value ?? "").replace(unsafe, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A link of a result: http or https with no credentials, else none. */
const linkOf = (value: unknown): string | undefined => {
  if (typeof value !== "string" || value.length > 500 || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  const web = url.protocol === "https:" || url.protocol === "http:";
  return web && url.username === "" && url.password === "" ? value : undefined;
};

function resultOf(object: z.infer<typeof Answer>["objects"][number]): SearchResult | undefined {
  const pkg = object.package;
  const name = pkg.name ?? "";
  const version = semver.test(pkg.version ?? "") ? pkg.version : undefined;
  if (name.length > 214 || !packageName.test(name)) return undefined;
  const keywords = (Array.isArray(pkg.keywords) ? pkg.keywords : [])
    .filter((keyword): keyword is string => typeof keyword === "string")
    .map((keyword) => line(keyword, 50))
    .filter((keyword) => keyword !== "")
    .slice(0, 20);
  const links = Object.fromEntries(
    (["npm", "homepage", "repository", "bugs"] as const).flatMap((key) => {
      const url = linkOf(pkg.links?.[key]);
      return url === undefined ? [] : [[key, url]];
    }),
  );
  const date = line(pkg.date, 40);
  const publisher = line(pkg.publisher?.username, 100);
  const weekly = object.downloads?.weekly;
  return {
    name,
    ...(version === undefined ? {} : { version }),
    description: line(pkg.description, 300),
    keywords,
    ...(date === "" ? {} : { date }),
    links,
    ...(publisher === "" ? {} : { publisher }),
    ...(weekly !== undefined && Number.isSafeInteger(weekly) && weekly >= 0
      ? { weeklyDownloads: weekly }
      : {}),
  };
}

const codeOf = (error: unknown): string | undefined => {
  const code: unknown = error instanceof Error ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" ? code : undefined;
};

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

type Unanswered = Extract<RegistryAnswer, { kind: "failed" }>;

/** Why a request got no answer, in words a person can act on, with Node's code. */
export function failureReason(failure: Unanswered, timedOutMs: number | undefined): string {
  if (timedOutMs !== undefined)
    return `it did not answer within ${String(timedOutMs / 1000)} s; check the network`;
  const code = codeOf(failure.error);
  if (code !== undefined && untrusted.has(code))
    return `its certificate is not trusted (${code}); trust the CA that signs it with cafile in .npmrc or NODE_EXTRA_CA_CERTS`;
  if (code !== undefined && invalid.has(code)) return `its certificate is not valid (${code})`;
  const { proxy } = failure;
  if (proxy !== undefined && code === "ERR_PROXY_TUNNEL") {
    const status: unknown =
      failure.error instanceof Error ? Reflect.get(failure.error, "statusCode") : undefined;
    const said = typeof status === "number" ? ` with HTTP ${String(status)}` : "";
    const login = status === 407 ? "; check the credentials in the proxy's address" : "";
    return `the proxy ${proxy} refused the connection${said} (${code})${login}`;
  }
  if (proxy !== undefined && code !== undefined && unreachable.has(code))
    return `the proxy ${proxy} could not be reached (${code}); check https-proxy in .npmrc or HTTPS_PROXY`;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN")
    return `its address could not be resolved (${code}); check the network, or a proxy it needs (https-proxy in .npmrc, HTTPS_PROXY)`;
  if (code === "ECONNREFUSED") return `it refused the connection (${code})`;
  return code === undefined
    ? "it could not be reached; check the network"
    : `it could not be reached (${code}); check the network`;
}

/** Why an answer of `status` is no search, in words a person can act on. */
export function refusalReason(status: number, authorized: boolean): string {
  const http = `HTTP ${String(status)}`;
  if (status === 401 || status === 403)
    return authorized
      ? `it refused the credentials .npmrc holds for it (${http}); log in again (npm login) or renew the token`
      : `it asks for a login (${http}); log in (npm login) or add its token to .npmrc`;
  if (status === 407)
    return `a proxy asks for credentials (${http}); put them in the proxy's address (https-proxy in .npmrc, HTTPS_PROXY)`;
  if (status >= 300 && status < 400)
    return `it answered ${http}, a redirect, which is not followed`;
  return `it answered ${http}`;
}

/** What an abbreviated packument says of the package it names. */
const Packument = z.looseObject({
  description: text,
  "dist-tags": z.looseObject({ latest: text }).optional().catch(undefined),
});

/** The result of `name`, which the registry has: its latest version and description when its packument says. */
function packumentResult(name: string, body: string | undefined): SearchResult {
  let json: unknown;
  try {
    json = body === undefined ? undefined : JSON.parse(body);
  } catch {
    json = undefined;
  }
  const packument = Packument.safeParse(json);
  const latest = packument.success ? packument.data["dist-tags"]?.latest : undefined;
  const version = semver.test(latest ?? "") ? latest : undefined;
  return {
    name,
    ...(version === undefined ? {} : { version }),
    description: line(packument.success ? packument.data.description : undefined, 300),
    keywords: [],
    links: {},
  };
}

export type SearchQuery = {
  readonly access: RegistryAccess;
  readonly query: string;
  readonly limit: number;
  readonly from: number;
  /** Aborts when the caller goes away. */
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
};

/** The statuses of a registry that has no search endpoint. */
const noSearch = new Set([404, 405, 501]);

const ok = (status: number) => status >= 200 && status <= 299;

/** Searches the registry of `search.access` for `query`; one without a search endpoint is asked for the package named
 * exactly as the query. */
export async function searchPackages(search: SearchQuery): Promise<SearchAnswer> {
  const { access } = search;
  const { registry } = access;
  const timeoutMs = search.timeoutMs ?? searchLimits.timeoutMs;
  const maxBytes = search.maxBytes ?? searchLimits.maxBytes;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = search.signal === undefined ? timeout : AbortSignal.any([timeout, search.signal]);
  const failed = (reason: string, cause?: unknown) =>
    new PackageSearchFailed({ registry, reason }, cause === undefined ? {} : { cause });
  const get = async (url: URL, accept: string) => {
    const answer = await registryGet({
      access,
      url,
      accept,
      userAgent: searchUserAgent,
      signal,
      maxBytes,
    });
    if (answer.kind === "failed")
      throw failed(failureReason(answer, timeout.aborted ? timeoutMs : undefined), answer.error);
    return answer;
  };
  const origin = new URL(registry).origin;
  const url = new URL(`${registry}/-/v1/search`);
  url.searchParams.set("text", search.query);
  url.searchParams.set("size", String(search.limit));
  url.searchParams.set("from", String(search.from));
  const answer = await get(url, "application/json");
  if (noSearch.has(answer.status)) {
    const none = { registry: origin, total: 0, results: [], exactOnly: true } as const;
    const name = search.query.trim().toLowerCase();
    if (search.from > 0 || name.length > 214 || !packageName.test(name)) return none;
    const packument = await get(
      new URL(`${registry}/${encodeURIComponent(name).replace(/^%40/u, "@")}`),
      "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8",
    );
    if (packument.status === 404) return none;
    if (!ok(packument.status)) throw failed(refusalReason(packument.status, packument.authorized));
    return { ...none, total: 1, results: [packumentResult(name, packument.body)] };
  }
  if (!ok(answer.status)) throw failed(refusalReason(answer.status, answer.authorized));
  const { body } = answer;
  if (body === undefined)
    throw failed(`its answer is over the ${String(maxBytes / 1024)} KiB allowed`);
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch (error) {
    throw failed("its answer is not JSON", error);
  }
  const parsed = Answer.safeParse(json);
  if (!parsed.success) throw failed("its answer is not a search result");
  const results = parsed.data.objects
    .slice(0, search.limit)
    .flatMap((object) => resultOf(object) ?? []);
  const total = parsed.data.total;
  return {
    registry: origin,
    total:
      total !== undefined && Number.isSafeInteger(total) && total >= 0 ? total : results.length,
    results,
  };
}
