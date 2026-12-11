// The secrets' flags through a real daemon and kernel: `show` reveals one value to the page alone while files, agents
// and logs keep *** under their own levers; `live` holds back a value no prefix marks, and cannot unlock one a prefix
// marks; `public` either way against secrets.publicNames; a `.nimbo/secrets.json` written by hand applies its protective
// flags at once and its weakening ones only once accepted; a malformed file keeps the protection read before and says
// so; a note holding a value is refused; stale entries leave at the next write; no answer ever holds a value.
import { readdir, readFile, writeFile } from "node:fs/promises";

import type { SettingsKey } from "@jsnb/core";
import { bridgeCall } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import type { Daemon } from "../fixtures/daemon.js";
import { withDaemon } from "../fixtures/daemon.js";
import { createNotebook } from "../fixtures/notebook.js";
import { trustPathOf } from "../files/secrets/trust.js";

const shown = "debug-token-value-1";
const other = "other-secret-value-2";
const prod = "plain-prod-value-3";
/** Built at run time, so no key sits in the repository. */
const live = ["sk", "live", "Zz9".repeat(6)].join("_");

const env = { DEBUG_TOKEN: shown, OTHER_KEY: other, PROD: prod, PUBLIC_ID: "public-id-value-4" };

const user = (daemon: Daemon, key: SettingsKey, value: unknown) =>
  daemon.client.settings.set({ key, value, scope: "user" });

const source = [
  "console.log(env.DEBUG_TOKEN, env.OTHER_KEY)",
  "export const leak = () => env.DEBUG_TOKEN",
  "require('node:fs').writeSync(1, 'raw ' + env.DEBUG_TOKEN + '\\n')",
  "const kept = { token: env.DEBUG_TOKEN }",
  "kept",
].join("\n");

/** A run of `source` as the page, an agent, the saved file, the export, a download and the logs read it. */
async function reads(daemon: Daemon, folder: string) {
  const page = daemon.socket({ client: "ui" });
  const book = await createNotebook(daemon);
  await daemon.client.settings.set({ key: "outputs.save", value: "always" });
  const { cell, execution } = await book.ran(source);
  const { notebook } = book;
  const index = execution.outputs.findIndex((output) => output.kind === "value");
  const pageOutputs = await page.cell.outputs({ notebook, cell });
  await daemon.client.notebook.save({ notebook, force: true });
  const exported = await page.notebook.export({ notebook });
  const download = await (await daemon.download({ execution: execution.id, index })).text();
  const call = await daemon.client.call(bridgeCall, { notebook, fn: "leak", args: [] });
  const agent = JSON.stringify([execution, await daemon.client.cell.outputs({ notebook, cell })]);
  page.close();
  return {
    page: JSON.stringify(pageOutputs),
    agent,
    file: await readFile(`${folder}/${notebook}`, "utf8"),
    exported: exported.html,
    download,
    call: JSON.stringify(call),
  };
}

const logsOf = async (folder: string): Promise<string> => {
  let text = "";
  for (const name of await readdir(`${folder}/.nimbo/logs`))
    text += await readFile(`${folder}/.nimbo/logs/${name}`, "utf8");
  return text;
};

const listed = async (daemon: Daemon, name: string) =>
  (await daemon.client.secrets.list({})).secrets.find((each) => each.name === name);

describe("show", () => {
  it("prints the flagged value in the page alone; files, agents, downloads and logs keep ***", async () => {
    await withDaemon(
      async (daemon, ws) => {
        const flagged = await daemon.client.secrets.flag({ name: "DEBUG_TOKEN", show: true });
        expect(flagged.secret).toMatchObject({ name: "DEBUG_TOKEN", show: true, pending: [] });
        const seen = await reads(daemon, ws.dir);
        expect(seen.page).toContain(shown);
        expect(seen.page).not.toContain(other);
        for (const text of Object.values(seen).slice(1)) {
          expect(text).not.toContain(shown);
          expect(text).not.toContain(other);
        }
        await daemon.stop();
        const logs = await logsOf(ws.dir);
        expect(logs).toContain("raw ***");
        expect(logs).not.toContain(shown);
      },
      { files: { env } },
    );
  });

  it("follows the files' and the agents' own levers, never showing the other secrets", async () => {
    await withDaemon(
      async (daemon, ws) => {
        await daemon.client.secrets.flag({ name: "DEBUG_TOKEN", show: true });
        await user(daemon, "secrets.redactFiles", false);
        const files = await reads(daemon, ws.dir);
        expect(files.file).toContain(shown);
        expect(files.exported).toContain(shown);
        expect(files.agent).not.toContain(shown);
        for (const text of Object.values(files)) expect(text).not.toContain(other);
      },
      { files: { env } },
    );
  });
});

