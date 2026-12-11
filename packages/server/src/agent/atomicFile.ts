// Minimal atomic temp-file + rename and symlink-check helpers local to `server:agent`.
import { randomBytes } from "node:crypto";
import { lstat, open, rename, rm } from "node:fs/promises";

const codeOf = (error: unknown): unknown =>
  error instanceof Error ? Reflect.get(error, "code") : undefined;

/** Returns true when `filePath` is a symbolic link; false when absent. */
export async function isSymlink(filePath: string): Promise<boolean> {
  try {
    return (await lstat(filePath)).isSymbolicLink();
  } catch (error: unknown) {
    if (codeOf(error) === "ENOENT") return false;
    throw error;
  }
}

/** Writes `text` via an exclusively created sibling temp file (`wx`), fsync, and atomic rename. */
export async function writeFileAtomically(
  filePath: string,
  text: string,
  mode = 0o600,
): Promise<void> {
  const temp = `${filePath}.tmp-${String(process.pid)}-${randomBytes(4).toString("hex")}`;
  const handle = await open(temp, "wx", mode);
  try {
    await handle.writeFile(text, "utf8");
    await handle.chmod(mode);
    await handle.sync();
  } catch (error: unknown) {
    await handle.close().catch(() => undefined);
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    await rename(temp, filePath);
  } catch (error: unknown) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
