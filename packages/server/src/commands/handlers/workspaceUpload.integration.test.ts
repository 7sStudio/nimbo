// Integration tests for `workspace.uploadFile`: safe save into data/ or a custom folder,
// non-overwriting -2/-3 collision naming, filename sanitization, and rejection of traversal,
// hidden dot files, disallowed extensions, symlinks (dir and target), invalid base64, and > 25 MiB payloads.
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { workspaceUpload } from "@jsnb/core";
import { withWorkspace } from "@jsnb/test-tools/workspace";
import { describe, expect, it } from "vitest";

import { maxUploadBytes } from "../../files/upload.js";
import { startDaemon } from "../../fixtures/daemon.js";

const toBase64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

describe("workspace.uploadFile", () => {
  it("saves allowed data files into data/ or a custom folder with -2/-3 collision naming", async () => {
    await withWorkspace(async (ws) => {
      const daemon = await startDaemon(ws, { userConfigDir: ws.path("config") });
      const upload = (input: { name: string; contentBase64: string; folder?: string }) =>
        daemon.client.call(workspaceUpload, input);

      const first = await upload({
        name: "sales.csv",
        contentBase64: toBase64("region,total\nEU,100\n"),
      });
      expect(first).toEqual({ path: "data/sales.csv", bytes: 20 });

      const second = await upload({
        name: "sales.csv",
        contentBase64: toBase64("region,total\nUS,200\n"),
      });
      expect(second).toEqual({ path: "data/sales-2.csv", bytes: 20 });

      const third = await upload({
        name: "sales.csv",
        contentBase64: toBase64("region,total\nAPAC,300\n"),
      });
      expect(third).toEqual({ path: "data/sales-3.csv", bytes: 22 });

      expect(await readFile(ws.path("data/sales.csv"), "utf8")).toBe("region,total\nEU,100\n");
      expect(await readFile(ws.path("data/sales-2.csv"), "utf8")).toBe("region,total\nUS,200\n");
      expect(await readFile(ws.path("data/sales-3.csv"), "utf8")).toBe("region,total\nAPAC,300\n");

      const sanitized = await upload({
        name: "My Report (2026).JSON",
        contentBase64: toBase64('[{"a":1}]'),
        folder: "imports/q1",
      });
      expect(sanitized).toEqual({ path: "imports/q1/My-Report-2026.json", bytes: 9 });
      expect(await readFile(ws.path("imports/q1/My-Report-2026.json"), "utf8")).toBe('[{"a":1}]');

      const binary = Buffer.from("SQLite format 3\0test", "utf8");
      const sqlite = await upload({
        name: "app.sqlite",
        contentBase64: binary.toString("base64"),
      });
      expect(sqlite).toEqual({ path: "data/app.sqlite", bytes: binary.length });
      expect(await readFile(ws.path("data/app.sqlite"))).toEqual(binary);

      for (const ext of [".tsv", ".ndjson", ".db"]) {
        const res = await upload({
          name: `sample${ext}`,
          contentBase64: toBase64("ok"),
        });
        expect(res).toEqual({ path: `data/sample${ext}`, bytes: 2 });
      }
    });
  });

  it("rejects traversal, hidden dot files, disallowed extensions, symlinks, invalid base64, and > 25 MiB payloads", async () => {
    await withWorkspace(async (ws) => {
      const daemon = await startDaemon(ws, { userConfigDir: ws.path("config") });
      const upload = (input: { name: string; contentBase64: string; folder?: string }) =>
        daemon.client.call(workspaceUpload, input);
      const small = toBase64("a,b\n1,2\n");

      // Traversal and separators in name
      for (const badName of [
        "../evil.csv",
        "..\\evil.csv",
        "sub/evil.csv",
        "a..b.csv",
        ".hidden.csv",
        ".env",
        "script.js",
        "notes.txt",
        "noext",
      ]) {
        await expect(upload({ name: badName, contentBase64: small }), badName).rejects.toThrow();
      }

      // Bad folders
      for (const badFolder of ["../outside", "/etc", "a/../b", ".nimbo", "data/.hidden", "a\\b"]) {
        await expect(
          upload({ name: "ok.csv", contentBase64: small, folder: badFolder }),
          badFolder,
        ).rejects.toThrow();
      }

      // Invalid base64
      await expect(
        upload({ name: "bad.csv", contentBase64: "%%%not-base64%%%" }),
      ).rejects.toThrow();

      // Oversized payload (> 25 MiB)
      const oversized = Buffer.alloc(maxUploadBytes + 1, 0x41).toString("base64");
      await expect(upload({ name: "huge.csv", contentBase64: oversized })).rejects.toThrow();

      // Symlinked folder pointing outside workspace
      const outside = ws.path("outside-target");
      await mkdir(outside, { recursive: true });
      await symlink(outside, ws.path("linked-dir"));
      await expect(
        upload({ name: "escape.csv", contentBase64: small, folder: "linked-dir" }),
      ).rejects.toThrow();

      // Symlinked target file inside data/
      await mkdir(ws.path("data"), { recursive: true });
      const victim = join(outside, "victim.csv");
      await writeFile(victim, "untouched");
      await symlink(victim, ws.path("data/target.csv"));
      await expect(upload({ name: "target.csv", contentBase64: small })).rejects.toThrow();
      expect(await readFile(victim, "utf8")).toBe("untouched");
    });
  });
});