describe("live", () => {
  it("holds back a variable flagged live, names it, says so in the listing, and passes it when allowed", async () => {
    await withDaemon(
      async (daemon) => {
        await daemon.client.secrets.flag({ name: "PROD", live: true, note: "production" });
        expect(await listed(daemon, "PROD")).toEqual({
          name: "PROD",
          live: true,
          livePrefix: false,
          heldBack: true,
          public: false,
          client: false,
          show: false,
          note: "production",
          pending: [],
        });
        const book = await createNotebook(daemon);
        const held = JSON.stringify((await book.ran("env.has('PROD')")).execution.outputs);
        expect(held).toContain("false");
        expect(held).toContain("nimbo held back PROD");
        expect(held).not.toContain(prod);
        await user(daemon, "secrets.allowLiveKeys", true);
        const passed = JSON.stringify((await book.ran("env.PROD.length")).execution.outputs);
        expect(passed).toContain(String(prod.length));
        expect((await listed(daemon, "PROD"))?.heldBack).toBe(false);
      },
      { files: { env } },
    );
  });

  it("cannot unlock a value with a live prefix: live false is refused, and the listing says why it is live", async () => {
    await withDaemon(async (daemon) => {
      await expect(
        daemon.client.secrets.set({ name: "STRIPE_KEY", value: live, live: false }),
      ).rejects.toMatchObject({ code: -32602 });
      await daemon.client.secrets.set({ name: "STRIPE_KEY", value: live });
      await expect(
        daemon.client.secrets.flag({ name: "STRIPE_KEY", live: false }),
      ).rejects.toMatchObject({
        code: -32602,
        message: expect.stringContaining("live whatever its flag says") as unknown,
      });
      expect(await listed(daemon, "STRIPE_KEY")).toMatchObject({
        live: true,
        livePrefix: true,
        heldBack: true,
      });
    });
  });
});

describe("public", () => {
  it("wins over secrets.publicNames either way, for client cells and redaction alike", async () => {
    await withDaemon(
      async (daemon) => {
        await daemon.client.secrets.flag({ name: "PUBLIC_ID", public: false });
        await daemon.client.secrets.flag({ name: "OTHER_KEY", public: true });
        expect(await listed(daemon, "PUBLIC_ID")).toMatchObject({ public: false, client: false });
        expect(await listed(daemon, "OTHER_KEY")).toMatchObject({ public: true, client: true });
        const book = await createNotebook(daemon);
        const out = JSON.stringify(
          (await book.ran("console.log(env.PUBLIC_ID, env.OTHER_KEY)")).execution.outputs,
        );
        expect(out).toContain(`*** ${other}`);
        // ticked again on a name the patterns make public: nothing left to write for it
        await daemon.client.secrets.flag({ name: "PUBLIC_ID", public: true });
        expect(await listed(daemon, "PUBLIC_ID")).toMatchObject({ public: true, client: true });
      },
      { files: { env } },
    );
  });
});

