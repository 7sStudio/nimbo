// The secrets.* settings through a real daemon and kernel: with secrets shown in outputs the page reads a secret as it
// is while the saved file, the HTML export, the value download and every agent's read (answers and events) hold ***,
// each until its own lever is turned off; the token is masked whatever the settings; the kernel log follows its lever;
// a live key is held back and named once, by name only; and the levers are user-only, refused in the workspace file and
// ignored there when written by hand.
import { readdir, readFile, writeFile } from "node:fs/promises";

import type { SettingsKey } from "@jsnb/core";
import { bridgeCall } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import type { Daemon } from "../fixtures/daemon.js";
import { withDaemon } from "../fixtures/daemon.js";
import { createNotebook } from "../fixtures/notebook.js";

const secret = "supersecretvalue1";
/** Built at run time, so no key sits in the repository. */
const live = ["sk", "live", "Zz9".repeat(6)].join("_");

const source = [
  "console.log('key', env.SECRET_KEY)",
  "export const leak = () => env.SECRET_KEY",
  "const kept = { key: env.SECRET_KEY }",
  "kept",
].join("\n");

/** Writes `key` to the user settings file through the daemon. */
const user = (daemon: Daemon, key: SettingsKey, value: unknown) =>
  daemon.client.settings.set({ key, value, scope: "user" });

type Reads = {
  readonly page: string;
  readonly agent: string;
  readonly pageEvents: string;
  readonly agentEvents: string;
  readonly file: string;
  readonly exported: string;
  readonly download: string;
  readonly call: string;
};

/** A run of `source` read by the page, an agent, the saved file, the export and the download. */
async function reads(daemon: Daemon, folder: string): Promise<Reads> {
  const page = daemon.socket({ client: "ui" });
  const pageEvents: unknown[] = [];
  const ignore = (): undefined => undefined;
  await page.subscribeWorkspace({
    onEvent: (event) => pageEvents.push(event),
    onGap: ignore,
    onError: ignore,
  });
  const book = await createNotebook(daemon);
  await daemon.client.settings.set({ key: "outputs.save", value: "always" });
  const { cell, execution } = await book.ran(source);
  const notebook = book.notebook;
  const index = execution.outputs.findIndex((output) => output.kind === "value");
  const pageOutputs = await page.cell.outputs({ notebook, cell });
  await daemon.client.notebook.save({ notebook, force: true });
  const exported = await page.notebook.export({ notebook });
  const download = await (await daemon.download({ execution: execution.id, index })).text();
  const call = await daemon.client.call(bridgeCall, { notebook, fn: "leak", args: [] });
  const agentEvents = daemon.events.all().filter((event) => event.type === "cell.output");
  const agent = JSON.stringify([execution, await daemon.client.cell.outputs({ notebook, cell })]);
  page.close();
  return {
    page: JSON.stringify(pageOutputs),
    agent,
    pageEvents: JSON.stringify(pageEvents),
    agentEvents: JSON.stringify(agentEvents),
    file: await readFile(`${folder}/${notebook}`, "utf8"),
    exported: exported.html,
    download,
    call: JSON.stringify(call),
  };
}

const shows = (text: string) => {
  expect(text).toContain(secret);
};
const hides = (text: string) => {
  expect(text).not.toContain(secret);
  expect(text).toContain("***");
};

describe("secrets shown in outputs", () => {
  it("leaves nothing out by default: every reader gets ***", async () => {
    await withDaemon(
      async (daemon, ws) => {
        const seen = await reads(daemon, ws.dir);
        for (const text of Object.values(seen)) hides(text);
      },
      { files: { env: { SECRET_KEY: secret } } },
    );
  });

  it("shows a secret to the page alone: files, exports, downloads and agents keep ***", async () => {
    await withDaemon(
      async (daemon, ws) => {
        await user(daemon, "secrets.showInOutputs", true);
        const seen = await reads(daemon, ws.dir);
        shows(seen.page);
        shows(seen.pageEvents);
        for (const text of [
          seen.agent,
          seen.agentEvents,
          seen.file,
          seen.exported,
          seen.download,
          seen.call,
        ])
          hides(text);
        expect(JSON.parse(seen.call)).toEqual({ result: "***" });
      },
      { files: { env: { SECRET_KEY: secret } } },
    );
  });

  it("writes it to files with secrets.redactFiles off, and gives it to agents with secrets.redactForAgents off", async () => {
    await withDaemon(
      async (daemon, ws) => {
        await user(daemon, "secrets.showInOutputs", true);
        await user(daemon, "secrets.redactFiles", false);
        const files = await reads(daemon, ws.dir);
        shows(files.file);
        shows(files.exported);
        hides(files.agent);
        hides(files.download); // an agent's download: the agents' lever still holds
      },
      { files: { env: { SECRET_KEY: secret } } },
    );
    await withDaemon(
      async (daemon, ws) => {
        await user(daemon, "secrets.showInOutputs", true);
        await user(daemon, "secrets.redactForAgents", false);
        const agents = await reads(daemon, ws.dir);
        shows(agents.agent);
        shows(agents.agentEvents);
        shows(agents.call);
        hides(agents.file);
        hides(agents.download);
      },
      { files: { env: { SECRET_KEY: secret } } },
    );
  });

  it("keeps a cell's code as it is for an agent while it masks the outputs", async () => {
    await withDaemon(
      async (daemon) => {
        await user(daemon, "secrets.showInOutputs", true);
        const book = await createNotebook(daemon);
        const { cell } = await book.ran(`const literal = "${secret}"\nliteral`);
        const read = await daemon.client.cell.get({ notebook: book.notebook, cell });
        expect(read.cell.source).toBe(`const literal = "${secret}"\nliteral`);
        hides(JSON.stringify(await daemon.client.cell.outputs({ notebook: book.notebook, cell })));
      },
      { files: { env: { SECRET_KEY: secret } } },
    );
  });

  it("masks split streaming AWS keys and .env secrets for agents even when secrets.showInOutputs is on", async () => {
    const awsHead = ["AKIA", "IOSFOD"].join("");
    const awsTail = "NN7EXAMPLE";
    const splitSecretHead = secret.slice(0, 8);
    const splitSecretTail = secret.slice(8);
    await withDaemon(
      async (daemon) => {
        await user(daemon, "secrets.showInOutputs", true);
        const book = await createNotebook(daemon);
        const { cell } = await book.ran(
          [
            `process.stdout.write("aws=" + ${JSON.stringify(awsHead)});`,
            `await new Promise((resolve) => setTimeout(resolve, 40));`,
            `process.stdout.write(${JSON.stringify(awsTail)} + " env=" + ${JSON.stringify(splitSecretHead)});`,
            `await new Promise((resolve) => setTimeout(resolve, 40));`,
            `process.stdout.write(${JSON.stringify(splitSecretTail)} + "\\n");`,
          ].join("\n"),
        );
        const text = JSON.stringify(
          await daemon.client.cell.outputs({ notebook: book.notebook, cell }),
        );
        expect(text).not.toContain(awsHead);
        expect(text).not.toContain(awsTail);
        expect(text).not.toContain(splitSecretHead);
        expect(text).not.toContain(splitSecretTail);
        expect(text).toContain("***");
      },
      { files: { env: { SECRET_KEY: secret } } },
    );
  });
});

