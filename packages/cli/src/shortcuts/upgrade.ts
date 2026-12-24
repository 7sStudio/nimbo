// `upgrade` (alias `update`): upgrade nimbo via the package manager that installed it.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { productName, productPackage, productVersion } from "@jsnb/core";

import type { ExitCode } from "../errors/exit.js";
import { exitCodes } from "../errors/exit.js";
import { writeHelp } from "../io/helpPage.js";
import type { Io } from "../io/io.js";
import { write } from "../io/io.js";
import type { Shortcut } from "./shortcut.js";
import { readShortcut } from "./shortcut.js";

type InstallMethod = "homebrew" | "pnpm" | "yarn" | "bun" | "npm" | "source";

export type UpgradePlan = {
  readonly method: InstallMethod;
  readonly command: string;
  readonly args: readonly string[];
};

const help = `${productName} upgrade: upgrade ${productName} via its package manager

Detects how ${productName} was installed (Homebrew, npm, pnpm, yarn, or bun) and runs that package manager's upgrade command.
Alias: ${productName} update

Flags:
  --dry-run         show the detected install method and upgrade command without running it
  --json            print the detected plan (and exit status) as JSON

Examples:
  ${productName} upgrade
  ${productName} update --dry-run
`;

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

/** Detects how this CLI binary was installed from its resolved file path. */
export function detectInstallMethod(modulePath: string): UpgradePlan {
  const normalized = modulePath.replaceAll("\\", "/");
  if (normalized.includes("/Cellar/nimbo/")) {
    return { method: "homebrew", command: "brew", args: ["upgrade", "7sStudio/nimbo/nimbo"] };
  }
  if (normalized.includes("/pnpm/global/")) {
    return { method: "pnpm", command: "pnpm", args: ["add", "-g", `${productPackage}@latest`] };
  }
  if (normalized.includes("/yarn/global/")) {
    return { method: "yarn", command: "yarn", args: ["global", "add", `${productPackage}@latest`] };
  }
  if (normalized.includes("/.bun/install/global/")) {
    return { method: "bun", command: "bun", args: ["add", "-g", `${productPackage}@latest`] };
  }
  if (isGlobalNpmPath(normalized)) {
    return { method: "npm", command: "npm", args: ["install", "-g", `${productPackage}@latest`] };
  }
  return { method: "source", command: "", args: [] };
}

function currentModulePath(): string {
  const file = fileURLToPath(import.meta.url);
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

function runUpgradeCommand(plan: UpgradePlan, io: Io, quiet: boolean): Promise<number> {
  return new Promise((resolve) => {
    const child = io.spawn(plan.command, plan.args, {
      cwd: io.cwd,
      env: { ...io.env },
      stdio: quiet ? "ignore" : "inherit",
    });
    child.once("error", () => {
      resolve(127);
    });
    child.once("close", (code) => {
      resolve(code ?? 1);
    });
  });
}

export async function runUpgrade(
  argv: readonly string[],
  io: Io,
  modulePath = currentModulePath(),
): Promise<ExitCode> {
  const args = readShortcut(
    "upgrade",
    argv,
    { "dry-run": { type: "boolean" } },
    { min: 0, max: 0 },
  );
  if (args.help) {
    await writeHelp(io, "stdout", help);
    return exitCodes.ok;
  }
  const dryRun = args.values["dry-run"] === true;
  const plan = detectInstallMethod(modulePath);
  const fullCommand = plan.command === "" ? "" : [plan.command, ...plan.args].join(" ");

  if (plan.method === "source") {
    if (args.json) {
      await write(
        io.stdout,
        `${JSON.stringify({
          method: plan.method,
          currentVersion: productVersion,
          command: "",
          args: [],
          dryRun,
        })}\n`,
      );
    } else {
      await write(
        io.stdout,
        `${productName} ${productVersion} is running from a local source checkout.\nPull and rebuild with: git pull && pnpm install && pnpm build\n`,
      );
    }
    return exitCodes.ok;
  }

  if (dryRun) {
    if (args.json) {
      await write(
        io.stdout,
        `${JSON.stringify({
          method: plan.method,
          currentVersion: productVersion,
          command: plan.command,
          args: plan.args,
          dryRun: true,
        })}\n`,
      );
    } else {
      await write(
        io.stdout,
        `Detected ${plan.method} install (${productName} ${productVersion}).\nWould run: ${fullCommand}\n`,
      );
    }
    return exitCodes.ok;
  }

  if (!args.json) {
    await write(
      io.stdout,
      `Upgrading ${productName} ${productVersion} via ${plan.method}: ${fullCommand}\n`,
    );
  }
  const code = await runUpgradeCommand(plan, io, args.json);
  if (args.json) {
    await write(
      io.stdout,
      `${JSON.stringify({
        method: plan.method,
        currentVersion: productVersion,
        command: plan.command,
        args: plan.args,
        dryRun: false,
        exitCode: code,
      })}\n`,
    );
  } else if (code === 127) {
    await write(
      io.stderr,
      `Could not run "${plan.command}". Make sure ${plan.command} is on your PATH, or run: ${fullCommand}\n`,
    );
  }
  return code === 0 ? exitCodes.ok : exitCodes.failure;
}

export const upgradeShortcut: Shortcut = {
  name: "upgrade",
  summary: `upgrade ${productName} via its package manager (alias: update)`,
  help,
  run: (argv, io) => runUpgrade(argv, io),
};
