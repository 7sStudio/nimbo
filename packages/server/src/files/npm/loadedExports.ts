// The keys of what CommonJS files export once they ran, for the names a static reading misses: lodash
// assigns its exports inside an IIFE, moment and classnames are UMD wrappers, debug builds its object in a function.
// The files run in a Node child of their own, never in the daemon: under the permission model (reads only; no write,
// network, child process, worker or addon), with an environment of NODE_ENV alone, a heap limit and a time limit,
// killed when its build is cancelled. Only the own enumerable keys of an object or function are reported, never a
// getter's value. A file that throws, a child that fails, exits early or runs past its limit gives no names.
import { spawn } from "node:child_process";

/** How long one child may run: a package that loads slower than this is read by the lexer alone. */
const loadMs = 5_000;

/** What one file may add: far above any package's surface (lodash's is about 300). */
const maxNames = 5_000;
const maxNameLength = 256;

// Runs in the child: everything it needs is taken before a package can replace it.
const script = `"use strict";
const { createRequire } = require("node:module");
const keys = Object.keys;
const send = process.send.bind(process);
const exit = process.exit.bind(process);
const files = JSON.parse(process.argv[1]);
const found = {};
for (const file of files) {
  try {
    const value = createRequire(file)(file);
    found[file] = value !== null && (typeof value === "object" || typeof value === "function") ? keys(value) : [];
  } catch {
    found[file] = null;
  }
}
send({ nimboLoaded: found }, () => exit(0));
`;

/** The names a message from the child gives `file`: strings that can name an export, capped. */
function namesIn(message: unknown, file: string): string[] {
  const found: unknown = Reflect.get(Object(Reflect.get(Object(message), "nimboLoaded")), file);
  if (!Array.isArray(found)) return [];
  return found
    .filter(
      (name): name is string =>
        typeof name === "string" && name.length <= maxNameLength && name.isWellFormed(),
    )
    .slice(0, maxNames);
}

/**
 * The keys each of `files` (real paths of CommonJS files) exports once required in a child Node; a file with none
 * found is left out. Never rejects.
 */
export function loadedNames(
  files: readonly string[],
  signal: AbortSignal,
): Promise<Map<string, string[]>> {
  const names = new Map<string, string[]>();
  if (files.length === 0 || signal.aborted) return Promise.resolve(names);
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        "--permission",
        "--allow-fs-read=*",
        "--max-old-space-size=512",
        "-e",
        script,
        JSON.stringify(files),
      ],
      { stdio: ["ignore", "ignore", "ignore", "ipc"], env: { NODE_ENV: "development" } },
    );
    let message: unknown;
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      for (const file of files) {
        const found = namesIn(message, file);
        if (found.length > 0) names.set(file, found);
      }
      resolve(names);
    };
    const stop = (): void => {
      message = undefined;
      done();
    };
    const timer = setTimeout(stop, loadMs);
    signal.addEventListener("abort", stop, { once: true });
    child.once("message", (sent) => {
      message = sent;
    });
    child.once("error", stop);
    child.once("close", done); // after the IPC channel closed, so a message sent before the exit has arrived
  });
}