describe("what no setting shows", () => {
  it("masks the daemon's token in every output, secrets shown or not", async () => {
    await withDaemon(
      async (daemon) => {
        await user(daemon, "secrets.showInOutputs", true);
        await user(daemon, "secrets.redactForAgents", false);
        const book = await createNotebook(daemon);
        const { execution } = await book.ran(
          'JSON.parse(require("node:fs").readFileSync(".nimbo/server.json", "utf8")).token',
        );
        const text = JSON.stringify(execution.outputs);
        expect(text).not.toContain(daemon.token);
        expect(text).toContain("***");
      },
      { files: { env: { SECRET_KEY: secret } } },
    );
  });
});

describe("the logs", () => {
  it("are redacted unless secrets.redactLogs is off, and never hold the token", async () => {
    const kernelLog = async (redactLogs: boolean): Promise<string> => {
      let text = "";
      await withDaemon(
        async (daemon, ws) => {
          await user(daemon, "secrets.redactLogs", redactLogs);
          const book = await createNotebook(daemon);
          await book.ran(
            'require("node:fs").writeSync(1, env.SECRET_KEY + " " + JSON.parse(require("node:fs").readFileSync(".nimbo/server.json", "utf8")).token + "\\n")',
          );
          await daemon.stop();
          const logs = ws.path(".nimbo/logs");
          for (const name of await readdir(logs)) text += await readFile(`${logs}/${name}`, "utf8");
          expect(text).not.toContain(daemon.token);
        },
        { files: { env: { SECRET_KEY: secret } } },
      );
      return text;
    };
    hides(await kernelLog(true));
    shows(await kernelLog(false));
  });
});

describe("live keys", () => {
  it("are held back, named once on the run's stderr by name only, and pass with secrets.allowLiveKeys", async () => {
    await withDaemon(
      async (daemon) => {
        const book = await createNotebook(daemon);
        const probe = "typeof process.env.STRIPE_KEY";
        const first = await book.ran(probe);
        const text = JSON.stringify(first.execution.outputs);
        expect(text).toContain('"undefined"');
        expect(text).toContain("nimbo held back STRIPE_KEY");
        expect(text).toContain("secrets.allowLiveKeys");
        expect(text).not.toContain("Zz9");
        const again = await book.ran(probe);
        expect(JSON.stringify(again.execution.outputs)).not.toContain("held back");
        await user(daemon, "secrets.allowLiveKeys", true);
        const allowed = await book.ran(probe);
        expect(JSON.stringify(allowed.execution.outputs)).toContain('"string"');
      },
      { files: { env: { STRIPE_KEY: live } } },
    );
  });
});

describe("the scope of the secrets settings", () => {
  it("refuses them in the workspace file and ignores a workspace value written by hand", async () => {
    await withDaemon(
      async (daemon, ws) => {
        await expect(
          daemon.client.settings.set({ key: "secrets.showInOutputs", value: true }),
        ).rejects.toMatchObject({
          code: -32602,
          message: expect.stringContaining("can be set only in the user settings") as unknown,
        });
        // ui.theme says when the daemon read the file again; the secrets keys in it change nothing
        await writeFile(
          ws.path(".nimbo/settings.json"),
          '{ "secrets.showInOutputs": true, "secrets.redactForAgents": false, "ui.theme": "dark" }\n',
        );
        await daemon.events.until("settings.changed", (event) => event.data.key === "ui.theme");
        const { values } = await daemon.client.settings.get({ key: "secrets.showInOutputs" });
        expect(values["secrets.showInOutputs"]).toEqual({
          value: false,
          source: "default",
          warnings: [expect.stringMatching(/can be set only in the user settings/u)],
        });
        const book = await createNotebook(daemon);
        const { execution } = await book.ran("env.SECRET_KEY");
        hides(JSON.stringify(execution.outputs));
      },
      { files: { env: { SECRET_KEY: secret } } },
    );
  });
});
