// The bridge suite, the secrets.* settings in client cells (real kernel, daemon and page): with secrets shown, a
// secret crossing the bridge reaches the client cell and its outputs as it is, with no warning, while an agent reading
// the same run gets ***; a cap of the page leaves no start of it behind; the public names decide what a client cell's
// env holds and say so in its error; a live key never reaches the page while live keys are held back; the secrets'
// flags do the same in the page: one value shown, a public flag either way, a live flag held back.
import type { SettingsKey } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import type { Daemon } from "../../../fixtures/daemon.js";
import { bridgeSuite } from "../../../fixtures/bridge.js";
import { valueOf } from "../../../fixtures/notebook.js";

const { withBridge } = bridgeSuite();

const secret = "supersecret-stripe-4242";
/** Built at run time, so no key sits in the repository. */
const live = ["sk", "live", "Zz9".repeat(6)].join("_");

const user = (daemon: Daemon, key: SettingsKey, value: unknown) =>
  daemon.client.settings.set({ key, value, scope: "user" });

const exports = "export function leak() { return env.STRIPE_SECRET_KEY }";

describe("secrets shown in client cells", () => {
  it("reach the page as they are with no warning, while an agent reads ***", async () => {
    await withBridge(
      async ({ daemon, notebook, server, client, run }) => {
        await user(daemon, "secrets.showInOutputs", true);
        await server(exports);
        const cell = await client("const key = await leak(); console.log(key); key");
        const agentRun = await run(cell);
        expect(JSON.stringify(agentRun)).not.toContain(secret);
        expect(JSON.stringify(agentRun)).not.toContain("redacted a secret");
        const page = daemon.socket({ client: "ui" });
        const { execution } = await page.cell.outputs({ notebook, cell });
        expect(valueOf(execution)).toBe(secret);
        expect(execution?.outputs).toContainEqual({
          kind: "stream",
          stream: "stdout",
          text: `${secret}\n`,
        });
        page.close();
      },
      { files: { env: { STRIPE_SECRET_KEY: secret } } },
    );
  });

  it("are never cut in half by the page's stream cap", async () => {
    await withBridge(
      async ({ daemon, notebook, server, client, run }) => {
        await user(daemon, "secrets.showInOutputs", true);
        await daemon.client.settings.set({ key: "outputs.maxStreamBytes", value: 40 });
        await server(exports);
        const cell = await client("console.log('x'.repeat(30) + (await leak()) + 'y'.repeat(30))");
        await run(cell);
        const page = daemon.socket({ client: "ui" });
        const { execution } = await page.cell.outputs({ notebook, cell });
        const printed = (execution?.outputs ?? [])
          .flatMap((output) => (output.kind === "stream" ? [output.text] : []))
          .join("");
        expect(printed).toMatch(/^x+\[output truncated\]\n$/u);
        page.close();
      },
      { files: { env: { STRIPE_SECRET_KEY: secret } } },
    );
  });
});

describe("the public names", () => {
  it("decide what a client cell's env holds, and its error names them", async () => {
    await withBridge(
      async ({ daemon, notebook, client, run }) => {
        await user(daemon, "secrets.publicNames", ["SITE_*"]);
        const read = await run(await client("env.SITE_URL"));
        expect(valueOf(read)).toBe("https://example.com");
        const refused = await run(await client("env.PUBLIC_URL"));
        expect(refused.error).toMatchObject({ name: "EnvNotPublic" });
        expect(refused.error?.message).toContain("only SITE_* names reach the browser");
        // a public name is no secret: the server shows it as it is
        const page = daemon.socket({ client: "ui" });
        expect(valueOf((await page.cell.outputs({ notebook, cell: read.cell })).execution)).toBe(
          "https://example.com",
        );
        page.close();
      },
      { files: { env: { SITE_URL: "https://example.com", PUBLIC_URL: "https://other.example" } } },
    );
  });

  it("never pass a live key to the page while live keys are held back", async () => {
    await withBridge(
      async ({ daemon, client, run }) => {
        await user(daemon, "secrets.matchKeyPrefixes", false);
        const held = await run(await client("env.has('PUBLIC_KEY')"));
        expect(valueOf(held)).toBe(false);
        await user(daemon, "secrets.allowLiveKeys", true);
        const passed = await run(await client("env.has('PUBLIC_KEY')"));
        expect(valueOf(passed)).toBe(true);
      },
      { files: { env: { PUBLIC_KEY: live } } },
    );
  });
});

describe("the secrets' flags in client cells", () => {
  it("show one value as it is in the page while the others and the agent read ***", async () => {
    await withBridge(
      async ({ daemon, notebook, server, client, run }) => {
        await daemon.client.secrets.flag({ name: "STRIPE_SECRET_KEY", show: true });
        await server(`${exports}\nexport const other = () => env.OTHER_KEY`);
        const cell = await client("console.log(await leak(), await other())");
        const agentRun = await run(cell);
        expect(JSON.stringify(agentRun)).not.toContain(secret);
        const page = daemon.socket({ client: "ui" });
        const { execution } = await page.cell.outputs({ notebook, cell });
        expect(execution?.outputs).toContainEqual({
          kind: "stream",
          stream: "stdout",
          text: `${secret} ***\n`,
        });
        page.close();
      },
      { files: { env: { STRIPE_SECRET_KEY: secret, OTHER_KEY: "other-secret-value-9" } } },
    );
  });

  it("give a client cell a name flagged public, keep one flagged private, and hold back one flagged live", async () => {
    await withBridge(
      async ({ daemon, client, run }) => {
        await daemon.client.secrets.flag({ name: "MAPS_KEY", public: true });
        await daemon.client.secrets.flag({ name: "PUBLIC_TOKEN", public: false });
        await daemon.client.secrets.flag({ name: "PUBLIC_PROD", live: true });
        const read = await run(
          await client("[env.MAPS_KEY, env.has('PUBLIC_TOKEN'), env.has('PUBLIC_PROD')]"),
        );
        expect(read.error).toBeUndefined();
        expect(valueOf(read)).toEqual(["maps-value-1234", false, false]);
      },
      {
        files: {
          env: {
            MAPS_KEY: "maps-value-1234",
            PUBLIC_TOKEN: "private-after-all-1",
            PUBLIC_PROD: "prod-value-12345",
          },
        },
      },
    );
  });
});
