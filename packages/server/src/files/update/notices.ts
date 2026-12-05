// The licence files a release ships beside its app (LICENSE, NOTICE, THIRD-PARTY-NOTICES.txt), which About links to:
// served below /ui/notices/ by their fixed names only, from the version's folder, or the folder above it, where
// Homebrew moves a formula's LICENSE and NOTICE.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const names = ["LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.txt"] as const;

/** Where the page opens a notice, below /ui/. */
const noticePath = (name: string): string => `notices/${name}`;

const fileOf = (folder: string, name: string): string | undefined =>
  [join(folder, name), join(dirname(folder), name)].find((path) => existsSync(path));

/** The notices `folder` holds, with the page's path to each. */
export const noticesIn = (folder: string): { name: string; path: string }[] =>
  names
    .filter((name) => fileOf(folder, name) !== undefined)
    .map((name) => ({ name, path: `/ui/${noticePath(name)}` }));

/** The notice `rest` names (a path below /ui/), as plain text; undefined for any other path. */
export async function noticeFile(
  folder: string,
  rest: string,
): Promise<{ readonly body: Buffer; readonly type: string } | undefined> {
  const name = names.find((each) => rest === noticePath(each));
  const file = name === undefined ? undefined : fileOf(folder, name);
  if (file === undefined) return undefined;
  try {
    return { body: await readFile(file), type: "text/plain; charset=utf-8" };
  } catch {
    return undefined;
  }
}
