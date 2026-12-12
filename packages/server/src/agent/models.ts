// Live per-provider model & effort discovery with variant grouping, 5-minute TTL caching,
// in-flight deduplication, and exact CLI model/effort resolution.
import { execFile } from "node:child_process";

import type { AgentModelInfo, AgentProviderId, Settings } from "@jsnb/core";

const cacheTtlMs = 300_000;
const probeTimeoutMs = 4_000;

const effortOrder = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const effortRank: ReadonlyMap<string, number> = new Map(
  effortOrder.map((level, index) => [level, index]),
);
const effortSuffixPattern = /^(.+)-(minimal|low|medium|high|xhigh|max)$/iu;

const curatedByProvider: Readonly<Partial<Record<AgentProviderId, readonly AgentModelInfo[]>>> = {
  claude: [
    {
      id: "sonnet",
      label: "Claude Sonnet",
      efforts: ["low", "medium", "high", "max"],
      defaultEffort: "medium",
    },
    {
      id: "opus",
      label: "Claude Opus",
      efforts: ["low", "medium", "high", "max"],
      defaultEffort: "high",
    },
    { id: "haiku", label: "Claude Haiku" },
  ],
  cursor: [
    { id: "auto", label: "Auto" },
    { id: "sonnet-4", label: "Claude Sonnet" },
    { id: "gpt-5", label: "GPT-5" },
  ],
  codex: [
    { id: "o3", label: "o3", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
    {
      id: "o4-mini",
      label: "o4-mini",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
    { id: "gpt-5", label: "GPT-5", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
  ],
  gemini: [
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
  ],
  grok: [
    { id: "grok-3", label: "Grok 3" },
    { id: "grok-3-mini", label: "Grok 3 Mini" },
  ],
};

function stripAnsi(text: string): string {
  // Matches CSI ANSI SGR sequences without control-char regex literal.
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text.charCodeAt(i) === 27 && text[i + 1] === "[") {
      let j = i + 2;
      while (j < text.length && !((text[j] ?? "") >= "@" && (text[j] ?? "") <= "~")) {
        j += 1;
      }
      i = j + 1;
      continue;
    }
    out += text[i] ?? "";
    i += 1;
  }
  return out;
}

type VariantFamily = {
  readonly baseId: string;
  readonly hasBare: boolean;
  readonly defaultEffort: string;
  readonly byEffort: ReadonlyMap<string, string>;
};

export type GroupedModels = {
  readonly models: readonly AgentModelInfo[];
  readonly variants: ReadonlyMap<string, VariantFamily>;
};

function cleanVariantLabel(label: string, effort: string, baseId: string, rawId: string): string {
  if (label.trim() === rawId) return baseId;
  const withoutParens = label
    .trim()
    .replace(/\s*\((?:minimal|low|medium|high|xhigh|max)\)\s*$/iu, "")
    .trim();
  const trailingWord = new RegExp(`(?:\\s*[-–—]\\s*|\\s+)${effort}$`, "iu");
  const cleaned = withoutParens.replace(trailingWord, "").trim();
  return cleaned === "" ? baseId : cleaned;
}

function pickDefaultEffort(sortedEfforts: readonly string[]): string {
  if (sortedEfforts.includes("medium")) return "medium";
  if (sortedEfforts.includes("high")) return "high";
  return sortedEfforts[0] ?? "medium";
}

/**
 * Groups variant-suffixed model IDs (`<base>-(minimal|low|medium|high|xhigh|max)`) into a single
 * base `AgentModelInfo` with sorted `efforts`, `defaultEffort`, and an exact `(baseId, effort) -> rawId` map.
 */
export function groupModelVariants(raw: readonly AgentModelInfo[]): GroupedModels {
  type Accumulator = {
    readonly baseId: string;
    bare?: AgentModelInfo;
    readonly variants: Map<string, AgentModelInfo>;
  };
  const families = new Map<string, Accumulator>();
  const order: string[] = [];

  const getFamily = (baseId: string): Accumulator => {
    const existing = families.get(baseId);
    if (existing !== undefined) return existing;
    const created: Accumulator = { baseId, variants: new Map() };
    families.set(baseId, created);
    order.push(baseId);
    return created;
  };

  for (const item of raw) {
    const match = effortSuffixPattern.exec(item.id);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      const baseId = match[1];
      const effort = match[2].toLowerCase();
      const fam = getFamily(baseId);
      if (!fam.variants.has(effort)) fam.variants.set(effort, item);
    } else {
      const fam = getFamily(item.id);
      fam.bare ??= item;
    }
  }

  const models: AgentModelInfo[] = [];
  const variants = new Map<string, VariantFamily>();

  for (const baseId of order) {
    const fam = families.get(baseId);
    if (fam === undefined) continue;
    if (fam.variants.size >= 2) {
      const sortedEfforts = [...fam.variants.keys()].sort(
        (a, b) => (effortRank.get(a) ?? 99) - (effortRank.get(b) ?? 99),
      );
      const defaultEffort = pickDefaultEffort(sortedEfforts);
      const sampleEffort = sortedEfforts[0] ?? defaultEffort;
      const sampleItem = fam.variants.get(sampleEffort);
      const label =
        fam.bare?.label ??
        (sampleItem !== undefined
          ? cleanVariantLabel(sampleItem.label, sampleEffort, baseId, sampleItem.id)
          : baseId);
      const byEffort = new Map<string, string>();
      for (const effort of sortedEfforts) {
        const entry = fam.variants.get(effort);
        if (entry !== undefined) byEffort.set(effort, entry.id);
      }
      models.push({ id: baseId, label, efforts: sortedEfforts, defaultEffort });
      variants.set(baseId, {
        baseId,
        hasBare: fam.bare !== undefined,
        defaultEffort,
        byEffort,
      });
    } else {
      if (fam.bare !== undefined) models.push(fam.bare);
      for (const entry of fam.variants.values()) models.push(entry);
    }
  }

  return { models, variants };
}

