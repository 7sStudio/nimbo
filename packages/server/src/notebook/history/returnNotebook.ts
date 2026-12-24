// A deleted notebook's file written again from what history kept of it, never over a file that is there: `-2`, `-3` and
// so on are added to its name.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { DocumentCell } from "@jsnb/core";
import { NotebookExists, serializeForPath } from "@jsnb/core";

import { notebookPath } from "../../files/notebooks/notebookFile.js";
import { serverVersion } from "../../files/version.js";
import { emptyHeader } from "../session/fileForm.js";

const codeOf = (error: unknown): unknown =>
  error instanceof Error ? Reflect.get(error, "code") : undefined;

const maxTries = 1000;

const numbered = (ref: string, tried: number): string =>
  tried === 0 ? ref : ref.replace(/(\.nimbo\.ts|\.jsnb)$/u, `-${String(tried + 1)}$1`);

/** Writes `cells` as the notebook `ref`; answers the ref it got. */
export async function writeReturned(
  root: string,
  ref: string,
  cells: readonly DocumentCell[],
): Promise<string> {
  const { version, extra } = emptyHeader();
  for (let tried = 0; tried < maxTries; tried += 1) {
    const free = numbered(ref, tried);
    const path = await notebookPath(root, free, "to");
    await mkdir(dirname(path), { recursive: true });
    const text = serializeForPath({ version, jsnb: serverVersion, cells: [...cells], extra }, free);
    try {
      await writeFile(path, text, { flag: "wx" });
      return free;
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
  }
  throw new NotebookExists({ path: ref });
}
