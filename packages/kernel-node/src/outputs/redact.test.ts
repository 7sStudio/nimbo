// Tests the redactor: secrets of 8+ characters, longest first, escaped forms, token prefixes.
import { inspect } from "node:util";

import { describe, expect, it } from "vitest";

import { createRedactor, minSecretLength } from "./redact.js";

/** A Stripe-like token built at run time, so no key-shaped literal sits in the repository. */
const token = (prefix: string): string => prefix + "Ab1".repeat(8);

describe("createRedactor secrets", () => {
  it("masks every secret of at least 8 characters and ignores shorter values", () => {
    const redact = createRedactor(["hunter22secret", "3000", "debug"]);
    expect(minSecretLength).toBe(8);
    expect(redact("pass=hunter22secret port=3000 level=debug")).toBe(
      "pass=*** port=3000 level=debug",
    );
  });

  it("masks the longest secret first when one contains another", () => {
    const redact = createRedactor(["abcdefgh", "abcdefghijkl"]);
    expect(redact("[abcdefghijkl] [abcdefgh]")).toBe("[***] [***]");
  });

  it("masks a secret as JSON and util.inspect escape it", () => {
    const secret = 'pa"ss\\wo\nrd';
    const redact = createRedactor([secret]);
    expect(redact(JSON.stringify({ secret }))).toBe('{"secret":"***"}');
    expect(redact(inspect({ secret }))).toBe("{ secret: '***' }");
  });

  it("leaves text without a secret unchanged", () => {
    expect(createRedactor([])("nothing to hide, sk-like but not a token")).toBe(
      "nothing to hide, sk-like but not a token",
    );
  });
});

describe("createRedactor tokens", () => {
  it("masks the sk_live_, sk_test_, rk_ and whsec_ prefixes with the rest of the token", () => {
    const redact = createRedactor([]);
    const text = ["sk_live_", "sk_test_", "rk_live_", "whsec_"].map(token).join(" ");
    expect(redact(text)).toBe("*** *** *** ***");
    expect(redact("network_id=work_item")).toBe("network_id=work_item");
  });

  it("masks a secret that starts like a token whole, not just its token part", () => {
    const secret = `${token("rk_")}-tail`;
    expect(createRedactor([secret])(`key=${secret};`)).toBe("key=***;");
  });

  it("repeats until nothing matches, so masks joined together never rebuild a secret", () => {
    const redact = createRedactor(["********"]);
    expect(redact("*".repeat(15))).not.toContain("********");
  });
});

