// `doctor`: check this nimbo installation (runtime, components, PATH, workspace package manager).
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { productCommit, productName, productVersion } from "@jsnb/core";
import { z } from "zod";

import { agentOf, declarationText } from "../daemon/agent.js";
import { uiArguments } from "../daemon/ui.js";
import type { ExitCode } from "../errors/exit.js";
import { exitCodes } from "../errors/exit.js";
import { writeHelp } from "../io/helpPage.js";
import type { Io } from "../io/io.js";
import { write } from "../io/io.js";
import type { Screen } from "../io/screen.js";
import { withScreen } from "../io/screen.js";
import { isVulnerableNode26 } from "../io/nodeVersion.js";
import type { Shortcut } from "./shortcut.js";
import { readShortcut } from "./shortcut.js";

const run = promisify(execFile);

const help = `${productName} doctor: check this install

Reports runtime (Node, UI build, caller identity), components (esbuild, TypeScript), PATH, and the workspace's package manager. Exits 1 when something is broken; a warning alone is exit 0.

Flags:
  --json            print the checks as JSON
`;

type Level = "ok" | "warn" | "fail";
type Group = "Runtime" | "Components" | "PATH" | "This folder";
const groups: readonly Group[] = ["Runtime", "Components", "PATH", "This folder"];

type Check = {
  readonly group: Group;
  readonly name: string;
  readonly level: Level;
  readonly detail: string;
  readonly fix?: string;
};

const Probe = z.object({
  esbuild: z.object({ ok: z.boolean(), detail: z.string() }),
  typescript: z.object({ ok: z.boolean(), detail: z.string() }),
  npm: z.object({ ok: z.boolean(), detail: z.string() }).optional(),
  packageManager: z.object({
    ok: z.boolean(),
    detail: z.string(),
    path: z.string(),
    manager: z.string().optional(),
  }),
});

const level = (ok: boolean, warn = false): Level => (ok ? (warn ? "warn" : "ok") : "fail");

const failed = (name: string, detail: string): Check[] => [
  { group: "Runtime", name, level: "fail", detail, fix: `reinstall ${productName}` },
];

function folderManager(packageManager: z.infer<typeof Probe>["packageManager"]): Check {
  const manager = packageManager.manager ?? "the package manager";
  if (packageManager.ok) {
    const detail = `${packageManager.detail} (${packageManager.path})`;
    return { group: "This folder", name: "package manager", level: "ok", detail };
  }
  return {
    group: "This folder",
    name: "package manager",
    level: "warn",
    detail: `${packageManager.detail}: notebook installs here need it`,
    fix: `install ${manager}, or set packages.manager (${productName} config set packages.manager npm)`,
  };
}

function probeChecks(probe: z.infer<typeof Probe>): Check[] {
  const { esbuild, typescript, npm } = probe;
  const component = (name: string, ok: boolean, detail: string, warn = false): Check => ({
    group: "Components",
    name,
    level: level(ok, warn),
    detail,
  });
  return [
    ...(npm === undefined
      ? []
      : [{ group: "Runtime" as const, name: "npm", level: level(npm.ok), detail: npm.detail }]),
    component("esbuild", esbuild.ok, esbuild.detail),
    component("typescript", typescript.ok, typescript.detail),
    folderManager(probe.packageManager),
  ];
}

async function daemonSide(io: Io): Promise<Check[]> {
  let entry: string;
  try {
    entry = fileURLToPath(import.meta.resolve("@jsnb/server/doctor"));
  } catch (error) {
    return failed("daemon", `the daemon's package cannot be found (${String(error)})`);
  }
  try {
    const options = { cwd: io.cwd, env: { ...io.env }, timeout: 120_000 };
    const { stdout } = await run(io.execPath, [entry], options);
    return probeChecks(Probe.parse(JSON.parse(stdout)));
  } catch (error) {
    return failed(
      "daemon",
      `the daemon's checks failed: ${error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error)}`,
    );
  }
}

