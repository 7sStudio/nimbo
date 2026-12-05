// Tests the secrets.* settings through the real child: secrets shown as they are while revealed (the token still
// masked, a route's own 500 text still masked, no call result flagged), changed live without a restart, a cap that never
// leaves part of a secret behind, live keys held back from env and process.env and named once, the key prefixes, the
// minimum length and the extra patterns, the kernel log's own lever, and the secrets' flags (show for one value, live
// without a prefix).
import { compileCell } from "@jsnb/test-tools/kernel";
import { beforeAll, describe, expect, it } from "vitest";

import { withKernel } from "./fixtures/kernelWorld.js";
import { cellBook } from "./fixtures/realmHarness.js";
import type { KernelSecrets } from "./ipc/messages.js";
import { defaultSecrets } from "./ipc/messages.js";

const secret = "abcd-secret-1234";
const token = "daemon-token-0123456789";
/** Built at run time, so no key sits in the repository. */
const live = ["sk", "live", "Zz9".repeat(6)].join("_");
const test = ["sk", "test", "Zz9".repeat(6)].join("_");

const secrets = (over: Partial<KernelSecrets> = {}): KernelSecrets => ({
  ...defaultSecrets(),
  always: [token],
  ...over,
});

const book = cellBook({
  print: [
    "console.log(env.SECRET + ' ' + process.env.TOKEN_ECHO)",
    "const shown = env.SECRET",
    "export function get() { return env.SECRET }",
    "route('GET /boom', () => { throw new Error(env.SECRET) })",
  ].join("\n"),
  fail: "throw new Error(env.SECRET)",
  long: "console.log('x'.repeat(30) + env.SECRET + 'y'.repeat(30))",
  inspected:
    "const padded = 'x'.repeat(495) + env.SECRET; const short = 'x'.repeat(55) + env.SECRET; padded",
  liveKeys:
    "console.log(typeof process.env.LIVE, typeof process.env.FROM_DAEMON, env.has('LIVE'), env.TEST_KEY.length)",
  readLive: "env.LIVE",
  raw: "require('node:fs').writeSync(1, env.SECRET + ' ' + process.env.TOKEN_ECHO + '\\n')",
  prefixes:
    "console.log(['sk', 'test', 'Qq1'.repeat(4)].join('_') + ' ' + env.SHORT + ' order-42-xyz')",
  flagged:
    "console.log(env.SECRET + ' ' + env.DEBUG_TOKEN + ' ' + typeof process.env.PROD + ' ' + env.has('PROD'))",
  readProd: "env.PROD",
  rawFlagged: "require('node:fs').writeSync(1, env.DEBUG_TOKEN + ' ' + env.SECRET + '\\n')",
});

beforeAll(() => {
  book.compile(compileCell);
});

const text = (value: unknown): string => JSON.stringify(value);
const streams = (events: readonly unknown[]): string =>
  events
    .flatMap((event) => {
      const output = (event as { kind: string; output?: { kind: string; text?: string } }).output;
      return output?.kind === "stream" ? [output.text ?? ""] : [];
    })
    .join("");

describe("secrets shown in outputs, through the real kernel", () => {
  it("shows secrets as they are, never the token, never in a route's own 500, and flags no call", async () => {
    await withKernel(
      async ({ kernel, run, until, seen }) => {
        const events = await run(book.cell("print"));
        expect(streams(events)).toBe(`${secret} ***\n`);
        const failed = await run(book.cell("fail"));
        expect(failed.at(-1)).toMatchObject({ status: "error", error: { message: secret } });
        expect(await kernel.call("get", [])).toEqual({ value: secret, redacted: false });
        const [binding] = await kernel.bindings({ names: ["shown"], full: true });
        expect(binding).toMatchObject({ preview: `'${secret}'`, json: secret });
        const response = await kernel.handleRoute({
          method: "GET",
          path: "/boom",
          search: "",
          headers: {},
          rawBody: "",
        });
        expect(Buffer.from(response.body, "base64").toString("utf8")).toBe("Error: ***");
        await until(({ late }) => late.length >= 1);
        expect(text(seen.late)).toContain(secret);
      },
      {
        env: { SECRET: secret },
        kernel: { secrets: secrets({ reveal: true }), env: { ...process.env, TOKEN_ECHO: token } },
      },
    );
  });

  it("changes from masked to shown and back without a restart", async () => {
    await withKernel(
      async ({ kernel, run }) => {
        expect(streams(await run(book.cell("print")))).toBe("*** ***\n");
        kernel.secrets(secrets({ reveal: true }));
        expect(streams(await run(book.cell("print")))).toBe(`${secret} ***\n`);
        kernel.secrets(secrets());
        expect(streams(await run(book.cell("print")))).toBe("*** ***\n");
      },
      {
        env: { SECRET: secret },
        kernel: { secrets: secrets(), env: { ...process.env, TOKEN_ECHO: token } },
      },
    );
  });
});

describe("caps keep clear of secrets", () => {
  it("cuts a stream before a secret the cap would split while secrets are shown", async () => {
    const cut = async (reveal: boolean) =>
      withKernel(async ({ run }) => streams(await run(book.cell("long"))), {
        env: { SECRET: secret },
        kernel: { secrets: secrets({ reveal }), limits: { maxStreamBytes: 38 } },
      });
    expect(await cut(true)).toBe(`${"x".repeat(30)}[output truncated]`);
    // masked first, the cut then falls after the mask
    expect(await cut(false)).toBe(`${"x".repeat(30)}***${"y".repeat(5)}[output truncated]`);
  });

  it("masks the start of a secret util.inspect's own cut of a long string left in a repr", async () => {
    await withKernel(
      async ({ kernel, run }) => {
        const events = await run(book.cell("inspected"));
        const value = text(events);
        expect(value).not.toContain("abcd");
        const [binding] = await kernel.bindings({ names: ["short"] });
        expect(binding?.preview).toMatch(/^'x+\*\*\*'\.\.\. 11 more characters$/u);
      },
      { env: { SECRET: secret }, kernel: { secrets: secrets() } },
    );
  });
});

