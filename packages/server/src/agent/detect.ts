// Multi-signal detection for local agent CLIs (skills.sh-style config/env markers + expanded PATH
// executable probing) plus configured HTTP agent endpoints.
import { execFile } from "node:child_process";
import { constants as fsConstants, existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import type { AgentProviderId, AgentProviderInfo, Settings } from "@jsnb/core";

import { detectProviderMcp, isConfined } from "./mcpConfig.js";

type CliDef = {
  readonly id: Exclude<AgentProviderId, "http">;
  readonly name: string;
  readonly bins: readonly string[];
  /** Explicit environment variables that may hold the executable path directly. */
  readonly binEnvVars?: readonly string[];
  /** Extra directories to check for this agent's binary beyond PATH + common bin dirs. */
  readonly extraBinDirs?: (home: string) => readonly string[];
  /** skills.sh-style config/home markers proving the tool is installed on this machine. */
  readonly configMarkers: (home: string, env: NodeJS.ProcessEnv) => readonly string[];
  /** Optional version-string pattern required when falling back to a generic binary name (like `agent`). */
  readonly verifyGeneric?: Readonly<Record<string, RegExp>>;
  /** Hint shown when the tool's config directory/app is detected without a runnable CLI binary. */
  readonly installHint?: string;
};

const cliDefs: readonly CliDef[] = [
  {
    id: "claude",
    name: "Claude Code",
    bins: ["claude"],
    binEnvVars: ["CLAUDE_BIN"],
    extraBinDirs: (home) => [join(home, ".claude", "local")],
    configMarkers: (home, env) => [
      ...(env.CLAUDE_CONFIG_DIR ? [env.CLAUDE_CONFIG_DIR] : []),
      join(home, ".claude"),
      "/Applications/Claude.app",
    ],
    installHint: "Install Claude Code CLI (`claude`) to run directly from Nimbo",
  },
  {
    id: "antigravity",
    name: "Antigravity CLI",
    bins: ["agy", "antigravity"],
    binEnvVars: ["ANTIGRAVITY_AGENTAPI_EXE"],
    extraBinDirs: (home) => [join(home, ".gemini", "antigravity-cli", "bin")],
    configMarkers: (home) => [
      join(home, ".gemini", "antigravity-cli"),
      "/Applications/Antigravity.app",
      "/Applications/Antigravity IDE.app",
    ],
    installHint: "Install Antigravity CLI (`agy`) to run directly from Nimbo",
  },
  {
    id: "cursor",
    name: "Cursor CLI",
    bins: ["cursor-agent", "agent"],
    extraBinDirs: () => ["/Applications/Cursor.app/Contents/Resources/app/bin"],
    configMarkers: (home, env) => [
      ...(env.CURSOR_CONFIG_DIR ? [env.CURSOR_CONFIG_DIR] : []),
      join(home, ".cursor"),
      "/Applications/Cursor.app",
    ],
    verifyGeneric: { agent: /cursor/iu },
    installHint: "Install Cursor CLI (`cursor-agent`) to run directly from Nimbo",
  },
  {
    id: "codex",
    name: "Codex",
    bins: ["codex"],
    configMarkers: (home, env) => [
      ...(env.CODEX_HOME ? [env.CODEX_HOME] : []),
      join(home, ".codex"),
    ],
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    bins: ["gemini"],
    configMarkers: (home, env) => [
      ...(env.GEMINI_CONFIG_DIR ? [env.GEMINI_CONFIG_DIR] : []),
      join(home, ".gemini"),
    ],
  },
  {
    id: "grok",
    name: "Grok Build",
    bins: ["grok-build", "grok"],
    configMarkers: (home, env) => [...(env.GROK_HOME ? [env.GROK_HOME] : []), join(home, ".grok")],
  },
  {
    id: "opencode",
    name: "OpenCode",
    bins: ["opencode"],
    configMarkers: (home, env) => [
      ...(env.OPENCODE_CONFIG_DIR ? [env.OPENCODE_CONFIG_DIR] : []),
      join(home, ".config", "opencode"),
      join(home, ".opencode"),
    ],
  },
];

function commonBinDirs(home: string, env: NodeJS.ProcessEnv): readonly string[] {
  const fromPath = (env.PATH ?? "").split(delimiter).filter((dir) => dir !== "");
  const defaults = [
    join(home, ".local", "bin"),
    join(home, ".claude", "local"),
    join(home, ".gemini", "antigravity-cli", "bin"),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    join(home, ".npm-global", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".asdf", "shims"),
    join(home, ".local", "share", "mise", "shims"),
    join(home, ".cargo", "bin"),
    join(home, "bin"),
  ];
  return [...new Set([...fromPath, ...defaults])];
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function execVersion(cmd: string, timeoutMs = 2000): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(cmd, ["--version"], { timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error !== null) {
        resolve(undefined);
        return;
      }
      const combined = stdout.trim() !== "" ? stdout : stderr;
      const line = combined.trim().split(/\r?\n/u)[0]?.trim() ?? "";
      resolve(line === "" ? undefined : line);
    });
  });
}

