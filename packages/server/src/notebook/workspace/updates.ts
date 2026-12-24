// app.updateCheck: check GitHub Releases for newer nimbo versions with 6-hour caching and install detection.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { InstallMethod, Settings, UpdateCheck } from "@jsnb/core";
import { productName, productPackage, productVersion } from "@jsnb/core";
import { z } from "zod";

const DEFAULT_RELEASE_API_URL = "https://api.github.com/repos/7sStudio/nimbo/releases/latest";
const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_ERROR_CACHE_TTL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 5_000;

const ReleasePayload = z.object({
  tag_name: z.string().min(1),
  html_url: z.url({ protocol: /^https?$/u }).optional(),
});

type ParsedSemver = {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
};

const SEMVER_RE =
  /^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/u;
const DIGITS_RE = /^\d+$/u;

/** Strips a leading `v`/`V` and surrounding whitespace from a version tag. */
export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^[vV]/u, "");
}

function parseSemver(raw: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(raw.trim());
  if (match === null) return null;
  const [, majorText, minorText, patchText, preText] = match;
  if (majorText === undefined || minorText === undefined || patchText === undefined) return null;
  return {
    major: Number(majorText),
    minor: Number(minorText),
    patch: Number(patchText),
    prerelease: preText === undefined ? [] : preText.split("."),
  };
}

function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  // A stable release (no prerelease identifiers) is newer than a prerelease of the same core version.
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const left = a[i];
    const right = b[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    const leftNum = DIGITS_RE.test(left);
    const rightNum = DIGITS_RE.test(right);
    if (leftNum && rightNum) return Number(left) - Number(right);
    if (leftNum) return -1;
    if (rightNum) return 1;
    return left < right ? -1 : 1;
  }
  return 0;
}

/** True when `latest` is a strictly higher semver version than `current`. */
export function isNewerVersion(current: string, latest: string): boolean {
  const cur = parseSemver(current);
  const next = parseSemver(latest);
  if (cur === null || next === null) return false;
  if (next.major !== cur.major) return next.major > cur.major;
  if (next.minor !== cur.minor) return next.minor > cur.minor;
  if (next.patch !== cur.patch) return next.patch > cur.patch;
  return comparePrerelease(next.prerelease, cur.prerelease) > 0;
}

const isGlobalNpmPath = (normalized: string): boolean => {
  if (normalized.includes("/_npx/")) return false;
  return (
    normalized.includes(`/lib/node_modules/${productPackage}/`) ||
    normalized.includes(`/AppData/Roaming/npm/node_modules/${productPackage}/`) ||
    normalized.includes(`/nodejs/node_modules/${productPackage}/`) ||
    normalized.includes(`/.volta/tools/image/packages/${productPackage}/`) ||
    normalized.includes(`/.volta/tools/shared/${productPackage}/`)
  );
};

/** Detects how this nimbo installation was installed from its resolved module path. */
export function detectInstallMethod(modulePath: string): InstallMethod {
  const normalized = modulePath.replaceAll("\\", "/");
  if (normalized.includes("/Cellar/nimbo/")) return "homebrew";
  if (normalized.includes("/pnpm/global/")) return "pnpm";
  if (normalized.includes("/yarn/global/")) return "yarn";
  if (normalized.includes("/.bun/install/global/")) return "bun";
  if (isGlobalNpmPath(normalized)) return "npm";
  return "source";
}

/** The command shown to upgrade nimbo for a given install method. */
export function upgradeCommandOf(method: InstallMethod): string {
  return method === "source" ? "git pull && pnpm install && pnpm build" : "nimbo upgrade";
}

