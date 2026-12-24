// Which history file is a workspace's: named after the workspace's path, so a folder deleted and cloned again finds its
// own. `.nimbo/history.json` names the one the folder used last, with a key only that file knows: a folder that moved
// takes its history along, a copied one starts its own (the folder it was copied from is still there), and a cloned
// repository cannot claim another's.
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { writeAtomically } from "../atomicWrite.js";
import { readRegularFile } from "../regularFile.js";
import type { Database } from "./database.js";
import { moveDatabase, openDatabase } from "./database.js";

const Pointer = z.object({
  file: z.string().regex(/^[0-9a-f]{24}\.db$/u),
  key: z.string().min(16),
});
type Pointer = z.infer<typeof Pointer>;

const pointerName = "history.json";

const fileOf = (root: string): string =>
  `${createHash("sha256").update(root).digest("hex").slice(0, 24)}.db`;

const metaOf = (db: Database, key: string): string | undefined => {
  const value = db.get("SELECT value FROM meta WHERE key = ?", key)?.value;
  return typeof value === "string" ? value : undefined;
};

const setMeta = (db: Database, key: string, value: string): void => {
  db.run(
    "INSERT INTO meta VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value",
    key,
    value,
  );
};

async function readPointer(path: string): Promise<Pointer | undefined> {
  const read = await readRegularFile(path, 4096, { follow: false });
  if (read.kind !== "read") return undefined;
  try {
    return Pointer.safeParse(JSON.parse(read.text)).data;
  } catch {
    return undefined;
  }
}

/** The history the folder had at the path it moved from, taken to its new name. */
async function followMove(dir: string, root: string, pointer: Pointer): Promise<void> {
  const from = join(dir, pointer.file);
  if (!existsSync(from)) return;
  const old = await openDatabase(from);
  const was = metaOf(old, "root");
  const mine = metaOf(old, "key") === pointer.key;
  old.close();
  if (!mine || was === undefined) return;
  // a copy leaves the folder it was made from with the same key; a move leaves nothing there
  const there = await readPointer(join(was, ".nimbo", pointerName));
  if (there?.key !== pointer.key) moveDatabase(from, join(dir, fileOf(root)));
}

type Folder = {
  readonly root: string;
  readonly jsnbDir: string;
  /** Hears what went wrong without stopping history. */
  readonly warn: (message: string, fields: Readonly<Record<string, unknown>>) => void;
};

/** Opens the history file of the workspace at `root`, whose `.nimbo` is `jsnbDir`, among those in `dir`. */
export async function openPlace(dir: string, { root, jsnbDir, warn }: Folder): Promise<Database> {
  const file = fileOf(root);
  const path = join(dir, file);
  const pointerPath = join(jsnbDir, pointerName);
  const pointer = await readPointer(pointerPath);
  if (pointer !== undefined && pointer.file !== file && !existsSync(path))
    await followMove(dir, root, pointer).catch((error: unknown) => {
      warn("the history of the folder this one moved from could not be read", { err: error });
    });
  const db = await openDatabase(path, (aside, error) => {
    warn("local history could not be read; a new one starts", { err: error, aside });
  });
  try {
    const key = metaOf(db, "key") ?? randomBytes(16).toString("hex");
    db.atomic(() => {
      setMeta(db, "key", key);
      setMeta(db, "root", root);
    });
    if (pointer?.file !== file || pointer.key !== key)
      await writeAtomically(pointerPath, `${JSON.stringify({ file, key })}\n`, {
        mode: 0o600,
      }).catch((error: unknown) => {
        warn("history will not follow this folder when it moves", { err: error });
      });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
