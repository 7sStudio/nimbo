// Detects and installs Nimbo MCP server entries in external agent CLI config files safely (atomic, symlink-safe).
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { lstat, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentProviderId } from "@jsnb/core";
import { productName } from "@jsnb/core";

import { isSymlink, writeFileAtomically } from "./atomicFile.js";

export type McpCommand = {
  readonly command: string;
  readonly args: readonly string[];
};

export type ProviderMcpStatus = {
  readonly transport: "mcp" | "cli";
  readonly mcpConfigured: boolean;
};

type McpConfigTarget = {
  readonly path: string;
  readonly containerKey: "mcpServers" | "mcp";
  readonly format: "standard" | "opencode";
};

function resolveHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.HOME?.trim() ?? env.USERPROFILE?.trim();
  return explicit !== undefined && explicit !== "" ? explicit : homedir();
}

/** Resolves the MCP stdio command: sibling built @jsnb/mcp (monorepo or bundled npm tarball), else `nimbo mcp`. */
export function resolveMcpCommand(toolMode?: "core" | "readonly" | "all"): McpCommand {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../../../mcp/dist/main.js"),
    resolve(here, "../../../../mcp/dist/main.js"),
    resolve(here, "../../../../@jsnb/mcp/dist/main.js"),
  ];
  const toolArg = toolMode === undefined ? [] : [`--tools=${toolMode}`];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { command: process.execPath, args: [candidate, ...toolArg] };
    }
  }
  return { command: "nimbo", args: ["mcp", ...toolArg] };
}

/** The command a config file keeps: an installed nimbo's launcher, which an upgrade leaves where it is, unlike the
 * folder of the version that runs now. */
function lastingMcpCommand(env: NodeJS.ProcessEnv): McpCommand {
  const now = resolveMcpCommand();
  if (now.args[0]?.includes("node_modules") !== true) return now;
  const launcher = (env.PATH ?? "")
    .split(delimiter)
    .filter((folder) => isAbsolute(folder))
    .map((folder) => join(folder, productName))
    .find((path) => existsSync(path));
  return launcher === undefined ? now : { command: launcher, args: ["mcp"] };
}

