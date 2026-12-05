// Tests the environment: .env into the env built-in and process.env, keys that leave the file, the redaction set, and
// a .env that is not a regular file of at most 1 MiB (a directory, a FIFO (fixtures/fifo.ts), a larger file) refused at
// once as EnvUnreadable with the reason.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Environment, ProcessEnv } from "./environment.js";
import { createEnvironment } from "./environment.js";
import { makeFifo } from "./fixtures/fifo.js";
import type { KernelSecrets } from "./ipc/messages.js";
import { defaultSecrets } from "./ipc/messages.js";

let workspace = "";
const writeEnv = (text: string): void => {
  writeFileSync(join(workspace, ".env"), text);
};

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "nimbo-env-"));
});
afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

describe("createEnvironment", () => {
  it("reads .env into the env built-in and process.env, and a missing file as empty", () => {
    const processEnv: ProcessEnv = { HOME: "/home" };
    const environment: Environment = createEnvironment(workspace, processEnv);
    expect(Object.keys(environment.env)).toEqual([]);
    writeEnv("API_KEY=abcdefgh123\nHOME=/work\n");
    environment.reload();
    expect(environment.env.API_KEY).toBe("abcdefgh123");
    expect(processEnv).toEqual({ HOME: "/work", API_KEY: "abcdefgh123" });
  });

  it("gives a key that leaves the file its earlier process.env value, or removes it", () => {
    const processEnv: ProcessEnv = { HOME: "/home" };
    writeEnv("API_KEY=abcdefgh123\nHOME=/work\n");
    const environment = createEnvironment(workspace, processEnv);
    writeEnv("OTHER=1\n");
    environment.reload();
    expect(processEnv).toEqual({ HOME: "/home", OTHER: "1" });
  });

  it("redacts the non-public values of 8 characters or more", () => {
    writeEnv("SECRET=abcdefgh123\nPUBLIC_URL=https://example.com\nSHORT=3000\n");
    const { redact } = createEnvironment(workspace, {});
    expect(redact("abcdefgh123 https://example.com 3000")).toBe("*** https://example.com 3000");
  });
});

describe("createEnvironment with a .env that is not a regular file of at most 1 MiB", () => {
  it("refuses a .env that is a directory, a FIFO or over 1 MiB as EnvUnreadable with the reason", () => {
    const path = join(workspace, ".env");
    const refusal = (reason: string) => ({ name: "EnvUnreadable", data: { path, reason } });
    mkdirSync(path);
    expect(() => createEnvironment(workspace, {})).toThrow(
      expect.objectContaining(refusal("it is a directory, not a regular file")),
    );
    rmSync(path, { recursive: true });
    makeFifo(path);
    expect(() => createEnvironment(workspace, {})).toThrow(
      expect.objectContaining(refusal("it is a FIFO (a named pipe), not a regular file")),
    );
    rmSync(path);
    writeEnv(`BIG=${"x".repeat(1024 * 1024)}\n`);
    expect(() => createEnvironment(workspace, {})).toThrow(
      expect.objectContaining(refusal("it holds 1048581 bytes, over the 1048576 allowed")),
    );
  });
});

