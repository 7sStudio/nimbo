// The outputs an update's restart carries, on a real folder: written 0600 over whatever was at the name (a link is
// replaced, never written through), read back once for the notebooks the restart named, and every file deleted by
// discard, those that could not be used (not the format, naming another notebook, a link) each logged once.
import { lstat, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { Log } from "../../events/log.js";
import type { CarriedNotebook } from "./carriedOutputs.js";
import { readCarried, writeCarried } from "./carriedOutputs.js";

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

function collecting(): { log: Log; lines: string[] } {
  const lines: string[] = [];
  const write = (_fields: unknown, message: string): void => {
    lines.push(message);
  };
  const log: Log = { error: write, warn: write, info: write, debug: write, child: () => log };
  return { log, lines };
}

const run = {
  status: "ok",
  startedAt: "2026-12-06T10:00:00.000Z",
  outputs: [{ kind: "stream", stream: "stdout", text: "hi\n" }],
} as const;

const demo: CarriedNotebook = {
  notebook: "demo.jsnb",
  cells: { c_aaaaaa: { type: "server", source: "console.log('hi')", run } },
};

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "nimbo-carried-"));
  folders.push(dir);
  return dir;
}

const names = async (dir: string) =>
  (await readdir(dir)).filter((name) => name.startsWith("update-outputs-"));

describe("outputs carried over an update's restart", () => {
  it("writes 0600 without following a link, and gives the runs back once", async () => {
    const dir = await folder();
    const { log } = collecting();
    const elsewhere = join(dir, "elsewhere.txt");
    await writeFile(elsewhere, "untouched");
    await writeCarried(dir, [], log);
    expect(await names(dir)).toEqual([]);
    // the name the file takes, found by writing it once
    await writeCarried(dir, [demo], log);
    const [name = ""] = await names(dir);
    await rm(join(dir, name));
    await symlink(elsewhere, join(dir, name));
    await writeCarried(dir, [demo], log);
    expect(await readFile(elsewhere, "utf8")).toBe("untouched");
    const stats = await lstat(join(dir, name));
    expect(stats.isFile()).toBe(true);
    expect(stats.mode & 0o777).toBe(0o600);
    const carried = await readCarried(dir, ["demo.jsnb"], log);
    expect(carried.take("demo.jsnb")).toEqual(demo.cells);
    expect(carried.take("demo.jsnb")).toBeUndefined();
    expect(await names(dir)).toEqual([name]);
    await carried.discard();
    expect(await names(dir)).toEqual([]);
  });

  it("uses none that is not the format, names another notebook or is a link, and deletes them all", async () => {
    const dir = await folder();
    const { log, lines } = collecting();
    await writeCarried(dir, [demo], log);
    const [name = ""] = await names(dir);
    const text = await readFile(join(dir, name), "utf8");
    const check = async (content: string | { target: string }, says: string) => {
      await rm(join(dir, name), { force: true });
      if (typeof content === "string") await writeFile(join(dir, name), content);
      else await symlink(content.target, join(dir, name));
      lines.length = 0;
      const carried = await readCarried(dir, ["demo.jsnb"], log);
      expect(carried.take("demo.jsnb")).toBeUndefined();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(says);
      await carried.discard();
      expect(await names(dir)).toEqual([]);
    };
    await check("{", "not in their format");
    await check(
      JSON.stringify({ version: 1, notebook: "demo.jsnb", cells: { c_a: { type: "x" } } }),
      "not in their format",
    );
    await check(text.replace('"demo.jsnb"', '"other.jsnb"'), "name another notebook");
    const real = join(dir, "real.json");
    await writeFile(real, text);
    await check({ target: real }, "are not read");
    // a notebook the restart did not name: stale
    await writeFile(join(dir, name), text);
    lines.length = 0;
    const ordinary = await readCarried(dir, [], log);
    expect(ordinary.take("demo.jsnb")).toBeUndefined();
    expect(lines).toEqual(["outputs left by an earlier update's restart are removed, not used"]);
    await ordinary.discard();
    expect(await names(dir)).toEqual([]);
  });
});