function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (process.platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function onPath(name: string, path: string): string | undefined {
  return path
    .split(delimiter)
    .filter((folder) => folder !== "")
    .map((folder) => join(folder, name))
    .find((file) => isExecutableFile(file));
}

async function cliSide(io: Io): Promise<Check[]> {
  const nodeMajor = Number.parseInt(process.versions.node, 10);
  const vulnerableNode = isVulnerableNode26(process.versions.node);
  const ui = await uiArguments(io.env, "doctor").catch(() => []);
  const found = onPath(productName, io.env.PATH ?? "");
  const commit = productCommit === "" ? "" : ` (${productCommit})`;
  return [
    { group: "Runtime", name: "version", level: "ok", detail: `${productVersion}${commit}` },
    {
      group: "Runtime",
      name: "node",
      level: level(nodeMajor >= 24, vulnerableNode),
      detail: vulnerableNode
        ? `${process.versions.node} (${io.execPath}) — vulnerable to CVE-2026-143945 (JSON.parse use-after-free)`
        : `${process.versions.node} (${io.execPath})`,
      ...(vulnerableNode
        ? { fix: "upgrade Node.js to 26.15.1 or later (or use Node 24 LTS)" }
        : {}),
    },
    {
      group: "Runtime",
      name: "calls as",
      level: "ok",
      detail: declarationText(agentOf(io)),
    },
    {
      group: "Runtime",
      name: "ui",
      level: level(ui.length > 0),
      detail: ui[1] ?? "no built UI found",
      ...(ui.length > 0 ? {} : { fix: `reinstall ${productName}` }),
    },
    {
      group: "PATH",
      name: "path",
      level: level(true, found === undefined),
      detail: found ?? `${productName} is not on PATH`,
    },
  ];
}

const plural = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

const tone = { ok: "ok", warn: "warn", fail: "fail" } as const;

async function showGroup(screen: Screen, group: Group, checks: readonly Check[], width: number) {
  await screen.line();
  await screen.heading(group);
  for (const check of checks) {
    const plain = screen.path(check.detail);
    const detail = plain.replaceAll(" → ", ` ${screen.mark("arrow")} `);
    const mark = `  ${screen.mark(tone[check.level])} `;
    if (6 + width + plain.length > screen.columns) {
      await screen.line(`${mark}${screen.dim(check.name)}`);
      await screen.line(`      ${detail}`);
    } else {
      await screen.line(`${mark}${screen.dim(check.name.padEnd(width))}  ${detail}`);
    }
    if (check.fix !== undefined) {
      await screen.line(`      ${screen.mark("arrow")} ${screen.accent(check.fix)}`);
    }
  }
}

async function summary(screen: Screen, checks: readonly Check[]): Promise<void> {
  const failures = checks.filter((check) => check.level === "fail").length;
  const warnings = checks.filter((check) => check.level === "warn").length;
  await screen.line();
  if (failures + warnings === 0) {
    await screen.callout("ok", `All ${String(checks.length)} checks passed.`);
    return;
  }
  const parts = [
    ...(failures > 0 ? [plural(failures, "check failed", "checks failed")] : []),
    ...(warnings > 0 ? [plural(warnings, "check needs attention", "checks need attention")] : []),
  ];
  await screen.callout(failures > 0 ? "fail" : "warn", `${parts.join(", ")}.`);
}

async function show(screen: Screen, checks: readonly Check[]): Promise<void> {
  const width = Math.max(...checks.map((check) => check.name.length));
  await screen.heading(`${productName} doctor`);
  for (const group of groups) {
    const inGroup = checks.filter((check) => check.group === group);
    if (inGroup.length > 0) await showGroup(screen, group, inGroup, width);
  }
  await summary(screen, checks);
}

async function runDoctor(argv: readonly string[], io: Io): Promise<ExitCode> {
  const args = readShortcut("doctor", argv, {}, { min: 0, max: 0 });
  if (args.help) {
    await writeHelp(io, "stdout", help);
    return exitCodes.ok;
  }
  const checks = [...(await cliSide(io)), ...(await daemonSide(io))];
  const ok = checks.every((check) => check.level !== "fail");
  if (args.json) {
    const plain = checks.map(({ group, name, level: checked, detail, fix }) => ({
      group,
      name,
      level: checked,
      detail,
      ...(fix === undefined ? {} : { fix }),
    }));
    await write(io.stdout, `${JSON.stringify({ ok, checks: plain })}\n`);
  } else {
    await withScreen(io, "doctor", { yes: true }, (screen) => show(screen, checks));
  }
  return ok ? exitCodes.ok : exitCodes.runError;
}

export const doctorShortcut: Shortcut = {
  name: "doctor",
  summary: "check this install and say how to fix what is broken",
  help,
  run: runDoctor,
};
