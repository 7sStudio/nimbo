// git's text driver for notebooks: `diff.nimbo.textconv` (the command git runs on a notebook's blob, `nimbo textconv`)
// and `diff.nimbo.xfuncname` in the repository's own config, and `*.jsnb diff=nimbo` in the workspace folder's
// .gitattributes. The config stays on this machine; the attributes line can be committed, and a clone without the
// config diffs notebooks as plain JSON, as before. The daemon's own reads run with --no-textconv and never use it.
import { constants } from "node:fs";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";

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

const section = `diff.${textconvDriver}`;
const attributesLine = `*.jsnb diff=${textconvDriver}`;
const ourLine = new RegExp(`^\\*\\.jsnb\\s+diff=${textconvDriver}\\s*$`, "u");

/** A word as the shell reads it: bare when it is safe, else in single quotes. */
const shellWord = (word: string): string =>
  /^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/** The launcher on the daemon's PATH, absolute, so git finds it whatever PATH the program running git has; else the
 * bare name. */
async function defaultCommand(): Promise<string> {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir === "") continue;
    const candidate = join(dir, productName);
    const runs = await access(candidate, constants.X_OK).then(
      () => true,
      () => false,
    );
    if (runs) return `${shellWord(candidate)} textconv`;
  }
  return `${productName} textconv`;
}

const attributesPath = (context: GitContext) => join(context.root, ".gitattributes");

async function readAttributes(context: GitContext): Promise<string | undefined> {
  return readFile(attributesPath(context), "utf8").catch(() => undefined);
}

export async function textconvStatus(context: GitContext): Promise<TextconvState> {
  const found = await required(context);
  return stateOf(context, found);
}

async function stateOf(context: GitContext, found: RepoLocation): Promise<TextconvState> {
  const read = { read: true, allowFailure: true } as const;
  const [config, attribute, file] = await Promise.all([
    context.run(found.top, ["config", "--local", "--get", `${section}.textconv`], read),
    context.run(found.top, ["check-attr", "diff", "--", `${found.prefix}notebook.jsnb`], read),
    readAttributes(context),
  ]);
  const command = config.code === 0 ? config.stdout.toString("utf8").trim() : "";
  const attributes = attribute.stdout.toString("utf8").trim().endsWith(`: diff: ${textconvDriver}`);
  const ours = file?.split(/\r?\n/u).some((line) => ourLine.test(line)) === true;
  return {
    installed: command !== "" && attributes,
    command: command === "" ? null : command,
    attributes,
    attributesFile: ours ? ".gitattributes" : null,
  };
}

export async function textconvInstall(
  context: GitContext,
  input: { readonly command?: string | undefined },
): Promise<TextconvState> {
  const found = await required(context);
  const command = input.command ?? (await defaultCommand());
  await context.run(found.top, ["config", "--local", `${section}.textconv`, command]);
  await context.run(found.top, ["config", "--local", `${section}.xfuncname`, textconvFuncname]);
  if (!(await stateOf(context, found)).attributes) {
    const file = (await readAttributes(context)) ?? "";
    const joined = file === "" || file.endsWith("\n") ? file : `${file}\n`;
    await writeFile(attributesPath(context), `${joined}${attributesLine}\n`);
  }
  return stateOf(context, found);
}

export async function textconvUninstall(context: GitContext): Promise<TextconvState> {
  const found = await required(context);
  await context.run(found.top, ["config", "--local", "--remove-section", section], {
    allowFailure: true,
  });
  const file = await readAttributes(context);
  if (file !== undefined) {
    const kept = file.split("\n").filter((line) => !ourLine.test(line.replace(/\r$/u, "")));
    const text = kept.join("\n");
    if (text.trim() === "") await rm(attributesPath(context), { force: true });
    else if (text !== file) await writeFile(attributesPath(context), text);
  }
  return stateOf(context, found);
}
