// Tests the secrets rules and the one decision of what each consumer sees: the extra patterns refused with their
// reason, the public names, live keys, secretsPolicy over every lever, and the secrets.* keys user-only in the schema,
// in resolveSettings and in validateSetting.
import { describe, expect, it } from "vitest";

import { settingsJsonSchema } from "./jsonSchema.js";
import { resolveSettings, validateSetting } from "./resolve.js";
import { settingsDefaults, settingsKeys, isUserOnly } from "./schema.js";
import type { SecretFlags, SecretsConsumer } from "./secrets.js";
import {
  compilePatterns,
  isLiveKey,
  noteProblem,
  patternProblem,
  publicNameMatcher,
  secretKinds,
  secretsPolicy,
} from "./secrets.js";

/** Built at run time, so no key sits in the repository. */
const key = (kind: string, mode: string) => [kind, mode, "Zz9".repeat(6)].join("_");

describe("patternProblem", () => {
  it("accepts a pattern redaction can use, and refuses the rest with a reason", () => {
    expect(patternProblem(String.raw`order-\d+`)).toBeUndefined();
    expect(patternProblem("")).toBe("a pattern may not be empty");
    expect(patternProblem("a".repeat(201))).toMatch(/at most 200 characters/u);
    expect(patternProblem("(unclosed")).toMatch(/^\(unclosed is not a regular expression: /u);
    expect(patternProblem("a*")).toMatch(/matches the empty string/u);
    expect(patternProblem(String.raw`\*`)).toMatch(/matches \*\*\*, the mask itself/u);
    expect(patternProblem(String.raw`(a+)+b`)).toMatch(/nested quantifier/u);
    expect(patternProblem(String.raw`(\w*){2,}`)).toMatch(/nested quantifier/u);
    expect(patternProblem(String.raw`((a)+)+`)).toMatch(/nested quantifier/u);
    expect(patternProblem(String.raw`((a+))+`)).toMatch(/nested quantifier/u);
    expect(patternProblem(String.raw`(x|(b*))+`)).toMatch(/nested quantifier/u);
    expect(patternProblem(String.raw`(?:(a){2,}){2,}`)).toMatch(/nested quantifier/u);
    expect(patternProblem(String.raw`([a+])+`)).toBeUndefined();
    expect(patternProblem(String.raw`(a)+(b)+`)).toBeUndefined();
  });

  it("compiles only the patterns it accepts, each global", () => {
    const compiled = compilePatterns([String.raw`order-\d+`, "a*"]);
    expect(compiled.map((each) => [each.source, each.flags])).toEqual([
      [String.raw`order-\d+`, "g"],
    ]);
  });
});

describe("publicNameMatcher and isLiveKey", () => {
  it("matches names against patterns with * for any run of characters, dots taken literally", () => {
    const isPublic = publicNameMatcher(["PUBLIC_*", "*_PUBLISHABLE_KEY", "APP.NAME"]);
    expect(
      [
        "PUBLIC_URL",
        "STRIPE_PUBLISHABLE_KEY",
        "APP.NAME",
        "APPXNAME",
        "SECRET",
        "MY_PUBLIC",
      ].filter(isPublic),
    ).toEqual(["PUBLIC_URL", "STRIPE_PUBLISHABLE_KEY", "APP.NAME"]);
    expect(publicNameMatcher([])("PUBLIC_URL")).toBe(false);
  });

  it("knows live secret and restricted keys, never test or publishable ones", () => {
    expect(isLiveKey(key("sk", "live"))).toBe(true);
    expect(isLiveKey(key("rk", "live"))).toBe(true);
    expect(isLiveKey(key("sk", "test"))).toBe(false);
    expect(isLiveKey(key("pk", "live"))).toBe(false);
    expect(isLiveKey(` ${key("sk", "live")}`)).toBe(false);
  });
});

describe("secretsPolicy", () => {
  const reveals = (over: Record<string, unknown>) => {
    const policy = secretsPolicy({ ...settingsDefaults(), ...over });
    const consumers: readonly SecretsConsumer[] = ["page", "file", "agent", "log"];
    return {
      shown: consumers.filter((consumer) => policy.reveals(consumer)),
      agentReadsNeedRedaction: policy.agentReadsNeedRedaction,
    };
  };

  it("shows a secret to nobody by default", () => {
    expect(reveals({})).toEqual({ shown: [], agentReadsNeedRedaction: false });
  });

  it("shows it to the page alone when outputs show secrets, files and agents keeping their levers", () => {
    expect(reveals({ "secrets.showInOutputs": true })).toEqual({
      shown: ["page"],
      agentReadsNeedRedaction: true,
    });
    expect(reveals({ "secrets.showInOutputs": true, "secrets.redactFiles": false })).toEqual({
      shown: ["page", "file"],
      agentReadsNeedRedaction: true,
    });
    expect(reveals({ "secrets.showInOutputs": true, "secrets.redactForAgents": false })).toEqual({
      shown: ["page", "agent"],
      agentReadsNeedRedaction: false,
    });
  });

  it("never writes a file as it is while outputs mask secrets", () => {
    expect(reveals({ "secrets.redactFiles": false }).shown).toEqual([]);
  });

  it("gives the logs their own lever, and agents' reads of them their own", () => {
    expect(reveals({ "secrets.redactLogs": false })).toEqual({
      shown: ["log"],
      agentReadsNeedRedaction: true,
    });
  });

  it("carries the rules", () => {
    const { rules } = secretsPolicy({
      ...settingsDefaults(),
      "secrets.minLength": 12,
      "secrets.patterns": ["x-\\d+"],
    });
    expect(rules).toEqual({
      minLength: 12,
      matchKeyPrefixes: true,
      publicNames: ["PUBLIC_*", "*_PUBLISHABLE_KEY"],
      patterns: ["x-\\d+"],
      allowLiveKeys: false,
      flags: {},
    });
  });

  it("shows a flagged secret to the page, and to each other consumer only where its own lever is off", () => {
    const flagged = (over: Record<string, unknown>) => {
      const policy = secretsPolicy(
        { ...settingsDefaults(), ...over },
        { DEBUG_TOKEN: { show: true } },
      );
      const consumers: readonly SecretsConsumer[] = ["page", "file", "agent", "log"];
      return {
        all: consumers.filter((consumer) => policy.reveals(consumer)),
        flagged: consumers.filter((consumer) => policy.showsFlagged(consumer)),
        pageHoldsSecrets: policy.pageHoldsSecrets,
        agentReadsNeedRedaction: policy.agentReadsNeedRedaction,
      };
    };
    expect(flagged({})).toEqual({
      all: [],
      flagged: ["page"],
      pageHoldsSecrets: true,
      agentReadsNeedRedaction: true,
    });
    expect(flagged({ "secrets.redactFiles": false, "secrets.redactForAgents": false })).toEqual({
      all: ["agent"],
      flagged: ["page", "file", "agent"],
      pageHoldsSecrets: true,
      agentReadsNeedRedaction: false,
    });
  });

  it("shows nothing for a show flag on a public name, which is no secret", () => {
    const policy = secretsPolicy(settingsDefaults(), { PUBLIC_URL: { show: true } });
    expect([policy.showsFlagged("page"), policy.pageHoldsSecrets]).toEqual([false, false]);
  });
});

describe("secretKinds", () => {
  const kinds = (flags: Record<string, SecretFlags>, allowLiveKeys = false) =>
    secretKinds({ publicNames: ["PUBLIC_*"], allowLiveKeys, flags });

  it("makes a value with a live prefix live whatever its flag, and a flagged one live without a prefix", () => {
    const { isLive, heldBack } = kinds({ FLAGGED: { live: true } });
    expect(isLive("STRIPE", key("sk", "live"))).toBe(true);
    expect(isLive("FLAGGED", "plain-value-123")).toBe(true);
    expect(isLive("OTHER", "plain-value-123")).toBe(false);
    expect(heldBack("FLAGGED", "plain-value-123")).toBe(true);
    expect(kinds({ FLAGGED: { live: true } }, true).heldBack("FLAGGED", "plain-value-123")).toBe(
      false,
    );
  });

  it("lets a public flag win over the patterns either way, and shows only what is not public", () => {
    const { isPublic, shows } = kinds({
      PUBLIC_SECRET: { public: false, show: true },
      MAPS_KEY: { public: true, show: true },
    });
    expect(["PUBLIC_SECRET", "MAPS_KEY", "PUBLIC_URL", "OTHER"].filter(isPublic)).toEqual([
      "MAPS_KEY",
      "PUBLIC_URL",
    ]);
    expect(["PUBLIC_SECRET", "MAPS_KEY", "OTHER"].filter(shows)).toEqual(["PUBLIC_SECRET"]);
  });

  it("reads a name that is an Object property as having no flags", () => {
    expect(kinds({}).isPublic("constructor")).toBe(false);
    expect(kinds({}).isLive("toString", "x")).toBe(false);
  });
});

describe("noteProblem", () => {
  it("refuses a long note, a second line, and a secret's value inside it", () => {
    expect(noteProblem("restricted, read-only", ["abcdefgh1234"], 8)).toBeUndefined();
    expect(noteProblem("x".repeat(201), [], 8)).toMatch(/at most 200 characters/u);
    expect(noteProblem("two\nlines", [], 8)).toMatch(/one line/u);
    expect(noteProblem("key is abcdefgh1234 here", ["abcdefgh1234"], 8)).toBe(
      "a note may not hold a secret's value",
    );
    expect(noteProblem("port 3000", ["3000"], 8)).toBeUndefined();
  });
});

describe("the secrets settings", () => {
  const secretKeys = settingsKeys.filter((name) => name.startsWith("secrets."));

  it("are every one user-only (alongside history.*, agent.access, agent.http.* and updates.mode)", () => {
    const userOnlyKeys = settingsKeys.filter(
      (name) =>
        name.startsWith("secrets.") ||
        name.startsWith("history.") ||
        name === "agent.access" ||
        name.startsWith("agent.http.") ||
        name === "updates.mode",
    );
    expect(settingsKeys.filter(isUserOnly)).toEqual(userOnlyKeys);
    expect(settingsDefaults()["agent.access"]).toBe("notebook");
    expect(validateSetting("agent.access", "full", "user")).toEqual({ ok: true, value: "full" });
    expect(validateSetting("agent.access", "full", "workspace").ok).toBe(false);
    const { properties } = settingsJsonSchema();
    expect(secretKeys.map((name) => properties[name]?.scope)).toEqual(secretKeys.map(() => "user"));
    expect(properties["agent.access"]?.scope).toBe("user");
    expect(properties["ui.theme"]).not.toHaveProperty("scope");
  });

  it("refuse the workspace file in settings.set, with the way to set them", () => {
    const refused = validateSetting("secrets.showInOutputs", true, "workspace");
    expect(refused.ok).toBe(false);
    if (!refused.ok)
      expect(refused.error.data.issues[0]?.message).toMatch(
        /can be set only in the user settings.*set it with --user$/u,
      );
    expect(validateSetting("secrets.showInOutputs", true, "user")).toEqual({
      ok: true,
      value: true,
    });
  });

  it("ignore a workspace file's value with a warning, the user's applying", () => {
    const { values, warnings } = resolveSettings({
      user: { "secrets.showInOutputs": true },
      workspace: { "secrets.redactForAgents": false, "secrets.showInOutputs": false },
    });
    expect(values["secrets.showInOutputs"]).toMatchObject({
      value: true,
      source: "user",
      user: true,
      warnings: [
        expect.stringMatching(/^secrets\.showInOutputs can be set only in the user settings/u),
      ],
    });
    expect(values["secrets.redactForAgents"]).toMatchObject({ value: true, source: "default" });
    expect(values["secrets.redactForAgents"].warnings).toHaveLength(1);
    expect(warnings.map((warning) => [warning.key, warning.file])).toEqual([
      ["secrets.showInOutputs", "workspace"],
      ["secrets.redactForAgents", "workspace"],
    ]);
  });

  it("validate the public names and the extra patterns", () => {
    expect(validateSetting("secrets.publicNames", ["SITE_*"]).ok).toBe(true);
    expect(validateSetting("secrets.publicNames", ["SITE URL"]).ok).toBe(false);
    const refused = validateSetting("secrets.patterns", ["ok-\\d+", "(a+)+"]);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      const [issue] = refused.error.data.issues;
      expect(issue?.path).toEqual(["secrets.patterns", 1]);
      expect(issue?.message).toMatch(/nested quantifier/u);
    }
    expect(
      validateSetting(
        "secrets.patterns",
        Array.from({ length: 33 }, (_, at) => `p${String(at)}`),
      ).ok,
    ).toBe(false);
    expect(validateSetting("secrets.minLength", 3).ok).toBe(false);
  });
});