describe("createEnvironment and live keys", () => {
  /** Built at run time, so no key sits in the repository. */
  const live = ["rk", "live", "Zz9".repeat(6)].join("_");
  const settings = (over: Partial<KernelSecrets> = {}): KernelSecrets => ({
    ...defaultSecrets(),
    ...over,
  });

  it("holds a live key of .env back from env and process.env, names it once, and still masks it", () => {
    writeEnv(`LIVE=${live}\nOTHER=value-1234\n`);
    const processEnv: ProcessEnv = {};
    const environment = createEnvironment(workspace, processEnv, ["FROM_DAEMON"]);
    expect(processEnv).toEqual({ OTHER: "value-1234" });
    expect(Object.keys(environment.env)).toEqual(["OTHER"]);
    expect(() => environment.env.LIVE).toThrow(
      expect.objectContaining({ name: "LiveKeyHeldBack", data: { name: "LIVE" } }),
    );
    expect(environment.unannounced()).toEqual(["FROM_DAEMON", "LIVE"]);
    expect(environment.unannounced()).toEqual([]);
    expect(environment.redact(live)).toBe("***");
  });

  it("passes it once allowed, and takes it back with what nimbo's environment passed once disallowed", () => {
    writeEnv(`LIVE=${live}\n`);
    const processEnv: ProcessEnv = {};
    const environment = createEnvironment(workspace, processEnv);
    environment.configure(settings({ allowLiveKeys: true }));
    expect(processEnv).toEqual({ LIVE: live });
    expect(environment.env.LIVE).toBe(live);
    expect(environment.unannounced()).toEqual([]);
    processEnv.INHERITED = live;
    environment.configure(settings());
    expect(processEnv).toEqual({});
    expect(environment.unannounced()).toEqual(["LIVE"]);
  });

  it("shows secrets as they are once configured so, masking the always strings and keeping strict", () => {
    writeEnv("SECRET=abcdefgh123\nPUBLIC_URL=https://example.com\n");
    const environment = createEnvironment(workspace, {});
    environment.configure(settings({ reveal: true, always: ["tok-12"] }));
    expect(environment.redact("abcdefgh123 tok-12")).toBe("abcdefgh123 ***");
    expect(environment.strict("abcdefgh123 tok-12")).toBe("*** ***");
    expect(environment.redact.safeEnd("x abcdefgh123", 4)).toBe(2);
    expect(environment.strict.inspected("'abcdefg'... 4 more characters")).toBe(
      "'***'... 4 more characters",
    );
    environment.configure(settings({ publicNames: ["SECRET"] }));
    expect(environment.redact("abcdefgh123")).toBe("abcdefgh123");
  });
});

describe("createEnvironment and the secrets' flags", () => {
  const settings = (over: Partial<KernelSecrets> = {}): KernelSecrets => ({
    ...defaultSecrets(),
    ...over,
  });

  it("holds a variable flagged live back, with what nimbo's environment gave that name, and passes it once allowed", () => {
    writeEnv("PROD_TOKEN=plain-prod-value\nOTHER=value-1234\n");
    const processEnv: ProcessEnv = { PROD_TOKEN: "inherited-value" };
    const environment = createEnvironment(workspace, processEnv);
    expect(processEnv.PROD_TOKEN).toBe("plain-prod-value");
    environment.configure(settings({ flags: { PROD_TOKEN: { live: true } } }));
    expect(processEnv).toEqual({ OTHER: "value-1234" });
    expect(() => environment.env.PROD_TOKEN).toThrow(
      expect.objectContaining({ name: "LiveKeyHeldBack", data: { name: "PROD_TOKEN" } }),
    );
    expect(environment.unannounced()).toEqual(["PROD_TOKEN"]);
    expect(environment.redact("plain-prod-value")).toBe("***");
    environment.configure(settings({ allowLiveKeys: true, flags: { PROD_TOKEN: { live: true } } }));
    expect(environment.env.PROD_TOKEN).toBe("plain-prod-value");
  });

  it("shows only the flagged value to outputs, never in strict, never a held-back one", () => {
    const live = ["sk", "live", "Zz9".repeat(6)].join("_");
    writeEnv(`DEBUG_TOKEN=debug-value-123\nSECRET=abcdefgh123\nLIVE=${live}\n`);
    const environment = createEnvironment(workspace, {});
    environment.configure(
      settings({ flags: { DEBUG_TOKEN: { show: true }, LIVE: { show: true } } }),
    );
    expect(environment.redact(`debug-value-123 abcdefgh123 ${live}`)).toBe(
      "debug-value-123 *** ***",
    );
    expect(environment.strict("debug-value-123")).toBe("***");
  });

  it("follows a public flag over the patterns, either way", () => {
    writeEnv("PUBLIC_KEY=public-but-secret\nMAPS_KEY=maps-value-123\n");
    const environment = createEnvironment(workspace, {});
    environment.configure(
      settings({ flags: { PUBLIC_KEY: { public: false }, MAPS_KEY: { public: true } } }),
    );
    expect(environment.redact("public-but-secret maps-value-123")).toBe("*** maps-value-123");
  });
});
