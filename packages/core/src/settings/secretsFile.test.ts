// Tests .nimbo/secrets.json: the strict read (an entry that cannot be read ignored with one warning, keeping what of it
// protects; a malformed file read as nothing, said), the clean write (names sorted, defaults and stale names left out,
// no file when nothing is left), and what applies of it: protective flags at once, weakening ones once trusted.
import { describe, expect, it } from "vitest";

import { parseSecretsFile, resolveSecretFlags, secretsFileText } from "./secretsFile.js";
import type { WeakeningFlag } from "./secrets.js";

const trusted = (entries: Record<string, readonly WeakeningFlag[]>) =>
  new Map(Object.entries(entries).map(([name, flags]) => [name, new Set(flags)]));

describe("parseSecretsFile", () => {
  it("reads every flag of a well-formed file", () => {
    const read = parseSecretsFile(
      JSON.stringify({
        STRIPE_KEY: { live: true, note: "restricted, read-only" },
        MAPS_KEY: { public: true },
        DEBUG_TOKEN: { show: true },
      }),
    );
    expect(read.malformed).toBe(false);
    expect(read.warnings).toEqual([]);
    expect(Object.fromEntries(read.entries)).toEqual({
      STRIPE_KEY: { live: true, note: "restricted, read-only" },
      MAPS_KEY: { public: true },
      DEBUG_TOKEN: { show: true },
    });
  });

  it("ignores an entry with an unknown flag or a wrong type, with one warning each, keeping its protection", () => {
    const read = parseSecretsFile(
      JSON.stringify({
        A: { live: true, colour: "red" },
        B: { public: "yes", show: true },
        C: { public: false, note: 3 },
        D: "live",
        "bad name": { live: true },
        E: { note: "x".repeat(201) },
      }),
    );
    expect(read.malformed).toBe(false);
    expect(read.warnings).toEqual([
      ".nimbo/secrets.json: the entry A is ignored: colour is not a flag (live, public, show, note)",
      ".nimbo/secrets.json: the entry B is ignored: public is not true or false",
      ".nimbo/secrets.json: the entry C is ignored: note is not text",
      ".nimbo/secrets.json: the entry D is ignored: it is not an object of flags",
      ".nimbo/secrets.json: the entry bad name is ignored: it is not a .env name",
      ".nimbo/secrets.json: the entry E is ignored: note is over 200 characters",
    ]);
    expect(Object.fromEntries(read.entries)).toEqual({ A: { live: true }, C: { public: false } });
  });

  it("reads a file that is not one JSON object as malformed, and says what applies instead", () => {
    for (const text of ["{ not json", "[]", "null", '"x"']) {
      const read = parseSecretsFile(text);
      expect(read.malformed).toBe(true);
      expect(read.entries.size).toBe(0);
      expect(read.warnings[0]).toMatch(
        /^\.nimbo\/secrets\.json is not read: .*the live and public: false flags read before still apply; fix it by hand\.$/u,
      );
    }
  });

  it("keeps a name that is an Object property as an entry of its own", () => {
    const read = parseSecretsFile('{"__proto__": {"live": true}, "constructor": {"show": true}}');
    expect([...read.entries.keys()]).toEqual(["__proto__", "constructor"]);
    expect(Object.getPrototypeOf(Object.fromEntries(read.entries))).toBe(Object.prototype);
  });
});

describe("secretsFileText", () => {
  it("writes the names sorted, the flags in one order, defaults and names gone from .env left out", () => {
    const entries = new Map([
      ["ZED", { note: "last", show: true, live: true }],
      ["ALPHA", { public: false }],
      ["GONE", { live: true }],
      ["PLAIN", { live: false, show: false, note: "" }],
    ]);
    expect(secretsFileText(entries, ["ALPHA", "PLAIN", "ZED"])).toBe(
      [
        "{",
        '  "ALPHA": {',
        '    "public": false',
        "  },",
        '  "ZED": {',
        '    "live": true,',
        '    "show": true,',
        '    "note": "last"',
        "  }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("writes nothing when nothing is left", () => {
    expect(secretsFileText(new Map([["A", { live: false }]]), ["A"])).toBeUndefined();
    expect(secretsFileText(new Map([["A", { live: true }]]), [])).toBeUndefined();
  });
});

describe("resolveSecretFlags", () => {
  const entries = new Map([
    ["LIVE", { live: true }],
    ["PUBLIC_PRIVATE", { public: false, show: true }],
    ["MAPS_KEY", { public: true }],
    ["DEBUG_TOKEN", { show: true, note: "for me" }],
    ["PUBLIC_URL", { public: true, show: true }],
  ]);

  it("applies protective flags at once and holds weakening ones back until trusted", () => {
    const { flags, pending } = resolveSecretFlags(entries, new Map(), ["PUBLIC_*"]);
    expect(flags).toEqual({ LIVE: { live: true }, PUBLIC_PRIVATE: { public: false } });
    expect(Object.fromEntries(pending)).toEqual({
      PUBLIC_PRIVATE: ["show"],
      MAPS_KEY: ["public"],
      DEBUG_TOKEN: ["show"],
    });
  });

  it("applies a weakening flag the person accepted, and only that one", () => {
    const { flags, pending } = resolveSecretFlags(
      entries,
      trusted({ MAPS_KEY: ["public"], DEBUG_TOKEN: ["show"], LIVE: ["public", "show"] }),
      ["PUBLIC_*"],
    );
    expect(flags).toEqual({
      LIVE: { live: true },
      PUBLIC_PRIVATE: { public: false },
      MAPS_KEY: { public: true },
      DEBUG_TOKEN: { show: true },
    });
    expect(Object.fromEntries(pending)).toEqual({ PUBLIC_PRIVATE: ["show"] });
  });
});
