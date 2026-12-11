// The example notebooks shipped with the app on a real daemon and a real kernel: each is in the file
// format's exact form, listed with its title and purpose after the tutorial's lessons, copied under a free name
// without touching the shipped file (the lessons into tutorial/, never through a link),
// and runs clean with Run all in a workspace of its own, with no package installed, no network and no .env (the
// payment example answers its own samples); the queries the data example pins answer on the daemon. Client cells
// need the page, so Run all lists them as skipped here; the journeys run them in the built page.
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Cell } from "@jsnb/core";
import { isNotebookFile, parse, randomIds, serializeForPath } from "@jsnb/core";
import { withDaemon } from "../../fixtures/daemon.js";
import { describe, expect, it } from "vitest";

import { shippedExamples } from "./examples.js";

const files = async () =>
  (await readdir(shippedExamples)).filter((file) => isNotebookFile(file)).sort();
const hashOf = async (file: string) =>
  createHash("sha256")
    .update(await readFile(join(shippedExamples, file)))
    .digest("hex");

describe("the shipped examples", () => {
  it("are the six, each in the file format's exact form, with a title and a purpose", async () => {
    expect(await files()).toEqual([
      "01-data.nimbo.ts",
      "02-client-ui.nimbo.ts",
      "03-payments.nimbo.ts",
      "04-routes-and-agents.nimbo.ts",
      "05-vue.nimbo.ts",
      "06-app-dashboard.nimbo.ts",
    ]);
    for (const file of await files()) {
      const text = await readFile(join(shippedExamples, file), "utf8");
      const parsed = parse(text, { ids: randomIds(), path: file, appVersion: "0.0.0" });
      expect(parsed.ok && serializeForPath(parsed.value.doc, file)).toBe(text);
    }
    await withDaemon(async (daemon) => {
      const { examples } = await daemon.client.examples.list({});
      const lessons = examples.filter((each) => each.kind === "tutorial");
      expect(examples.slice(0, lessons.length)).toEqual(lessons);
      expect(lessons.map((each) => each.name)).toEqual([
        "tutorial/01-first-steps",
        "tutorial/02-outputs",
        "tutorial/03-typescript",
        "tutorial/04-client-and-bridge",
        "tutorial/05-packages-and-secrets",
        "tutorial/06-routes",
        "tutorial/08-agents",
      ]);
      expect(examples.slice(lessons.length).map((each) => [each.name, each.kind])).toEqual([
        ["01-data", "example"],
        ["02-client-ui", "example"],
        ["03-payments", "example"],
        ["04-routes-and-agents", "example"],
        ["05-vue", "example"],
        ["06-app-dashboard", "example"],
      ]);
      for (const each of examples) {
        expect(each.title).not.toBe(each.name);
        expect(each.purpose).toMatch(/^[A-Z][^:]+\.$/u);
      }
    });
  });
});

describe("examples.copy", () => {
  it("copies under the example's name, then the next free number, never touching the shipped file", async () => {
    await withDaemon(async (daemon, ws) => {
      const before = await hashOf("02-client-ui.nimbo.ts");
      await writeFile(ws.path("02-client-ui-2.nimbo.ts"), "taken\n");
      const copies = [];
      for (let at = 0; at < 3; at += 1)
        copies.push((await daemon.client.examples.copy({ name: "02-client-ui" })).path);
      expect(copies).toEqual([
        "02-client-ui.nimbo.ts",
        "02-client-ui-3.nimbo.ts",
        "02-client-ui-4.nimbo.ts",
      ]);
      expect((await daemon.client.examples.copy({ name: "05-vue" })).paths).toEqual([
        "05-vue.nimbo.ts",
      ]);
      expect(await readFile(ws.path("02-client-ui-2.nimbo.ts"), "utf8")).toBe("taken\n");
      const shipped = await readFile(join(shippedExamples, "02-client-ui.nimbo.ts"), "utf8");
      expect(await readFile(ws.path("02-client-ui-3.nimbo.ts"), "utf8")).toBe(shipped);
      expect(await hashOf("02-client-ui.nimbo.ts")).toBe(before);
      const listed = await daemon.events.until("notebooks.changed", (event) =>
        event.data.notebooks.some((each) => each.path === "02-client-ui-4.nimbo.ts"),
      );
      expect(listed.data.notebooks.map((each) => each.path)).toContain("02-client-ui.nimbo.ts");
      await expect(daemon.client.examples.copy({ name: "../package" })).rejects.toMatchObject({
        code: -32602,
      });
    });
  });
});

