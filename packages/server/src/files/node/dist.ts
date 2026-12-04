// node.versions: the Node distribution's index.json, at the mirror the machine names (NVM_NODEJS_ORG_MIRROR, the
// mirror variables of fnm and n, the npm configuration's disturl, else nodejs.org/dist), reached as packages.search
// reaches the registry (the npm configuration's proxy and certificates), never with the registry's credentials. 10 s
// and 4 MiB at most, no redirect. Read as untrusted data: only entries with a semantic version kept, an LTS name of
// letters, a date of digits and dashes; the answer is the newest release of the Current line and of each LTS line.
import { JsnbError } from "@jsnb/core";
import { z } from "zod";

import type { NpmConfig } from "../packages/npmrc.js";
import type { RegistryAccess } from "../packages/registry.js";
import { registryGet } from "../packages/registryGet.js";
import { failureReason, refusalReason, searchUserAgent } from "../packages/search.js";
import type { LtsLines, Version } from "./versionSpec.js";
import { newestFirst, parseVersion } from "./versionSpec.js";

const defaultMirror = "https://nodejs.org/dist";

/** The mirror's base: its origin and path, no trailing slash; undefined unless it is an http or https address. */
function baseOf(value: string | undefined): string | undefined {
  if (value === undefined || !URL.canParse(value.trim())) return undefined;
  const url = new URL(value.trim());
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  return `${url.origin}${url.pathname}`.replace(/\/+$/u, "");
}

/** The distribution mirror this machine names, and whether it is nodejs.org's own. */
export function distMirror(config: Pick<NpmConfig, "get" | "env">): {
  readonly base: string;
  readonly custom: boolean;
} {
  const { env } = config;
  const named = [
    env.NVM_NODEJS_ORG_MIRROR,
    env.FNM_NODE_DIST_MIRROR,
    env.N_NODE_MIRROR,
    config.get("disturl"),
  ]
    .map(baseOf)
    .find((base) => base !== undefined);
  return named === undefined || named === defaultMirror
    ? { base: defaultMirror, custom: false }
    : { base: named, custom: true };
}

export type Release = Version & {
  readonly lts: string | null;
  readonly date: string | null;
};

const Entry = z.looseObject({
  version: z.unknown(),
  date: z.unknown().optional(),
  lts: z.unknown().optional(),
});

/** The releases of an index.json's text, newest first; entries that do not read as releases left out. */
export function releasesOf(body: string): readonly Release[] | undefined {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!Array.isArray(json)) return undefined;
  const releases = json.slice(0, 5000).flatMap((raw): Release[] => {
    const entry = Entry.safeParse(raw);
    if (!entry.success || typeof entry.data.version !== "string") return [];
    const version = parseVersion(entry.data.version);
    if (version === undefined) return [];
    const { lts, date } = entry.data;
    return [
      {
        ...version,
        lts: typeof lts === "string" && /^[A-Za-z]{2,20}$/u.test(lts) ? lts : null,
        date: typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(date) ? date : null,
      },
    ];
  });
  return releases.sort(newestFirst);
}

/** How long after a line's last release it still counts as supported: an LTS line gets one every few months until its
 * end of life, and the index says nothing else of that end. */
const supportedMs = 365 * 24 * 60 * 60 * 1000;

/** The newest release of the newest line, and the newest of each LTS line still released to within a year of the
 * index's newest release; newest first. */
export function offered(releases: readonly Release[]): readonly Release[] {
  const lines = new Map<number, Release>();
  for (const release of releases) if (!lines.has(release.major)) lines.set(release.major, release);
  const [newest] = releases;
  const latest = Math.max(...releases.map((release) => Date.parse(release.date ?? "") || 0));
  const supported = (release: Release) =>
    release.date === null || latest === 0 || latest - Date.parse(release.date) <= supportedMs;
  return [...lines.values()].filter(
    (release) => release.major === newest?.major || (release.lts !== null && supported(release)),
  );
}

/** The LTS lines the index names, as nvm's `lts/<name>` reads them. */
export const indexLines = (releases: readonly Release[]): LtsLines =>
  new Map(
    releases.flatMap((release) =>
      release.lts === null ? [] : [[release.major, release.lts.toLowerCase()] as const],
    ),
  );

/** The distribution index could not be read. */
export class NodeVersionsFailed extends JsnbError {
  declare readonly data: { readonly mirror: string; readonly reason: string };
  constructor(data: NodeVersionsFailed["data"], options: { readonly cause?: unknown } = {}) {
    super({
      name: "NodeVersionsFailed",
      message: `The Node versions at ${data.mirror} could not be read: ${data.reason}.`,
      data,
      ...options,
    });
  }
}

const limits = { timeoutMs: 10_000, maxBytes: 4 * 1024 * 1024 } as const;

/** Every release of the mirror's index.json, newest first. */
export async function readReleases(read: {
  readonly access: RegistryAccess;
  readonly mirror: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}): Promise<readonly Release[]> {
  const { mirror } = read;
  const timeoutMs = read.timeoutMs ?? limits.timeoutMs;
  const maxBytes = read.maxBytes ?? limits.maxBytes;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = read.signal === undefined ? timeout : AbortSignal.any([timeout, read.signal]);
  // the mirror is never the registry: no credential of the npm configuration goes with this request
  const access: RegistryAccess = {
    ...read.access,
    registry: mirror,
    authorization: () => undefined,
  };
  const answer = await registryGet({
    access,
    url: new URL(`${mirror}/index.json`),
    accept: "application/json",
    userAgent: searchUserAgent,
    signal,
    maxBytes,
  });
  const failed = (reason: string, cause?: unknown) =>
    new NodeVersionsFailed({ mirror, reason }, cause === undefined ? {} : { cause });
  if (answer.kind === "failed")
    throw failed(failureReason(answer, timeout.aborted ? timeoutMs : undefined), answer.error);
  if (answer.status < 200 || answer.status > 299) throw failed(refusalReason(answer.status, false));
  if (answer.body === undefined)
    throw failed(`its answer is over the ${String(maxBytes / 1024 / 1024)} MiB allowed`);
  const releases = releasesOf(answer.body);
  if (releases === undefined) throw failed("its answer is not a Node release index");
  return releases;
}
