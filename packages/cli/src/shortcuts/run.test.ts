// Unit tests for `nimbo run --param`: type coercion, repeatable flag parsing, invalid syntax rejection, and help.
import { describe, expect, it } from "vitest";

import { InvalidArguments } from "../errors/cli.js";
import { exitCodes } from "../errors/exit.js";
import { testIo } from "../fixtures/io.js";
import { coerceParamValue, parseParams, runShortcut } from "./run.js";

describe("coerceParamValue", () => {
  it("coerces booleans and finite numeric literals while keeping strings and quoted values as strings", () => {
    expect(coerceParamValue("EU")).toBe("EU");
    expect(coerceParamValue("true")).toBe(true);
    expect(coerceParamValue("false")).toBe(false);
    expect(coerceParamValue("0")).toBe(0);
    expect(coerceParamValue("5")).toBe(5);
    expect(coerceParamValue("-12.5")).toBe(-12.5);
    expect(coerceParamValue("1e4")).toBe(10_000);
    expect(coerceParamValue('"42"')).toBe("42");
    expect(coerceParamValue("'true'")).toBe("true");
    expect(coerceParamValue("02134")).toBe("02134");
    expect(coerceParamValue("NaN")).toBe("NaN");
    expect(coerceParamValue("Infinity")).toBe("Infinity");
    expect(coerceParamValue("")).toBe("");
  });
});

describe("parseParams", () => {
  it("parses repeatable key=value entries and preserves '=' inside values", () => {
    expect(parseParams(["region=EU", "limit=5", "dryRun=true", "query=a=b=c"])).toEqual({
      region: "EU",
      limit: 5,
      dryRun: true,
      query: "a=b=c",
    });
  });

  it("lets later entries override earlier ones for the same key", () => {
    expect(parseParams(["region=EU", "region=US"])).toEqual({ region: "US" });
  });

  it("rejects entries without '=' or with an empty key", () => {
    expect(() => parseParams(["missingEquals"])).toThrow(InvalidArguments);
    expect(() => parseParams(["=value"])).toThrow(InvalidArguments);
    expect(() => parseParams(["   =value"])).toThrow(InvalidArguments);
  });
});

describe("runShortcut", () => {
  it("prints help documenting --param / -p", async () => {
    const io = testIo({ cwd: "/" });
    const code = await runShortcut.run(["--help"], io);
    expect(code).toBe(exitCodes.ok);
    expect(io.out()).toContain("--param");
    expect(io.out()).toContain("-p");
  });

  it("rejects malformed --param before contacting any daemon", async () => {
    const io = testIo({ cwd: "/" });
    await expect(runShortcut.run(["--all", "--param", "nope"], io)).rejects.toThrow(
      InvalidArguments,
    );
  });
});