function parseAntigravityRaw(stdout: string): readonly AgentModelInfo[] {
  const models: AgentModelInfo[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = stripAnsi(rawLine);
    const tab = line.indexOf("\t");
    if (tab === -1) continue;
    const id = line.slice(0, tab).trim();
    const rest = line.slice(tab + 1).trim();
    const labelPart = rest.split("\t")[0]?.trim() ?? "";
    const label = labelPart === "" ? id : labelPart;
    if (id === "") continue;
    if (
      (id.toLowerCase() === "id" || id.toLowerCase() === "model") &&
      (label.toLowerCase() === "label" || label.toLowerCase() === "name")
    ) {
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label });
  }
  return models;
}

/** Parses tab-separated `id\tLabel` lines from `agy models` and groups effort variants cleanly. */
export function parseAntigravityModels(stdout: string): readonly AgentModelInfo[] {
  return groupModelVariants(parseAntigravityRaw(stdout)).models;
}

function parseOpencodeRaw(stdout: string): readonly AgentModelInfo[] {
  const models: AgentModelInfo[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = stripAnsi(rawLine).trim();
    if (line === "") continue;
    if (/\s/u.test(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    models.push({ id: line, label: line });
  }
  return models;
}

/** Parses one model ID per line from `opencode models` and groups effort variants cleanly. */
export function parseOpencodeModels(stdout: string): readonly AgentModelInfo[] {
  return groupModelVariants(parseOpencodeRaw(stdout)).models;
}

function runModelsCommand(binary: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      binary,
      ["models"],
      { timeout: probeTimeoutMs, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error !== null && stdout.trim() === "") {
          resolve("");
          return;
        }
        resolve(stdout);
      },
    );
  });
}

const prop = (obj: object, key: string): unknown => Reflect.get(obj, key);
const asObj = (value: unknown): object | null =>
  value !== null && typeof value === "object" ? value : null;
const asStr = (obj: object | null, key: string): string | undefined => {
  if (obj === null) return undefined;
  const v = prop(obj, key);
  return typeof v === "string" ? v : undefined;
};