/** Resolves this module's real filesystem path for install-method detection. */
export function currentModulePath(): string {
  const file = fileURLToPath(import.meta.url);
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

type UpdateCheckInput = {
  readonly force?: boolean | undefined;
};

export type UpdateCheckerOptions = {
  readonly readSettings: () => Pick<Settings, "updates.mode">;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly modulePath?: string;
  readonly releaseApiUrl?: string;
  readonly currentVersion?: string;
  readonly cacheTtlMs?: number;
  readonly errorCacheTtlMs?: number;
  readonly timeoutMs?: number;
};

export type UpdateChecker = {
  readonly check: (input?: UpdateCheckInput) => Promise<UpdateCheck>;
};

function formatFetchError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return "Could not check for updates (request timed out)";
    }
    const detail = error.message.trim();
    if (detail !== "") return `Could not check for updates (${detail})`;
  }
  return "Could not check for updates (network error)";
}

/** Creates the daemon's cached update checker for app.updateCheck. */
export function createUpdateChecker(options: UpdateCheckerOptions): UpdateChecker {
  const now = options.now ?? (() => new Date());
  const fetchFn = options.fetchImpl ?? fetch;
  const current = options.currentVersion ?? productVersion;
  const installMethod = detectInstallMethod(options.modulePath ?? currentModulePath());
  const upgradeCommand = upgradeCommandOf(installMethod);
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const errorCacheTtlMs = options.errorCacheTtlMs ?? DEFAULT_ERROR_CACHE_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let cached: { readonly at: number; readonly ttlMs: number; readonly result: UpdateCheck } | null =
    null;
  let inFlight: Promise<UpdateCheck> | null = null;

  const disabledResult = (): UpdateCheck => ({
    current,
    latest: null,
    status: "disabled",
    releaseUrl: null,
    installMethod,
    upgradeCommand,
    checkedAt: null,
  });

  const errorResult = (checkedAt: string, error: string): UpdateCheck => {
    const result: UpdateCheck = {
      current,
      latest: null,
      status: "error",
      releaseUrl: null,
      installMethod,
      upgradeCommand,
      checkedAt,
      error,
    };
    cached = { at: now().getTime(), ttlMs: errorCacheTtlMs, result };
    return result;
  };

  async function fetchLive(): Promise<UpdateCheck> {
    const checkedAt = now().toISOString();
    const url = options.releaseApiUrl ?? process.env.NIMBO_UPDATE_URL ?? DEFAULT_RELEASE_API_URL;
    try {
      const response = await fetchFn(url, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": `${productName}/${current}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        return errorResult(
          checkedAt,
          `Could not check for updates (HTTP ${String(response.status)})`,
        );
      }
      const body: unknown = await response.json();
      const parsed = ReleasePayload.safeParse(body);
      if (!parsed.success) {
        return errorResult(checkedAt, "Could not check for updates (unexpected release payload)");
      }
      const latest = normalizeVersion(parsed.data.tag_name);
      if (parseSemver(latest) === null) {
        return errorResult(checkedAt, "Could not check for updates (invalid version tag)");
      }
      const available = isNewerVersion(current, latest);
      const releaseUrl =
        parsed.data.html_url ??
        `https://github.com/7sStudio/nimbo/releases/tag/${encodeURIComponent(parsed.data.tag_name)}`;
      const result: UpdateCheck = {
        current,
        latest,
        status: available ? "available" : "upToDate",
        releaseUrl,
        installMethod,
        upgradeCommand,
        checkedAt,
      };
      cached = { at: now().getTime(), ttlMs: cacheTtlMs, result };
      return result;
    } catch (error: unknown) {
      return errorResult(checkedAt, formatFetchError(error));
    }
  }

  function runLive(): Promise<UpdateCheck> {
    const pending = fetchLive();
    inFlight = pending;
    void pending.finally(() => {
      if (inFlight === pending) inFlight = null;
    });
    return pending;
  }

  return {
    check(input?: UpdateCheckInput): Promise<UpdateCheck> {
      const force = input?.force === true;
      if (!force) {
        const mode = options.readSettings()["updates.mode"];
        if (mode === "off" || mode === "manual") return Promise.resolve(disabledResult());
        if (cached !== null && now().getTime() - cached.at < cached.ttlMs) {
          return Promise.resolve(cached.result);
        }
      }
      if (inFlight !== null) return inFlight;
      return runLive();
    },
  };
}
