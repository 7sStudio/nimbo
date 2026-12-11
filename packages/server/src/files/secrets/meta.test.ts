// Tests the flags file and the trust on real files: the trust kept for the next daemon and refused for another
// workspace, a hand edit read at the next look, a file nimbo writes cleanly and never through a symbolic link.
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";

import { withWorkspace } from "@jsnb/test-tools/workspace";
import { describe, expect, it } from "vitest";

import { openSecretsMeta } from "./meta.js";
import { openTrust, trustPathOf } from "./trust.js";

describe("openTrust", () => {
  it("keeps what the person trusted for the next daemon of the workspace, and only of that workspace", async () => {
    await withWorkspace(async (ws) => {
      const config = ws.path("config");
      await openTrust(config, "/work/a").change([
        { name: "MAPS_KEY", flag: "public", on: true },
        { name: "DEBUG", flag: "show", on: true },
      ]);
      const again = openTrust(config, "/work/a").trusted();
      expect(Object.fromEntries([...again].map(([name, flags]) => [name, [...flags]]))).toEqual({
        DEBUG: ["show"],
        MAPS_KEY: ["public"],
      });
      expect(openTrust(config, "/work/b").trusted().size).toBe(0);
      // a file copied under another workspace's name trusts nothing there
      await mkdir(ws.path("config", "trust"), { recursive: true });
      await writeFile(
        trustPathOf(config, "/work/c"),
        await readFile(trustPathOf(config, "/work/a"), "utf8"),
      );
      expect(openTrust(config, "/work/c").trusted().size).toBe(0);
    });
  });
});

describe("openSecretsMeta", () => {
  it("reads a hand edit at the next look, and writes the entries sorted without the stale ones", async () => {
    await withWorkspace(async (ws) => {
      const dir = ws.path(".nimbo");
      await mkdir(dir);
      const meta = openSecretsMeta(dir, openTrust(ws.path("config"), ws.dir));
      expect(meta.read().entries.size).toBe(0);
      const before = meta.version();
      await writeFile(
        ws.path(".nimbo/secrets.json"),
        '{"B": {"live": true}, "GONE": {"show": true}}',
      );
      meta.look();
      expect(meta.version()).toBeGreaterThan(before);
      expect([...meta.read().entries.keys()]).toEqual(["B", "GONE"]);
      await meta.update((read) => ({
        entries: new Map(read.entries).set("A", { note: "first" }),
        names: ["A", "B"],
        trust: [],
        answer: undefined,
      }));
      expect(await readFile(ws.path(".nimbo/secrets.json"), "utf8")).toBe(
        '{\n  "A": {\n    "note": "first"\n  },\n  "B": {\n    "live": true\n  }\n}\n',
      );
    });
  });

  it("never writes through a symbolic link in the file's place", async () => {
    await withWorkspace(async (ws) => {
      await mkdir(ws.path(".nimbo"));
      await writeFile(ws.path("elsewhere.json"), "{}");
      await symlink(ws.path("elsewhere.json"), ws.path(".nimbo/secrets.json"));
      const meta = openSecretsMeta(ws.path(".nimbo"), openTrust(ws.path("config"), ws.dir));
      await expect(
        meta.update(() => ({
          entries: new Map([["A", { live: true }]]),
          names: ["A"],
          trust: [],
          answer: undefined,
        })),
      ).rejects.toMatchObject({ name: "SecretsFileUnusable" });
      expect(await readFile(ws.path("elsewhere.json"), "utf8")).toBe("{}");
    });
  });
});