async function fetchHttpModelsRaw(settings: Settings): Promise<readonly AgentModelInfo[]> {
  const baseUrl = settings["agent.http.baseUrl"];
  if (baseUrl === null || baseUrl === "") return [];
  const cleanBase = baseUrl.replace(/\/+$/u, "");
  const format = settings["agent.http.format"];
  const endpoint =
    format === "anthropic"
      ? cleanBase.endsWith("/v1")
        ? `${cleanBase}/models`
        : `${cleanBase}/v1/models`
      : `${cleanBase}/models`;
  const keyEnv = settings["agent.http.apiKeyEnv"].trim();
  const apiKey = keyEnv === "" ? undefined : process.env[keyEnv];
  const headers: Record<string, string> = { accept: "application/json" };
  if (format === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey !== undefined && apiKey !== "") headers["x-api-key"] = apiKey;
  } else if (apiKey !== undefined && apiKey !== "") {
    headers.authorization = `Bearer ${apiKey}`;
  }

  try {
    const resp = await fetch(endpoint, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(probeTimeoutMs),
    });
    if (!resp.ok) return [];
    const payload: unknown = await resp.json();
    const root = asObj(payload);
    const data = root !== null ? prop(root, "data") : undefined;
    if (!Array.isArray(data)) return [];
    const models: AgentModelInfo[] = [];
    const seen = new Set<string>();
    for (const item of data) {
      const entry = asObj(item);
      const id = asStr(entry, "id")?.trim();
      if (id === undefined || id === "" || seen.has(id)) continue;
      seen.add(id);
      const displayName = asStr(entry, "display_name")?.trim() ?? asStr(entry, "name")?.trim();
      models.push({
        id,
        label: displayName !== undefined && displayName !== "" ? displayName : id,
      });
    }
    return models;
  } catch {
    return [];
  }
}

type CacheEntry = {
  readonly at: number;
  readonly grouped: GroupedModels;
};

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<GroupedModels>>();

function cacheKeyFor(
  provider: AgentProviderId,
  settings: Settings,
  binaries: ReadonlyMap<AgentProviderId, string>,
): string {
  if (provider === "http") {
    return `http|${settings["agent.http.baseUrl"] ?? ""}|${settings["agent.http.format"]}|${settings["agent.http.apiKeyEnv"]}`;
  }
  const bin = binaries.get(provider) ?? "";
  return `${provider}|${bin}`;
}

async function probeGroupedModels(
  provider: AgentProviderId,
  settings: Settings,
  binaries: ReadonlyMap<AgentProviderId, string>,
): Promise<GroupedModels> {
  if (provider === "antigravity") {
    const bin = binaries.get("antigravity");
    if (bin === undefined) return { models: [], variants: new Map() };
    return groupModelVariants(parseAntigravityRaw(await runModelsCommand(bin)));
  }
  if (provider === "opencode") {
    const bin = binaries.get("opencode");
    if (bin === undefined) return { models: [], variants: new Map() };
    return groupModelVariants(parseOpencodeRaw(await runModelsCommand(bin)));
  }
  if (provider === "http") {
    return groupModelVariants(await fetchHttpModelsRaw(settings));
  }
  return { models: curatedByProvider[provider] ?? [], variants: new Map() };
}

async function getGroupedCached(options: {
  readonly provider: AgentProviderId;
  readonly settings: Settings;
  readonly binaries: ReadonlyMap<AgentProviderId, string>;
  readonly now?: () => Date;
}): Promise<GroupedModels> {
  const now = options.now ?? (() => new Date());
  const key = cacheKeyFor(options.provider, options.settings, options.binaries);
  const ts = now().getTime();
  const cached = cache.get(key);
  if (cached !== undefined && ts - cached.at < cacheTtlMs) {
    return cached.grouped;
  }
  let pending = inflight.get(key);
  if (pending === undefined) {
    pending = probeGroupedModels(options.provider, options.settings, options.binaries).finally(
      () => {
        inflight.delete(key);
      },
    );
    inflight.set(key, pending);
  }
  const grouped = await pending;
  cache.set(key, { at: now().getTime(), grouped });
  return grouped;
}

function mergeConfiguredModels(
  provider: AgentProviderId,
  detected: readonly AgentModelInfo[],
  settings: Settings,
): readonly AgentModelInfo[] {
  const result: AgentModelInfo[] = [...detected];
  const seen = new Set(result.map((m) => m.id));
  const configured = settings["agent.model"]?.trim();
  if (configured !== undefined && configured !== "" && !seen.has(configured)) {
    result.unshift({ id: configured, label: configured });
    seen.add(configured);
  }
  if (provider === "http" && result.length === 0) {
    const httpModel = settings["agent.http.model"].trim();
    if (httpModel !== "") {
      result.push({ id: httpModel, label: httpModel });
    }
  }
  return result;
}

