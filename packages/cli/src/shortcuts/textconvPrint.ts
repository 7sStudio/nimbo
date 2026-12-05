// What `nimbo textconv <file>` prints, kept apart from the rest of the CLI so git's many calls of it (one per blob in
// `git log -p`) load only the notebook reader: the notebook as readable text, or the file's own bytes when it is not one.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { notebookText } from "@jsnb/core/textconv";

export async function notebookBytes(cwd: string, file: string): Promise<string | Buffer> {
  const bytes = await readFile(resolve(cwd, file));
  const text = bytes.toString("utf8");
  let shown: string;
  try {
    shown = notebookText(text);
  } catch {
    // git's diff of the file fails when its driver does: anything the reader cannot take prints as it is
    return bytes;
  }
  return shown === text ? bytes : shown;
}