describe("createRedactor under the secrets settings", () => {
  it("masks only the always strings while secrets are shown", () => {
    const redact = createRedactor(["hunter22secret"], { always: ["tok"], reveal: true });
    expect(redact(`hunter22secret tok ${token("sk_test_")}`)).toBe(
      `hunter22secret *** ${token("sk_test_")}`,
    );
  });

  it("follows the minimum length, the key prefixes and the extra patterns", () => {
    const redact = createRedactor(["pass12"], {
      minLength: 4,
      matchKeyPrefixes: false,
      patterns: [String.raw`order-\d+`, "a*"],
    });
    expect(redact(`pass12 ${token("sk_test_")} order-42 aaa`)).toBe(
      `*** ${token("sk_test_")} *** aaa`,
    );
  });

  it("says where a cut keeps clear of a secret, shown or masked", () => {
    for (const reveal of [true, false]) {
      const { safeEnd } = createRedactor(["hunter22secret"], { reveal });
      const text = "ab hunter22secret cd";
      expect(safeEnd(text, 8)).toBe(3);
      expect(safeEnd(text, 3)).toBe(3);
      expect(safeEnd(text, 18)).toBe(18);
      expect(safeEnd(text, 40)).toBe(40);
    }
    const nested = createRedactor(["0123456789"], { patterns: ["56789xy"] });
    expect(nested.safeEnd("0123456789xyz", 11)).toBe(0);
    expect(createRedactor([]).safeEnd("plain", 2)).toBe(2);
  });

  it("masks the start of a secret util.inspect cut a string at, and nothing shorter", () => {
    const { inspected } = createRedactor(["hunter22secret"]);
    const cut = (visible: string) => `{ a: '${visible}'... 40 more characters }`;
    expect(inspected(cut("xxhunt"))).toBe(cut("xx***"));
    expect(inspected(cut("xxhun"))).toBe(cut("xxhun"));
    expect(inspected(`'xx'`)).toBe(`'xx'`);
    expect(createRedactor([]).inspected(cut("xxhunt"))).toBe(cut("xxhunt"));

    // Even with zero .env literals, partial key prefixes and AWS keys before an inspect cut are masked.
    expect(createRedactor([]).inspected(cut("key=sk_live"))).toBe(cut("key=***"));
    expect(createRedactor([]).inspected(cut("key=AKIAIOSFOD"))).toBe(cut("key=***"));

    // With reveal: true, only `always` partials are masked, never .env secrets or key prefixes.
    const revealed = createRedactor(["hunter22secret"], { always: ["tok12345"], reveal: true });
    expect(revealed.inspected(cut("xxhunt"))).toBe(cut("xxhunt"));
    expect(revealed.inspected(cut("key=AKIAIOSFOD"))).toBe(cut("key=AKIAIOSFOD"));
    expect(revealed.inspected(cut("xxtok12"))).toBe(cut("xx***"));
  });

  it("holds back partial AWS IAM keys (4..19 chars) and custom patterns in streamCut", () => {
    const awsKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const redact = createRedactor([]);
    for (let split = 1; split < awsKey.length; split += 1) {
      const chunk = `key=${awsKey.slice(0, split)}`;
      expect(redact.streamCut(chunk)).toBe(4);
    }
    expect(redact.streamCut("key=AKIA_not_a_key")).toBe("key=AKIA_not_a_key".length);

    const custom = createRedactor([], { patterns: [String.raw`order-\d{6}`] });
    expect(custom.streamCut("ok\norder-123")).toBe(3);
    expect(custom.streamCut("order-123")).toBe(0);
    expect(custom.streamCut("line1\n")).toBe(6);

    // Even with reveal: true, streamCut holds back split secrets/prefixes/patterns so daemon redaction for agents/exports sees whole tokens.
    const revealed = createRedactor(["hidden-secret-99"], {
      shown: ["shown-secret-77"],
      reveal: true,
    });
    expect(revealed.streamCut(`key=${awsKey.slice(0, 10)}`)).toBe(4);
    expect(revealed.streamCut("key=shown-secr")).toBe(4);
    expect(revealed.streamCut("key=hidden-sec")).toBe(4);

    const revealedCustom = createRedactor([], {
      patterns: [String.raw`order-\d{6}`],
      reveal: true,
    });
    expect(revealedCustom.streamCut("ok\norder-123")).toBe(3);
  });
});

describe("createRedactor with shown secrets", () => {
  it("leaves a shown secret as it is, in its escaped forms too, and masks the others and the token", () => {
    const shown = 'debug"token-1234';
    const redact = createRedactor(["hidden-secret-99"], { shown: [shown], always: ["tok-123456"] });
    expect(redact(`${shown} hidden-secret-99 tok-123456`)).toBe(`${shown} *** ***`);
    expect(redact(JSON.stringify({ shown }))).toBe(JSON.stringify({ shown }));
    expect(redact(inspect({ shown }))).toBe(inspect({ shown }));
  });

  it("keeps a shown secret that looks like a token, while masking real tokens and patterns around it", () => {
    const shown = token("sk_test_");
    const redact = createRedactor([], { shown: [shown], patterns: [String.raw`order-\d+`] });
    expect(redact(`${shown} ${token("rk_")} order-42`)).toBe(`${shown} *** ***`);
  });

  it("masks another secret inside a shown one, and one crossing a shown one", () => {
    const redact = createRedactor(["pass-word-99", "123456789"], {
      shown: ["postgres://u:pass-word-99@db", "zzzz-12345"],
    });
    expect(redact("postgres://u:pass-word-99@db")).toBe("postgres://u:***@db");
    expect(redact("zzzz-123456789")).toBe("zzzz-***");
  });

  it("masks a value another name holds too, and shows nothing while every secret is masked", () => {
    expect(createRedactor(["same-value-12"], { shown: ["same-value-12"] })("same-value-12")).toBe(
      "***",
    );
    expect(createRedactor([], { shown: ["short"] })("short")).toBe("short");
  });

  it("keeps every cut clear of a shown secret as of a masked one", () => {
    const redact = createRedactor(["hidden-secret-99"], { shown: ["shown-secret-77"] });
    expect(redact.safeEnd("ab shown-secret-77", 8)).toBe(3);
  });
});
