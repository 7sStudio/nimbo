// Checks the agent CLIs installed here against their own help: every flag nimbo passes is still there, with the value
// it is given, and none is deprecated. A CLI that is not installed is skipped, or fails when NIMBO_AGENT_CLIS=all.
import { execFile } from "node:child_process";

import { settingsDefaults } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import { buildCliArgs, helpArgs } from "./cliDriver.js";
import { detectProviders } from "./detect.js";

type Provider = keyof typeof helpArgs;

/** Flags whose value is one of a few words the CLI defines, so the help has to name that word too. */
const choiceFlags = new Set([
  "--approval-mode",
  "--format",
  "--mode",
  "--output-format",
  "--permission-mode",
  "--sandbox",
]);

/** The one use of a deprecated flag nimbo still needs: Codex has no other way to be given an MCP server for one run. */
const isNeeded = (provider: Provider, flag: string, values: ReadonlySet<string>): boolean =>
  provider === "codex" && flag === "-c" && [...values].every((v) => v.startsWith("mcp_servers."));

const providers: readonly Provider[] = [
  "claude",
  "antigravity",
  "cursor",
  "codex",
  "gemini",
  "grok",
  "opencode",
];

/** Every flag nimbo starts a CLI with, and the values it gives them, over all modes and access levels; `confined` as
 * nimbo found the version installed. */
function flagsOf(provider: Provider, confined: boolean): ReadonlyMap<string, ReadonlySet<string>> {
  const flags = new Map<string, Set<string>>();
  for (const mode of ["agent", "plan", "ask"] as const)
    for (const access of ["notebook", "workspace", "full"] as const)
      for (const mcpConfigured of [true, false]) {
        const args = buildCliArgs(
          {
            provider,
            mode,
            access,
            mcpConfigured,
            confined,
            systemPrompt: "SYSTEM",
            turnPrompt: "TURN",
            model: "MODEL",
            effort: "high",
            sessionId: "SESSION",
          },
          "mcp.json",
          { command: "node", args: ["mcp.js"] },
        );
        args.forEach((arg, at) => {
          if (!arg.startsWith("-")) return;
          const values = flags.get(arg) ?? new Set();
          const next = args[at + 1];
          if (next !== undefined && !next.startsWith("-")) values.add(next);
          flags.set(arg, values);
        });
      }
  return flags;
}

function helpOf(binary: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve) => {
    // some CLIs print their help to stderr, and some exit with an error after it
    execFile(
      binary,
      [...args],
      { timeout: 25_000, env: { ...process.env, COLUMNS: "200" } },
      (...r) => {
        resolve(`${r[1]}\n${r[2]}`);
      },
    );
  });
}

const word = (text: string): RegExp =>
  new RegExp(`(?<![\\w-])${text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\\w-])`, "u");

/** The help's entry for each flag: the line that defines it and the lines under it, up to the next flag. */
function entriesOf(help: string): readonly { readonly names: string; readonly text: string }[] {
  const entries: { names: string; text: string }[] = [];
  for (const line of help.split(/\r?\n/u)) {
    if (/^ {2,6}-/u.test(line)) {
      // the names end where the description starts, two spaces on
      entries.push({ names: line.trim().split(/ {2,}(?!-)/u)[0] ?? "", text: line });
      continue;
    }
    const last = entries.at(-1);
    if (last !== undefined) last.text += `\n${line}`;
  }
  return entries;
}

describe("the agent CLIs", async () => {
  const { binaries, providers: found } = await detectProviders(settingsDefaults());

  for (const provider of providers) {
    const binary = binaries.get(provider);
    const info = found.find((p) => p.id === provider);
    const version = info?.version ?? "not installed";
    const confined = info?.confined === true;
    it.skipIf(binary === undefined && process.env.NIMBO_AGENT_CLIS !== "all")(
      `${provider} (${version}) still takes every flag nimbo passes`,
      async () => {
        if (binary === undefined) throw new Error(`${provider} is not installed`);
        const help = await helpOf(binary, helpArgs[provider]);
        const entries = entriesOf(help);
        expect(entries.length, `no flags read from the help:\n${help}`).toBeGreaterThan(3);

        const problems: string[] = [];
        for (const [flag, values] of flagsOf(provider, confined)) {
          const entry = entries.find(({ names }) => word(flag).test(names));
          if (entry === undefined) {
            problems.push(`${flag} is gone`);
            continue;
          }
          if (/deprecated/iu.test(entry.text) && !isNeeded(provider, flag, values))
            problems.push(`${flag} is deprecated`);
          for (const value of choiceFlags.has(flag) ? values : [])
            if (!word(value).test(entry.text)) problems.push(`${flag} no longer takes ${value}`);
        }
        expect(problems).toEqual([]);
      },
    );
  }
});
