// git's text driver for notebooks: `diff.nimbo.textconv` (the command git runs on a notebook's blob, the running
// nimbo's own `textconv`) and `diff.nimbo.xfuncname` in the repository's config, and `*.jsnb diff=nimbo` in the
// repository's info/attributes. All three stay on this machine and never show as a change in the repository; each
// person's nimbo installs them for its own clone. The daemon's own reads run with --no-textconv and never use it.
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

import { productName, textconvDriver, textconvFuncname } from "@jsnb/core";

import type { GitContext } from "./context.js";
import { required } from "./context.js";
import type { RepoLocation } from "./status.js";

export type TextconvState = {
  readonly installed: boolean;
  readonly command: string | null;
  readonly attributes: boolean;
  readonly attributesFile: string | null;
};

/** The program and the CLI entry the command git runs is made of: the running nimbo's own. */
export type TextconvLauncher = {
  readonly node: string;
  readonly entry: string | undefined;
};

const section = `diff.${textconvDriver}`;
const attributesLine = `*.jsnb diff=${textconvDriver}`;
const ourLine = new RegExp(`^\\*\\.jsnb\\s+diff=${textconvDriver}\\s*$`, "u");
const checkTimeoutMs = 10_000;

/** A word as the shell git runs the command with reads it: bare when it is safe, else in single quotes. */
const shellWord = (word: string): string =>
  /^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

const isFile = (path: string): Promise<boolean> =>
  stat(path).then(
    (info) => info.isFile(),
    () => false,
  );

/** The command for `launcher`, once it has shown it runs: its textconv on a file that is not a notebook (the entry
 * itself) exits 0. Undefined when there is no entry or it does not run, so a command that cannot run is never
 * installed. */
export async function textconvCommand(launcher: TextconvLauncher): Promise<string | undefined> {
  const { node, entry } = launcher;
  if (entry === undefined || !isAbsolute(entry) || !isAbsolute(node)) return undefined;
  if (!(await isFile(node)) || !(await isFile(entry))) return undefined;
  const runs = await new Promise<boolean>((done) => {
    execFile(
      node,
      [entry, "textconv", entry],
      { timeout: checkTimeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
      (error) => {
        done(error === null);
      },
    );
  });
  if (!runs) return undefined;
  // once this nimbo's folder is gone (an upgrade, an uninstall) git still diffs the notebook, as the file itself
  const script = `${shellWord(node)} ${shellWord(entry)} textconv "$1" 2>/dev/null || cat "$1"`;
  return `sh -c ${shellWord(script)} ${productName}`;
}

/** The repository's info/attributes: shared by its linked worktrees, wherever its git dir is. */
async function attributesPathOf(context: GitContext, found: RepoLocation): Promise<string> {
  const run = await context.run(found.top, ["rev-parse", "--git-path", "info/attributes"], {
    read: true,
  });
  return resolve(found.top, run.stdout.toString("utf8").trim());
}

const linesOf = (text: string): string[] =>
  text.split("\n").map((line) => line.replace(/\r$/u, ""));

export async function textconvStatus(context: GitContext): Promise<TextconvState> {
  return stateOf(context, await required(context));
}

async function stateOf(context: GitContext, found: RepoLocation): Promise<TextconvState> {
  const read = { read: true, allowFailure: true } as const;
  const path = await attributesPathOf(context, found);
  const [config, attribute, file] = await Promise.all([
    context.run(found.top, ["config", "--local", "--get", `${section}.textconv`], read),
    context.run(found.top, ["check-attr", "diff", "--", `${found.prefix}notebook.jsnb`], read),
    readFile(path, "utf8").catch(() => undefined),
  ]);
  const command = config.code === 0 ? config.stdout.toString("utf8").trim() : "";
  const attributes = attribute.stdout.toString("utf8").trim().endsWith(`: diff: ${textconvDriver}`);
  const ours = file !== undefined && linesOf(file).some((line) => ourLine.test(line));
  return {
    installed: command !== "" && attributes,
    command: command === "" ? null : command,
    attributes,
    attributesFile: ours ? path : null,
  };
}

async function configValue(context: GitContext, found: RepoLocation, key: string) {
  const run = await context.run(found.top, ["config", "--local", "--get", key], {
    read: true,
    allowFailure: true,
  });
  return run.code === 0 ? run.stdout.toString("utf8").replace(/\n$/u, "") : undefined;
}

/** Sets the config and adds the attributes line once, each only where it differs, so a start that finds the driver in
 * place writes nothing and a command left by a moved or upgraded nimbo is rewritten. */
export async function installTextconv(
  context: GitContext,
  found: RepoLocation,
  command: string,
): Promise<void> {
  const wanted = [
    [`${section}.textconv`, command],
    [`${section}.xfuncname`, textconvFuncname],
  ] as const;
  for (const [key, value] of wanted) {
    if ((await configValue(context, found, key)) !== value)
      await context.run(found.top, ["config", "--local", key, value]);
  }
  const path = await attributesPathOf(context, found);
  const file = await readFile(path, "utf8").catch(() => undefined);
  if (file !== undefined && linesOf(file).some((line) => ourLine.test(line))) return;
  await mkdir(dirname(path), { recursive: true });
  const before =
    file === undefined || file === "" || file.endsWith("\n") ? (file ?? "") : `${file}\n`;
  await writeFile(path, `${before}${attributesLine}\n`);
}

/** Takes back the config's diff.nimbo section and our attributes line, the person's other lines kept; the file goes
 * only when nothing else is left in it. */
export async function removeTextconv(context: GitContext, found: RepoLocation): Promise<void> {
  if (
    (await configValue(context, found, `${section}.textconv`)) !== undefined ||
    (await configValue(context, found, `${section}.xfuncname`)) !== undefined
  )
    await context.run(found.top, ["config", "--local", "--remove-section", section], {
      allowFailure: true,
    });
  const path = await attributesPathOf(context, found);
  const file = await readFile(path, "utf8").catch(() => undefined);
  if (file === undefined) return;
  const lines = file.split("\n");
  const kept = lines.filter((line) => !ourLine.test(line.replace(/\r$/u, "")));
  if (kept.length === lines.length) return;
  const text = kept.join("\n");
  if (text.trim() === "") await rm(path, { force: true });
  else await writeFile(path, text);
}
