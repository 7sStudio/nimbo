// The administrator's switch, from files in a temporary folder standing for the system's place: absent, updates off,
// a mirror, a file that is not a policy, and the variable, which can turn updates off but never on again.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { policyFile, readPolicy } from "./policy.js";

async function file(text?: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "nimbo-policy-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "policy.json");
  if (text !== undefined) await writeFile(path, text);
  return path;
}

describe("the update policy", () => {
  it("lives in the system's own place on each platform", () => {
    expect(policyFile("darwin")).toBe("/Library/Application Support/nimbo/policy.json");
    expect(policyFile("linux")).toBe("/etc/nimbo/policy.json");
  });

  it("allows updates without a file, and turns them off as the file or the variable says", async () => {
    const none = await file();
    expect(readPolicy({}, none)).toEqual({ off: undefined, releases: undefined });
    expect(readPolicy({ NIMBO_UPDATES: "off" }, none).off).toEqual({ by: "NIMBO_UPDATES" });
    const off = await file('{ "updates": false }');
    expect(readPolicy({}, off).off).toEqual({ by: off });
    const on = await file('{ "updates": true, "releases": "https://mirror.example.test/nimbo" }');
    expect(readPolicy({ NIMBO_UPDATES: "off" }, on)).toEqual({
      off: { by: "NIMBO_UPDATES" },
      releases: { url: "https://mirror.example.test/nimbo", by: on },
    });
  });

  it("turns updates off when the file is not a policy", async () => {
    for (const text of ["not json", '{ "updates": "no" }', '{ "releases": "ftp://x" }']) {
      const path = await file(text);
      const off = readPolicy({}, path).off;
      expect(off?.by).toBe(path);
      expect(off?.detail).toMatch(/^it is not JSON such as/u);
    }
  });
});