async function resolveBinPath(
  def: CliDef,
  searchDirs: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<{ readonly path: string; readonly bin: string; readonly version?: string } | null> {
  // 1. Direct executable check across PATH + standard install directories (fast, never depends on `which`).
  for (const bin of def.bins) {
    const names = process.platform === "win32" ? [`${bin}.exe`, `${bin}.cmd`, bin] : [bin];
    for (const dir of searchDirs) {
      for (const name of names) {
        const candidate = join(dir, name);
        if (!(await isExecutable(candidate))) continue;
        const guard = def.verifyGeneric?.[bin];
        const version = await execVersion(candidate);
        if (guard !== undefined && !guard.test(version ?? "")) continue;
        return { path: candidate, bin, ...(version === undefined ? {} : { version }) };
      }
    }
  }

  // 2. Fallback to explicit binary env var override (e.g. ANTIGRAVITY_AGENTAPI_EXE, CLAUDE_BIN).
  for (const envVar of def.binEnvVars ?? []) {
    const raw = env[envVar]?.trim();
    if (raw !== undefined && raw !== "" && (await isExecutable(raw))) {
      const version = await execVersion(raw);
      return {
        path: raw,
        bin: def.bins[0] ?? def.id,
        ...(version === undefined ? {} : { version }),
      };
    }
  }
  return null;
}

async function probeCli(
  def: CliDef,
  home: string,
  baseDirs: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<AgentProviderInfo & { readonly path?: string }> {
  const extra = def.extraBinDirs?.(home) ?? [];
  const searchDirs = extra.length === 0 ? baseDirs : [...new Set([...extra, ...baseDirs])];
  const found = await resolveBinPath(def, searchDirs, env);
  if (found !== null) {
    return {
      id: def.id,
      name: def.name,
      kind: "cli",
      available: true,
      ...(found.version === undefined ? {} : { version: found.version }),
      detail: found.path,
      path: found.path,
    };
  }

  const detectedMarker = def.configMarkers(home, env).find((marker) => existsSync(marker));
  return {
    id: def.id,
    name: def.name,
    kind: "cli",
    available: false,
    detail:
      detectedMarker !== undefined
        ? (def.installHint ??
          `Detected ${detectedMarker}, but ${def.bins[0] ?? def.id} CLI was not found`)
        : `${def.bins[0] ?? def.id} not found`,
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
let inflightCli: Promise<readonly (AgentProviderInfo & { readonly path?: string })[]> | null = null;
const cacheTtlMs = 300_000;

/** Detects local CLIs (cached and deduplicated across concurrent callers) plus the user-configured HTTP endpoint. */
export async function detectProviders(
  settings: Settings,
  now: () => Date = () => new Date(),
): Promise<DetectedProviders> {
  const ts = now().getTime();
  let cliItems: readonly (AgentProviderInfo & { readonly path?: string })[];
  if (cachedCli !== null && ts - cachedCli.at < cacheTtlMs) {
    cliItems = cachedCli.items;
  } else {
    if (inflightCli === null) {
      const envHome = process.env.HOME?.trim();
      const home = envHome !== undefined && envHome !== "" ? envHome : homedir();
      const baseDirs = commonBinDirs(home, process.env);
      inflightCli = Promise.all(
        cliDefs.map((def) => probeCli(def, home, baseDirs, process.env)),
      ).finally(() => {
        inflightCli = null;
      });
    }
    cliItems = await inflightCli;
    cachedCli = { at: now().getTime(), items: cliItems };
  }

  const baseUrl = settings["agent.http.baseUrl"];
  const model = settings["agent.model"] ?? settings["agent.http.model"];
  const format = settings["agent.http.format"];
  const httpMcp = detectProviderMcp("http", process.env);
  const httpInfo: AgentProviderInfo =
    baseUrl !== null && baseUrl !== ""
      ? {
          id: "http",
          name: `HTTP (${model})`,
          kind: "http",
          available: true,
          detail: `${format} · ${baseUrl}`,
          transport: httpMcp.transport,
          mcpConfigured: httpMcp.mcpConfigured,
          confined: true,
        }
      : {
          id: "http",
          name: "HTTP Endpoint",
          kind: "http",
          available: false,
          detail: "Set agent.http.baseUrl in User Settings",
          transport: httpMcp.transport,
          mcpConfigured: httpMcp.mcpConfigured,
        };

  const providers: AgentProviderInfo[] = [
    ...cliItems.map((item): AgentProviderInfo => {
      const mcp = detectProviderMcp(item.id, process.env, item.version);
      return {
        id: item.id,
        name: item.name,
        kind: item.kind,
        available: item.available,
        ...(item.version === undefined ? {} : { version: item.version }),
        ...(item.detail === undefined ? {} : { detail: item.detail }),
        transport: mcp.transport,
        mcpConfigured: mcp.mcpConfigured,
        confined: isConfined(item.id, item.version),
      };
    }),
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
  inflightCli = null;
}
