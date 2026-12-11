// Auto-detects installed local agent CLIs on PATH and evaluates configured HTTP agent settings.
import { execFile } from "node:child_process";

import type { AgentProviderId, AgentProviderInfo, Settings } from "@jsnb/core";

type CliDef = {
  readonly id: Exclude<AgentProviderId, "http">;
  readonly name: string;
  readonly bins: readonly string[];
  /** Optional version-string substring required when falling back to a generic binary name (like `agent`). */
  readonly verifyGeneric?: Readonly<Record<string, RegExp>>;
};

const cliDefs: readonly CliDef[] = [
  { id: "claude", name: "Claude Code", bins: ["claude"] },
  {
    id: "cursor",
    name: "Cursor CLI",
    bins: ["cursor-agent", "agent"],
    verifyGeneric: { agent: /cursor/iu },
  },
  { id: "codex", name: "Codex", bins: ["codex"] },
  { id: "gemini", name: "Gemini CLI", bins: ["gemini"] },
  { id: "grok", name: "Grok Build", bins: ["grok-build", "grok"] },
  { id: "opencode", name: "OpenCode", bins: ["opencode"] },
];

const lookupCmd = process.platform === "win32" ? "where" : "which";

function execText(cmd: string, args: readonly string[], timeoutMs = 2500): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, [...args], { timeout: timeoutMs }, (error, stdout) => {
      if (error !== null) {
        resolve(null);
        return;
      }
      const line = stdout.trim().split(/\r?\n/u)[0]?.trim() ?? "";
      resolve(line === "" ? null : line);
    });
  });
}

async function probeCli(def: CliDef): Promise<AgentProviderInfo & { readonly path?: string }> {
  for (const bin of def.bins) {
    const path = await execText(lookupCmd, [bin]);
    if (path === null) continue;
    const version = (await execText(bin, ["--version"])) ?? undefined;
    const guard = def.verifyGeneric?.[bin];
    if (guard !== undefined && !guard.test(version ?? "")) continue;
    return {
      id: def.id,
      name: def.name,
      kind: "cli",
      available: true,
      ...(version === undefined ? {} : { version }),
      detail: path,
      path,
    };
  }
  return {
    id: def.id,
    name: def.name,
    kind: "cli",
    available: false,
    detail: `${def.bins[0] ?? def.id} not found on PATH`,
  };
}

export type DetectedProviders = {
  readonly providers: readonly AgentProviderInfo[];
  readonly binaries: ReadonlyMap<AgentProviderId, string>;
  readonly defaultProvider: AgentProviderId | null;
};

let cachedCli: {
  readonly at: number;
  readonly items: readonly (AgentProviderInfo & { readonly path?: string })[];
} | null = null;
const cacheTtlMs = 30_000;

/** Detects local CLIs (cached briefly) plus the user-configured HTTP endpoint. */
export async function detectProviders(
  settings: Settings,
  now: () => Date = () => new Date(),
): Promise<DetectedProviders> {
  const ts = now().getTime();
  let cliItems: readonly (AgentProviderInfo & { readonly path?: string })[];
  if (cachedCli !== null && ts - cachedCli.at < cacheTtlMs) {
    cliItems = cachedCli.items;
  } else {
    cliItems = await Promise.all(cliDefs.map(probeCli));
    cachedCli = { at: ts, items: cliItems };
  }

  const baseUrl = settings["agent.http.baseUrl"];
  const model = settings["agent.http.model"];
  const format = settings["agent.http.format"];
  const httpInfo: AgentProviderInfo =
    baseUrl !== null && baseUrl !== ""
      ? {
          id: "http",
          name: `HTTP (${model})`,
          kind: "http",
          available: true,
          detail: `${format} · ${baseUrl}`,
        }
      : {
          id: "http",
          name: "HTTP Endpoint",
          kind: "http",
          available: false,
          detail: "Set agent.http.baseUrl in User Settings",
        };

  const providers: AgentProviderInfo[] = [
    ...cliItems.map((item): AgentProviderInfo => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      available: item.available,
      ...(item.version === undefined ? {} : { version: item.version }),
      ...(item.detail === undefined ? {} : { detail: item.detail }),
    })),
    httpInfo,
  ];
  const binaries = new Map<AgentProviderId, string>();
  for (const item of cliItems) {
    if (item.path !== undefined) binaries.set(item.id, item.path);
  }

  const configured = settings["agent.provider"];
  let defaultProvider: AgentProviderId | null = null;
  if (configured !== "auto") {
    const match = providers.find((p) => p.id === configured && p.available);
    if (match !== undefined) defaultProvider = match.id;
  }
  defaultProvider ??= providers.find((p) => p.available)?.id ?? null;

  return { providers, binaries, defaultProvider };
}

/** Clears the CLI probe cache (used in tests). */
export function resetProviderCache(): void {
  cachedCli = null;
}
