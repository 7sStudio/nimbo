// Tests redaction of every string that leaves the page: streams,
// values, the DOM output, late errors, a failed status and realm.snapshot.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { World } from "../fixtures/world.js";
import { createWorld } from "../fixtures/world.js";

let world: World;
beforeEach(async () => {
  world = await createWorld();
});
afterEach(async () => {
  await world.dispose();
});

/** A fixture secret, built at run time so the repository holds no secret-looking literal. */
const secret = "sk_test_".concat("4eC39HqLyjWDarjtT1zdp7dc");
const bindings = { secret: { kind: "value", json: secret } } as const;
const lateThrow = "setTimeout(() => { throw new Error(secret) }, 0)"; // under test: a late error carrying the secret

describe("every output of a run", () => {
  it("leaves the page with the secret as ***", async () => {
    const source = `console.log(secret)\ndisplay.html('<b>' + secret + '</b>')\n${lateThrow};\n({ key: secret })`;
    const run = await world.run(source, { bindings });
    await world.transport.until((r) => r.execution === run.execution && r.output?.kind === "error");
    const sent = JSON.stringify(world.transport.calls);
    expect(sent).not.toContain(secret.slice(8));
    const [stream, value, dom, error] = world.transport.outputsOf(run.execution);
    expect([stream, value, dom]).toEqual([
      { kind: "stream", stream: "stdout", text: "***\n" },
      { kind: "value", json: { key: "***" }, repr: "{ key: '***' }", truncated: false },
      { kind: "dom", html: "<b>***</b>", text: "***" },
    ]);
    expect(error).toMatchObject({ kind: "error", error: { message: "***" } });
  });

  it("redacts a failed status and realm.snapshot", async () => {
    const run = await world.run("display.html(secret)\nthrow new Error('bad ' + secret)", {
      bindings,
    });
    expect(run.status.error).toMatchObject({ message: "bad ***" });
    expect(run.status.error?.raw).not.toContain(secret.slice(8));
    expect(await world.realm.handle("realm.snapshot", { cell: run.cell, html: true })).toEqual({
      html: "***",
      text: "***",
      rendered: true,
      truncated: false,
    });
  });
});

const settings = {
  reveal: false,
  always: [] as string[],
  matchKeyPrefixes: true,
  publicNames: ["PUBLIC_*", "*_PUBLISHABLE_KEY"],
  patterns: [] as string[],
};
const limits = { rpcTimeoutMs: 60_000, maxBytesPerValue: 5_242_880, maxValueBytes: 262_144 };

describe("the secrets settings in the page", () => {
  it("shows what the run received as it is with reveal, the token still masked", async () => {
    const token = "daemon-token-0123456789";
    const run = await world.run(`console.log(secret + ' ' + ${JSON.stringify(token)})`, {
      bindings,
      secrets: { ...settings, reveal: true, always: [token] },
    });
    expect(run.outputs).toEqual([{ kind: "stream", stream: "stdout", text: `${secret} ***\n` }]);
  });

  it("drops the longest secret's length before a cut while it shows secrets, so none is left half shown", async () => {
    const plain = { secret: { kind: "value", json: "hunter22-hunter22" } } as const;
    const run = await world.run("console.log('x'.repeat(30) + secret + 'y'.repeat(30))", {
      bindings: plain,
      secrets: { ...settings, reveal: true, longest: 17 },
      limits: { ...limits, maxStreamBytes: 40 },
    });
    const printed = run.outputs
      .map((output) => (output.kind === "stream" ? output.text : ""))
      .join("");
    expect(printed).toBe(`${"x".repeat(24)}[output truncated]\n`);
  });

  it("keeps a cut clear of a token and masks the extra patterns", async () => {
    const run = await world.run(
      "console.log('x'.repeat(29) + ' ' + secret + ' order-42'); 'y'.repeat(70) + ' ' + secret + ' order-7'",
      {
        bindings,
        secrets: { ...settings, patterns: [String.raw`order-\d+`] },
        limits: { ...limits, maxStreamBytes: 40 },
      },
    );
    const [stream] = run.outputs;
    expect(stream).toEqual({ kind: "stream", stream: "stdout", text: `${"x".repeat(29)} ` });
    expect(JSON.stringify(run.outputs)).not.toContain("4eC39");
    expect(JSON.stringify(run.outputs)).not.toContain("order-7");
    expect(JSON.stringify(run.outputs)).toContain("*** ***");
  });

  it("leaves the key prefixes as they are with their match off", async () => {
    const run = await world.run("console.log(secret)", {
      bindings,
      secrets: { ...settings, matchKeyPrefixes: false },
    });
    expect(run.outputs).toEqual([{ kind: "stream", stream: "stdout", text: `${secret}\n` }]);
  });

  it("reads the public names of the settings, and names them when a name is not one", async () => {
    const run = await world.run("env.SITE_URL", {
      env: { SITE_URL: "https://example.com" },
      secrets: { ...settings, publicNames: ["SITE_*"] },
    });
    expect(run.outputs[0]).toMatchObject({ json: "https://example.com" });
    const refused = await world.run("env.PUBLIC_URL", {
      secrets: { ...settings, publicNames: ["SITE_*"] },
    });
    expect(refused.status.error).toMatchObject({ name: "EnvNotPublic" });
    expect(refused.status.error?.message).toContain("only SITE_* names reach the browser");
  });
});