describe("live keys", () => {
  it("holds them back from env and process.env and names them once per kernel, never their values", async () => {
    await withKernel(
      async ({ kernel, run }) => {
        const first = streams(await run(book.cell("liveKeys")));
        expect(first).toContain("undefined undefined false 26");
        expect(first).toMatch(/nimbo held back (LIVE, FROM_DAEMON|FROM_DAEMON, LIVE)/u);
        expect(first).toContain("secrets.allowLiveKeys");
        expect(first).not.toContain("Zz9");
        const second = streams(await run(book.cell("liveKeys")));
        expect(second).not.toContain("held back");
        const failed = await run(book.cell("readLive"));
        expect(failed.at(-1)).toMatchObject({
          status: "error",
          error: { name: "LiveKeyHeldBack", data: { name: "LIVE" } },
        });
        kernel.secrets(secrets({ allowLiveKeys: true }));
        const allowed = streams(await run(book.cell("liveKeys")));
        // a key of nimbo's own environment needs a new kernel; one of .env passes at the next run
        expect(allowed).toBe("string undefined true 26\n");
        kernel.secrets(secrets());
        expect(streams(await run(book.cell("liveKeys")))).toBe("undefined undefined false 26\n");
      },
      {
        env: { LIVE: live, TEST_KEY: test },
        kernel: { secrets: secrets(), env: { ...process.env, FROM_DAEMON: live } },
      },
    );
  });

  it("passes them with secrets.allowLiveKeys on from the start", async () => {
    await withKernel(
      async ({ run }) => {
        const out = streams(await run(book.cell("liveKeys")));
        expect(out).toBe("string string true 26\n");
      },
      {
        env: { LIVE: live, TEST_KEY: test },
        kernel: {
          secrets: secrets({ allowLiveKeys: true }),
          env: { ...process.env, FROM_DAEMON: live },
        },
      },
    );
  });
});

describe("the secrets' flags", () => {
  const debugToken = "debug-token-5678";
  const prod = "plain-prod-value-42";

  it("shows only the value flagged show, holds a flagged live one back and names it, and passes it when allowed", async () => {
    await withKernel(
      async ({ kernel, run }) => {
        const flags = { DEBUG_TOKEN: { show: true }, PROD: { live: true } } as const;
        kernel.secrets(secrets({ flags }));
        const first = streams(await run(book.cell("flagged")));
        expect(first).toContain(`*** ${debugToken} undefined false\n`);
        expect(first).toMatch(/nimbo held back PROD: live keys do not reach the kernel/u);
        expect(first).not.toContain(prod);
        const failed = await run(book.cell("readProd"));
        expect(failed.at(-1)).toMatchObject({
          status: "error",
          error: { name: "LiveKeyHeldBack", data: { name: "PROD" } },
        });
        kernel.secrets(secrets({ flags, allowLiveKeys: true }));
        expect(streams(await run(book.cell("flagged")))).toBe(`*** ${debugToken} string true\n`);
        kernel.secrets(secrets());
        expect(streams(await run(book.cell("flagged")))).toBe("*** *** string true\n");
      },
      {
        env: { SECRET: secret, DEBUG_TOKEN: debugToken, PROD: prod },
        kernel: { secrets: secrets() },
      },
    );
  });

  it("keeps a value flagged show masked in the kernel log while its lever is on", async () => {
    await withKernel(
      async ({ run, until, seen }) => {
        await run(book.cell("rawFlagged"));
        await until(({ logs }) => logs.some((line) => line.includes("***")));
        expect(seen.logs.join("\n")).toContain("*** ***");
        expect(seen.logs.join("\n")).not.toContain(debugToken);
      },
      {
        env: { SECRET: secret, DEBUG_TOKEN: debugToken },
        kernel: { secrets: secrets({ flags: { DEBUG_TOKEN: { show: true } } }) },
      },
    );
  });
});

describe("what a secret is", () => {
  it("follows the key prefixes, the minimum length and the extra patterns", async () => {
    const run = async (over: Partial<KernelSecrets>) =>
      withKernel(async ({ run: go }) => streams(await go(book.cell("prefixes"))), {
        env: { SHORT: "pass12" },
        kernel: { secrets: secrets(over) },
      });
    const printed = ["sk", "test", "Qq1".repeat(4)].join("_");
    expect(await run({})).toBe("*** pass12 order-42-xyz\n");
    expect(await run({ matchKeyPrefixes: false })).toBe(`${printed} pass12 order-42-xyz\n`);
    expect(await run({ minLength: 4 })).toBe("*** *** order-42-xyz\n");
    expect(await run({ patterns: [String.raw`order-\d+`] })).toBe("*** pass12 ***-xyz\n");
  });
});

describe("the kernel log", () => {
  it("is redacted unless its lever is off, and never shows the token", async () => {
    const lines = async (over: Partial<KernelSecrets>) =>
      withKernel(
        async ({ run, until, seen }) => {
          await run(book.cell("raw"));
          await until(({ logs }) => logs.some((line) => line.includes("***")));
          return seen.logs.join("\n");
        },
        {
          env: { SECRET: secret },
          kernel: { secrets: secrets(over), env: { ...process.env, TOKEN_ECHO: token } },
        },
      );
    expect(await lines({})).toContain("*** ***");
    expect(await lines({ revealLogs: true })).toContain(`${secret} ***`);
    expect(await lines({ reveal: true })).toContain("*** ***");
  });
});
