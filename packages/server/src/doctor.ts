// The daemon side of `doctor`: a process entry the CLI runs with the same Node and finds the way it finds
// the daemon's, which loads what the daemon loads and prints one JSON line: esbuild (bundles and the transform's
// output), TypeScript (the language service), npm, and the package manager notebook installs would use.
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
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

function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (process.platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findExecutableOnPath(name: string, pathEnv: string): string | undefined {
  return pathEnv
    .split(delimiter)
    .filter((folder) => folder !== "")
    .map((folder) => join(folder, name))
    .find((file) => isExecutableFile(file));
}

/** The npm beside the Node running the daemon, falling back to PATH. */
async function npmCheck(): Promise<Check> {
  const path = managerPath();
  const beside = join(dirname(process.execPath), "npm");
  const npm = isExecutableFile(beside) ? beside : findExecutableOnPath("npm", path);
  if (npm === undefined)
    return { ok: false, detail: `no npm beside ${process.execPath} or on PATH` };
  try {
    const { stdout } = await run(npm, ["--version"], {
      timeout: 20_000,
      env: { ...process.env, PATH: path },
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
  const found = findExecutableOnPath(manager, path);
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