describe(".nimbo/secrets.json written by hand", () => {
  it("applies live and public false at once, holds show and public true as pending until accepted", async () => {
    await withDaemon(
      async (daemon, ws) => {
        await writeFile(
          ws.path(".nimbo/secrets.json"),
          JSON.stringify({
            PROD: { live: true },
            DEBUG_TOKEN: { show: true },
            OTHER_KEY: { public: true },
            PUBLIC_ID: { public: false },
          }),
        );
        const list = await daemon.client.secrets.list({});
        const byName = Object.fromEntries(list.secrets.map((each) => [each.name, each]));
        expect(byName.PROD).toMatchObject({ live: true, heldBack: true, pending: [] });
        expect(byName.PUBLIC_ID).toMatchObject({ public: false, pending: [] });
        expect(byName.DEBUG_TOKEN).toMatchObject({ show: false, pending: ["show"] });
        expect(byName.OTHER_KEY).toMatchObject({ public: false, pending: ["public"] });
        const book = await createNotebook(daemon);
        const before = JSON.stringify((await book.ran("console.log(env.DEBUG_TOKEN)")).execution);
        expect(before).not.toContain(shown);
        const page = daemon.socket({ client: "ui" });
        const accepted = await daemon.client.secrets.accept({ name: "DEBUG_TOKEN" });
        expect(accepted.accepted).toEqual(["show"]);
        const { execution } = await book.ran("console.log(env.DEBUG_TOKEN)");
        const outputs = await page.cell.outputs({ notebook: book.notebook, cell: execution.cell });
        expect(JSON.stringify(outputs)).toContain(shown);
        page.close();
        const trust = JSON.parse(
          await readFile(trustPathOf(ws.path(".user-config"), daemon.server.workspace), "utf8"),
        ) as unknown;
        expect(trust).toEqual({
          root: daemon.server.workspace,
          secrets: { DEBUG_TOKEN: ["show"] },
        });
        expect((await listed(daemon, "OTHER_KEY"))?.pending).toEqual(["public"]);
      },
      { files: { env } },
    );
  });

  it("keeps the protection read before when the file turns malformed, says so, and is not written over", async () => {
    await withDaemon(
      async (daemon, ws) => {
        const path = ws.path(".nimbo/secrets.json");
        await writeFile(
          path,
          JSON.stringify({ PROD: { live: true }, DEBUG_TOKEN: { show: true } }),
        );
        expect((await listed(daemon, "PROD"))?.heldBack).toBe(true);
        await writeFile(path, "{ PROD: live ");
        const list = await daemon.client.secrets.list({});
        expect(list.warnings).toEqual([
          expect.stringMatching(/^\.nimbo\/secrets\.json is not read: it is not JSON/u),
        ]);
        expect(list.secrets.find((each) => each.name === "PROD")).toMatchObject({ heldBack: true });
        await expect(
          daemon.client.secrets.flag({ name: "OTHER_KEY", live: true }),
        ).rejects.toMatchObject({ data: { name: "SecretsFileUnusable" } });
        expect(await readFile(path, "utf8")).toBe("{ PROD: live ");
      },
      { files: { env } },
    );
  });

  it("ignores an entry it cannot read with one warning naming it, keeping what of it protects", async () => {
    await withDaemon(
      async (daemon, ws) => {
        await writeFile(
          ws.path(".nimbo/secrets.json"),
          JSON.stringify({ PROD: { live: true, color: "red" }, OTHER_KEY: { show: "yes" } }),
        );
        const list = await daemon.client.secrets.list({});
        expect(list.warnings).toHaveLength(2);
        expect(list.warnings[0]).toContain("the entry PROD is ignored");
        expect(list.secrets.find((each) => each.name === "PROD")).toMatchObject({ heldBack: true });
      },
      { files: { env } },
    );
  });

  it("drops entries no longer in .env and defaults at the next write, and removes the file when it is empty", async () => {
    await withDaemon(
      async (daemon, ws) => {
        const path = ws.path(".nimbo/secrets.json");
        await writeFile(path, JSON.stringify({ GONE: { live: true }, PROD: { note: "kept" } }));
        await daemon.client.secrets.flag({ name: "OTHER_KEY", live: true });
        expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
          OTHER_KEY: { live: true },
          PROD: { note: "kept" },
        });
        await daemon.client.secrets.flag({ name: "OTHER_KEY", live: false });
        await daemon.client.secrets.flag({ name: "PROD", note: "" });
        await expect(readFile(path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      },
      { files: { env } },
    );
  });
});

describe("notes and values", () => {
  it("refuses a note holding a secret's value, and masks one written by hand", async () => {
    await withDaemon(
      async (daemon, ws) => {
        await expect(
          daemon.client.secrets.flag({ name: "PROD", note: `the key is ${prod}` }),
        ).rejects.toMatchObject({ code: -32602 });
        await expect(
          daemon.client.secrets.set({
            name: "NEW_KEY",
            value: "brand-new-value-5",
            note: "brand-new-value-5",
          }),
        ).rejects.toMatchObject({ code: -32602 });
        await writeFile(
          ws.path(".nimbo/secrets.json"),
          JSON.stringify({ PROD: { note: `copied ${other} here` } }),
        );
        expect((await listed(daemon, "PROD"))?.note).toBe("copied *** here");
      },
      { files: { env } },
    );
  });

  it("returns no value from any secrets command, the removal included", async () => {
    await withDaemon(
      async (daemon) => {
        const answers = [
          await daemon.client.secrets.set({
            name: "NEW_KEY",
            value: "brand-new-value-5",
            show: true,
            note: "mine",
          }),
          await daemon.client.secrets.flag({ name: "PROD", live: true }),
          await daemon.client.secrets.accept({ name: "NEW_KEY" }),
          await daemon.client.secrets.list({}),
          await daemon.client.secrets.remove({ name: "NEW_KEY" }),
          await daemon.client.secrets.list({}),
        ];
        const text = JSON.stringify(answers);
        for (const value of [...Object.values(env), "brand-new-value-5"])
          expect(text).not.toContain(value);
        expect(await listed(daemon, "NEW_KEY")).toBeUndefined();
        await expect(daemon.client.secrets.remove({ name: "NEW_KEY" })).rejects.toMatchObject({
          code: -32602,
        });
      },
      { files: { env } },
    );
  });
});
