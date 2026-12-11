// Live per-provider model discovery with 5-minute TTL caching and in-flight deduplication.
import { execFile } from "node:child_process";

import type { AgentModelInfo, AgentProviderId, Settings } from "@jsnb/core";

const cacheTtlMs = 300_000;
const probeTimeoutMs = 4_000;

const curatedByProvider: Readonly<Partial<Record<AgentProviderId, readonly AgentModelInfo[]>>> = {
  claude: [
    { id: "sonnet", label: "Claude Sonnet" },
    { id: "opus", label: "Claude Opus" },
    { id: "haiku", label: "Claude Haiku" },
  ],
  cursor: [
    { id: "auto", label: "Auto" },
    { id: "sonnet-4", label: "Claude Sonnet" },
    { id: "gpt-5", label: "GPT-5" },
  ],
  codex: [
    { id: "o3", label: "o3" },
    { id: "o4-mini", label: "o4-mini" },
    { id: "gpt-5", label: "GPT-5" },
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

/** Parses tab-separated `id\tLabel` lines from `agy models` (skipping status/header lines without tabs). */
export function parseAntigravityModels(stdout: string): readonly AgentModelInfo[] {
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

/** Parses one model ID per line from `opencode models`. */
export function parseOpencodeModels(stdout: string): readonly AgentModelInfo[] {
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

async function fetchHttpModels(settings: Settings): Promise<readonly AgentModelInfo[]> {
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
  readonly models: readonly AgentModelInfo[];
};

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<readonly AgentModelInfo[]>>();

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

async function probeModels(
  provider: AgentProviderId,
  settings: Settings,
  binaries: ReadonlyMap<AgentProviderId, string>,
): Promise<readonly AgentModelInfo[]> {
  if (provider === "antigravity") {
    const bin = binaries.get("antigravity");
    if (bin === undefined) return [];
    return parseAntigravityModels(await runModelsCommand(bin));
  }
  if (provider === "opencode") {
    const bin = binaries.get("opencode");
    if (bin === undefined) return [];
    return parseOpencodeModels(await runModelsCommand(bin));
  }
  if (provider === "http") {
    return fetchHttpModels(settings);
  }
  return curatedByProvider[provider] ?? [];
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

/** Lists available models for a provider with 5-minute TTL caching and in-flight deduplication. */
export async function listProviderModels(options: {
  readonly provider: AgentProviderId;
  readonly settings: Settings;
  readonly binaries: ReadonlyMap<AgentProviderId, string>;
  readonly now?: () => Date;
}): Promise<readonly AgentModelInfo[]> {
  const now = options.now ?? (() => new Date());
  const key = cacheKeyFor(options.provider, options.settings, options.binaries);
  const ts = now().getTime();
  const cached = cache.get(key);
  let base: readonly AgentModelInfo[];
  if (cached !== undefined && ts - cached.at < cacheTtlMs) {
    base = cached.models;
  } else {
    let pending = inflight.get(key);
    if (pending === undefined) {
      pending = probeModels(options.provider, options.settings, options.binaries).finally(() => {
        inflight.delete(key);
      });
      inflight.set(key, pending);
    }
    base = await pending;
    cache.set(key, { at: now().getTime(), models: base });
  }
  return mergeConfiguredModels(options.provider, base, options.settings);
}

/** Clears the provider models cache (used in tests). */
export function resetModelsCache(): void {
  cache.clear();
  inflight.clear();
}