describe("examples.copy of the tutorial", () => {
  it("copies every lesson into tutorial/, a changed copy kept and the next free number taken", async () => {
    await withDaemon(async (daemon, ws) => {
      const { examples } = await daemon.client.examples.list({});
      const lessons = examples.filter((each) => each.kind === "tutorial").map((each) => each.name);
      const all = await daemon.client.examples.copy({ name: "tutorial" });
      expect(all.paths).toEqual(lessons.map((name) => `${name}.nimbo.ts`));
      expect(all.path).toBe(all.paths[0]);
      await writeFile(ws.path("tutorial/03-typescript.nimbo.ts"), "mine\n");
      const one = await daemon.client.examples.copy({ name: "tutorial/03-typescript" });
      expect(one).toEqual({
        path: "tutorial/03-typescript-2.nimbo.ts",
        paths: ["tutorial/03-typescript-2.nimbo.ts"],
      });
      expect(await readFile(ws.path("tutorial/03-typescript.nimbo.ts"), "utf8")).toBe("mine\n");
      const again = await daemon.client.examples.copy({ name: "tutorial" });
      expect(again.paths[0]).toBe("tutorial/01-first-steps-2.nimbo.ts");
      expect(again.paths).toContain("tutorial/03-typescript-3.nimbo.ts");
    });
  });

  it("refuses a tutorial that is a file or a link in the workspace, writing nothing", async () => {
    await withDaemon(async (daemon, ws) => {
      await writeFile(ws.path("tutorial"), "a file\n");
      await expect(daemon.client.examples.copy({ name: "tutorial" })).rejects.toThrow(
        /tutorial in the workspace is not a folder/u,
      );
      await rm(ws.path("tutorial"));
      const outside = await mkdtemp(join(tmpdir(), "nimbo-outside-"));
      await symlink(outside, ws.path("tutorial"));
      await expect(
        daemon.client.examples.copy({ name: "tutorial/01-first-steps" }),
      ).rejects.toMatchObject({ code: -32602 });
      expect(await readdir(outside)).toEqual([]);
      await rm(outside, { recursive: true });
    });
  });
});

describe("Run all on each shipped example", () => {
  it.each([
    "01-data",
    "02-client-ui",
    "03-payments",
    "04-routes-and-agents",
    "05-vue",
    "06-app-dashboard",
  ])(
    "%s runs with no failed cell, no package and no key",
    async (name) => {
      await withDaemon(async (daemon) => {
        const { client } = daemon;
        const { path } = await client.examples.copy({ name });
        const { notebook } = await client.notebook.open({ path });
        const run = await client.notebook.run({
          notebook: path,
          select: "all",
          timeoutMs: 60_000,
        });
        const failed = run.executions.filter(
          (each) => each.status !== "ok" || each.outputs.some((output) => output.kind === "error"),
        );
        expect(failed.map((each) => [each.cell, each.status, each.error?.message])).toEqual([]);
        const clients = notebook.cells
          .filter((cell) => cell.type === "client")
          .map((cell) => cell.id);
        expect(run.skipped.map((each) => each.cell)).toEqual(clients);
        const code = notebook.cells.filter((cell) => cell.type === "server");
        expect(run.executions).toHaveLength(code.length);
        await pinnedQueriesAnswer(client, path, notebook.cells);
      });
    },
    120_000,
  );
});

type Client = Parameters<Parameters<typeof withDaemon>[0]>[0]["client"];

/** Every query a cell pins answers on the daemon, over the cell's own value. */
async function pinnedQueriesAnswer(
  client: Client,
  notebook: string,
  cells: readonly Cell[],
): Promise<void> {
  for (const cell of cells) {
    const pinned = cell.meta.outputQuery;
    if (pinned === undefined) continue;
    const { mode } = pinned;
    const answer = await client.cell.outputQuery({
      notebook,
      cell: cell.id,
      index: 0,
      mode,
      query: pinned.query,
    });
    expect(answer.timedOut ?? false).toBe(false);
    expect(answer.total).toBeGreaterThan(0);
  }
}