function targetFor(provider: AgentProviderId, env: NodeJS.ProcessEnv): McpConfigTarget | null {
  const home = resolveHomeDir(env);
  if (provider === "antigravity") {
    return {
      path: join(home, ".gemini", "config", "mcp_config.json"),
      containerKey: "mcpServers",
      format: "standard",
    };
  }
  if (provider === "cursor") {
    return {
      path: join(home, ".cursor", "mcp.json"),
      containerKey: "mcpServers",
      format: "standard",
    };
  }
  if (provider === "opencode") {
    return {
      path: join(home, ".config", "opencode", "opencode.json"),
      containerKey: "mcp",
      format: "opencode",
    };
  }
  return null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether what the entry starts exists: an upgrade that removed the version it was written by leaves it dead. */
function stillThere(entry: Record<string, unknown>): boolean {
  const words = [entry.command, entry.args].flat();
  return words.every((word) => typeof word !== "string" || !isAbsolute(word) || existsSync(word));
}

function hasNimboEntrySync(target: McpConfigTarget): boolean {
  try {
    const stats = lstatSync(target.path);
    if (stats.isSymbolicLink() || !stats.isFile()) return false;
    const raw: unknown = JSON.parse(readFileSync(target.path, "utf8"));
    if (!isRecord(raw)) return false;
    const container = raw[target.containerKey];
    if (!isRecord(container)) return false;
    return isRecord(container.nimbo) && stillThere(container.nimbo);
  } catch {
    return false;
  }
}

/** OpenCode from 2.0 on runs a turn in a server of its own, with the MCP servers and the permissions it is given. */
const isOpenCode2 = (provider: AgentProviderId, version: string | undefined): boolean =>
  provider === "opencode" && Number(/(\d+)\./u.exec(version ?? "")?.[1] ?? 0) >= 2;

/**
 * Whether nimbo can keep `provider` to the notebook's tools. The others run what they like once they may act without
 * asking, which a turn with no one at its terminal needs: Antigravity's auto mode writes files, Cursor, Gemini and Grok
 * take all or nothing.
 */
export const isConfined = (provider: AgentProviderId, version?: string): boolean =>
  provider === "claude" ||
  provider === "codex" ||
  provider === "http" ||
  isOpenCode2(provider, version);

/** Detects whether a provider communicates over Nimbo MCP or falls back to the Nimbo CLI. */
export function detectProviderMcp(
  provider: AgentProviderId,
  env: NodeJS.ProcessEnv = process.env,
  version?: string,
): ProviderMcpStatus {
  if (isConfined(provider, version)) return { transport: "mcp", mcpConfigured: true };
  const target = targetFor(provider, env);
  if (target === null) {
    return { transport: "cli", mcpConfigured: false };
  }
  const configured = hasNimboEntrySync(target);
  return { transport: configured ? "mcp" : "cli", mcpConfigured: configured };
}

async function hasSymlinkInRelativeParents(home: string, targetPath: string): Promise<boolean> {
  let cursor = dirname(targetPath);
  const resolvedHome = resolve(home);
  while (cursor.length > resolvedHome.length && cursor.startsWith(resolvedHome)) {
    try {
      if ((await lstat(cursor)).isSymbolicLink()) return true;
    } catch {
      // Directory does not exist yet; will be created.
    }
    const next = dirname(cursor);
    if (next === cursor) break;
    cursor = next;
  }
  return false;
}

/** Safely merges a `nimbo` stdio MCP entry into the provider's config file without clobbering existing servers. */
export async function installProviderMcp(
  provider: AgentProviderId,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ readonly ok: boolean; readonly detail: string }> {
  if (provider === "claude" || provider === "codex" || provider === "http") {
    return { ok: true, detail: "MCP is already wired automatically for this provider." };
  }
  const target = targetFor(provider, env);
  if (target === null) {
    return {
      ok: false,
      detail: `Provider "${provider}" does not support automatic MCP config; it runs via the Nimbo CLI.`,
    };
  }

  const home = resolveHomeDir(env);
  if ((await isSymlink(target.path)) || (await hasSymlinkInRelativeParents(home, target.path))) {
    return {
      ok: false,
      detail: `Refused to write ${target.path} because it or a parent directory is a symbolic link.`,
    };
  }

  let rootObj: Record<string, unknown> = {};
  try {
    const existingText = await readFile(target.path, "utf8");
    if (existingText.trim() !== "") {
      const parsed: unknown = JSON.parse(existingText);
      if (!isRecord(parsed)) {
        return {
          ok: false,
          detail: `Existing config at ${target.path} is not a JSON object; edit it manually.`,
        };
      }
      rootObj = { ...parsed };
    }
  } catch (error: unknown) {
    const code: unknown = error instanceof Error ? Reflect.get(error, "code") : undefined;
    if (code !== "ENOENT") {
      return {
        ok: false,
        detail: `Could not parse existing config at ${target.path}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  const existingContainer = rootObj[target.containerKey];
  if (existingContainer !== undefined && !isRecord(existingContainer)) {
    return {
      ok: false,
      detail: `Existing "${target.containerKey}" in ${target.path} is not a JSON object.`,
    };
  }

  const mcp = lastingMcpCommand(env);
  const entry =
    target.format === "opencode"
      ? { type: "local", command: [mcp.command, ...mcp.args], enabled: true }
      : { command: mcp.command, args: [...mcp.args] };

  const merged: Record<string, unknown> = {
    ...rootObj,
    [target.containerKey]: {
      ...(existingContainer ?? {}),
      nimbo: entry,
    },
  };

  await mkdir(dirname(target.path), { recursive: true });
  await writeFileAtomically(target.path, `${JSON.stringify(merged, null, 2)}\n`, 0o600);
  return { ok: true, detail: `Configured Nimbo MCP in ${target.path}.` };
}