/** Lists available models for a provider (grouped by base model + efforts) with 5-min TTL caching & dedupe. */
export async function listProviderModels(options: {
  readonly provider: AgentProviderId;
  readonly settings: Settings;
  readonly binaries: ReadonlyMap<AgentProviderId, string>;
  readonly now?: () => Date;
}): Promise<readonly AgentModelInfo[]> {
  const grouped = await getGroupedCached(options);
  return mergeConfiguredModels(options.provider, grouped.models, options.settings);
}

export type ResolvedModelEffort = {
  /** Model ID sent to the CLI or HTTP provider (may be a resolved variant ID like `gemini-4-neon-high`). */
  readonly cliModel?: string;
  /** Separate CLI effort flag (`claude --effort`, `codex -c model_reasoning_effort=...`); omitted when encoded in `cliModel`. */
  readonly cliEffort?: string;
  /** Model ID stored on `AgentTurn`. */
  readonly turnModel?: string;
  /** Effort level stored on `AgentTurn` when applied. */
  readonly turnEffort?: string;
};

/**
 * Resolves a `(provider, model, effort)` choice to the exact CLI/HTTP model ID and optional CLI effort flag.
 * Variant-mapped providers (like `antigravity`) resolve `(baseModel, effort)` to the real CLI variant ID,
 * while already-suffixed IDs or non-effort models pass through untouched.
 */
export async function resolveModelAndEffort(options: {
  readonly provider: AgentProviderId;
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly settings: Settings;
  readonly binaries: ReadonlyMap<AgentProviderId, string>;
  readonly now?: () => Date;
  /** Optional pre-computed grouped models (used in unit tests). */
  readonly groupedOverride?: GroupedModels;
}): Promise<ResolvedModelEffort> {
  const rawModel = options.model?.trim();
  const model = rawModel !== undefined && rawModel !== "" ? rawModel : undefined;
  const rawEffort = options.effort?.trim().toLowerCase();
  const effort = rawEffort !== undefined && rawEffort !== "" ? rawEffort : undefined;

  if (options.provider === "claude" || options.provider === "codex") {
    const curated = curatedByProvider[options.provider] ?? [];
    const matched = model !== undefined ? curated.find((m) => m.id === model) : undefined;
    const unsupportedEffort =
      matched !== undefined && (matched.efforts === undefined || matched.efforts.length === 0);
    const effectiveEffort = unsupportedEffort ? undefined : effort;
    return {
      ...(model === undefined ? {} : { cliModel: model, turnModel: model }),
      ...(effectiveEffort === undefined
        ? {}
        : { cliEffort: effectiveEffort, turnEffort: effectiveEffort }),
    };
  }

  const effectiveModel =
    options.provider === "http" ? (model ?? options.settings["agent.http.model"]) : model;
  if (effectiveModel === undefined) return {};

  const shouldLookupVariants =
    options.groupedOverride !== undefined ||
    options.provider === "antigravity" ||
    options.provider === "opencode" ||
    effort !== undefined;

  if (shouldLookupVariants) {
    const grouped =
      options.groupedOverride ??
      (await getGroupedCached({
        provider: options.provider,
        settings: options.settings,
        binaries: options.binaries,
        ...(options.now === undefined ? {} : { now: options.now }),
      }));
    const family = grouped.variants.get(effectiveModel);
    if (family !== undefined) {
      const chosenEffort =
        effort !== undefined && family.byEffort.has(effort)
          ? effort
          : family.hasBare && effort === undefined
            ? undefined
            : family.defaultEffort;
      if (chosenEffort !== undefined) {
        const variantId = family.byEffort.get(chosenEffort);
        if (variantId !== undefined) {
          return {
            cliModel: variantId,
            turnModel: effectiveModel,
            turnEffort: chosenEffort,
          };
        }
      }
      return { cliModel: effectiveModel, turnModel: effectiveModel };
    }
  }

  return { cliModel: effectiveModel, turnModel: effectiveModel };
}

/** Clears the provider models cache (used in tests). */
export function resetModelsCache(): void {
  cache.clear();
  inflight.clear();
}
