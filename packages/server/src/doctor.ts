// The daemon side of `doctor`: a process entry the CLI runs with the same Node and finds the way it finds
// the daemon's, which loads what the daemon loads and prints one JSON line: esbuild (bundles and the transform's
// output), TypeScript (the language service), npm, and the package manager notebook installs would use.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";

import { managerFor, managerPath } from "./files/packages/manager.js";

const run = promisify(execFile);

type Check = { readonly ok: boolean; readonly detail: string };

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

async function esbuildCheck(): Promise<Check> {
  try {
    const esbuild = await import("esbuild");
    await esbuild.transform("let a: number = 1", { loader: "ts" });
    return { ok: true, detail: esbuild.version };
  } catch (error) {
    return { ok: false, detail: message(error) };
  }
}

async function typescriptCheck(): Promise<Check> {
  try {
    const ts = await import("typescript");
    return { ok: true, detail: ts.version };
  } catch (error) {
    return { ok: false, detail: message(error) };
  }
}

/** The npm beside the Node running the daemon. */
async function npmCheck(): Promise<Check> {
  const npm = join(dirname(process.execPath), "npm");
  if (!existsSync(npm)) return { ok: false, detail: `no npm beside ${process.execPath}` };
  try {
    const { stdout } = await run(npm, ["--version"], {
      timeout: 20_000,
      env: { ...process.env, PATH: managerPath() },
    });
    return { ok: true, detail: `npm ${stdout.trim()} (${npm})` };
  } catch (error) {
    return { ok: false, detail: message(error) };
  }
}

/** The package manager this folder's notebook installs use: its lockfile's, else the first on PATH. */
async function managerCheck(): Promise<
  Check & { readonly manager: string; readonly path: string }
> {
  const path = managerPath();
  const manager = managerFor(process.cwd(), "auto", path);
  const found = path
    .split(delimiter)
    .map((folder) => join(folder, manager))
    .find((file) => existsSync(file));
  if (found === undefined)
    return { ok: false, manager, path: "", detail: `${manager} is not on PATH` };
  try {
    const { stdout } = await run(found, ["--version"], {
      timeout: 20_000,
      env: { ...process.env, PATH: path },
    });
    return { ok: true, manager, path: found, detail: `${manager} ${stdout.trim()}` };
  } catch (error) {
    return { ok: false, manager, path: found, detail: message(error) };
  }
}

const [esbuild, typescript, npm, packageManager] = await Promise.all([
  esbuildCheck(),
  typescriptCheck(),
  npmCheck(),
  managerCheck(),
]);
// esbuild's service may outlive the checks: the answer is complete once written.
process.stdout.write(`${JSON.stringify({ esbuild, typescript, npm, packageManager })}\n`, () => {
  process.exit(0);
});
