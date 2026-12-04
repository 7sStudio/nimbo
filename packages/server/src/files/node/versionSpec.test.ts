// .nvmrc read as nvm reads it, and the installed Node that best matches it: a full or partial version, lts/*, an LTS
// line by name, node; a version that is not installed matches nothing.
import { describe, expect, it } from "vitest";

import { bestMatch, ltsLines, parseSpec, parseVersion, specText } from "./versionSpec.js";

const installed = ["20.18.1", "22.3.0", "22.12.0", "24.1.0", "26.7.0", "27.2.0"].flatMap(
  (text) => parseVersion(text) ?? [],
);

const match = (text: string, lines = ltsLines()) => {
  const spec = parseSpec(text);
  return spec === undefined ? "unreadable" : (bestMatch(spec, installed, lines)?.text ?? null);
};

describe("specText", () => {
  it("is the first line that is neither blank nor a comment", () => {
    expect(specText("v22.3.0\n")).toBe("v22.3.0");
    expect(specText("\n# the project's Node\n\n  22  # LTS\n26\n")).toBe("22");
    expect(specText("\r\nlts/jod\r\n")).toBe("lts/jod");
    expect(specText("# only a comment\n\n")).toBeUndefined();
    expect(specText("")).toBeUndefined();
  });
});

describe("parseSpec", () => {
  it("reads nvm's forms and nothing else", () => {
    expect(parseSpec("v22.3.0")).toEqual({ kind: "version", parts: [22, 3, 0] });
    expect(parseSpec("22.3")).toEqual({ kind: "version", parts: [22, 3] });
    expect(parseSpec("22")).toEqual({ kind: "version", parts: [22] });
    expect(parseSpec("lts/*")).toEqual({ kind: "lts", name: "*" });
    expect(parseSpec("LTS/Jod")).toEqual({ kind: "lts", name: "jod" });
    expect(parseSpec("node")).toEqual({ kind: "latest" });
    expect(parseSpec("stable")).toEqual({ kind: "latest" });
    for (const unread of ["system", "iojs", ">=22", "22.x", "lts/-1", "$(id)", "v22.3.0.1"])
      expect(parseSpec(unread)).toBeUndefined();
  });
});

describe("bestMatch", () => {
  it("takes the newest installed version a full or partial version names", () => {
    expect(match("22")).toBe("22.12.0");
    expect(match("v22.3")).toBe("22.3.0");
    expect(match("22.3.0")).toBe("22.3.0");
    expect(match("node")).toBe("27.2.0");
  });

  it("matches nothing for a version that is not installed", () => {
    expect(match("23")).toBeNull();
    expect(match("22.4.0")).toBeNull();
    expect(match("lts/argon")).toBeNull();
    expect(match("lts/unknownline")).toBeNull();
  });

  it("reads lts/<name> by the names of Node's lines, and those nvm or the index added", () => {
    expect(match("lts/jod")).toBe("22.12.0");
    expect(match("lts/iron")).toBe("20.18.1");
    expect(match("lts/lithium")).toBe("26.7.0");
    expect(match("lts/nextline")).toBeNull();
    expect(match("lts/nextline", ltsLines(new Map([[27, "nextline"]])))).toBe("27.2.0");
  });

  it("reads lts/* as the newest line known to be LTS, else the newest even major", () => {
    expect(match("lts/*")).toBe("26.7.0");
    expect(match("lts/*", ltsLines(new Map([[27, "nextline"]])))).toBe("27.2.0");
    const unknownLines = ["28.1.0", "29.0.0"].flatMap((text) => parseVersion(text) ?? []);
    expect(bestMatch({ kind: "lts", name: "*" }, unknownLines)?.text).toBe("28.1.0");
    expect(bestMatch({ kind: "latest" }, unknownLines.slice(0, 0))).toBeUndefined();
  });
});
