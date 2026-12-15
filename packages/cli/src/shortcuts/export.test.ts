// `nimbo export`: format resolution (--format, --markdown, --ts, .md/.ts extension auto-detection) and CLI help.
import { describe, expect, it } from "vitest";

import { InvalidArguments } from "../errors/cli.js";
import { exitCodes } from "../errors/exit.js";
import { testIo } from "../fixtures/io.js";
import { exportShortcut, parseExportFormat } from "./export.js";

describe("parseExportFormat", () => {
  it("auto-detects .md and .ts file extensions and defaults to html", () => {
    expect(parseExportFormat(undefined, {}, "report.md")).toBe("markdown");
    expect(parseExportFormat(undefined, {}, "docs/README.MD")).toBe("markdown");
    expect(parseExportFormat(undefined, {}, "script.ts")).toBe("ts");
    expect(parseExportFormat(undefined, {}, "report.html")).toBe("html");
    expect(parseExportFormat(undefined, {}, undefined)).toBe("html");
  });

  it("accepts --format values including markdown, md, htmlApp, htmlCode, ts, html", () => {
    expect(parseExportFormat("markdown", {}, undefined)).toBe("markdown");
    expect(parseExportFormat("md", {}, undefined)).toBe("markdown");
    expect(parseExportFormat("htmlApp", {}, undefined)).toBe("htmlApp");
    expect(parseExportFormat("htmlCode", {}, undefined)).toBe("htmlCode");
    expect(parseExportFormat("ts", {}, undefined)).toBe("ts");
    expect(parseExportFormat("html", {}, "report.md")).toBe("html");
  });

  it("honors boolean format flags over extension auto-detection", () => {
    expect(parseExportFormat(undefined, { markdown: true }, "out.txt")).toBe("markdown");
    expect(parseExportFormat(undefined, { ts: true }, "out.txt")).toBe("ts");
    expect(parseExportFormat(undefined, { html: true }, "report.md")).toBe("html");
  });

  it("rejects unknown --format values with InvalidArguments", () => {
    expect(() => parseExportFormat("pdf", {}, undefined)).toThrow(InvalidArguments);
  });

  it("rejects conflicting format flags with InvalidArguments", () => {
    expect(() => parseExportFormat(undefined, { markdown: true, ts: true }, undefined)).toThrow(
      InvalidArguments,
    );
    expect(() => parseExportFormat("ts", { markdown: true }, undefined)).toThrow(InvalidArguments);
    expect(() => parseExportFormat(undefined, { html: true, ts: true }, undefined)).toThrow(
      InvalidArguments,
    );
  });
});

describe("exportShortcut", () => {
  it("prints help mentioning --format and .md support", async () => {
    const io = testIo({ cwd: "/" });
    const code = await exportShortcut.run(["--help"], io);
    expect(code).toBe(exitCodes.ok);
    expect(io.out()).toContain("--format");
    expect(io.out()).toContain("report.md");
  });

  it("rejects an invalid --format argument at runtime", async () => {
    const io = testIo({ cwd: "/" });
    await expect(exportShortcut.run(["--format", "docx"], io)).rejects.toThrow(InvalidArguments);
  });

  it("rejects conflicting --app / --no-outputs / --ts / --markdown combinations", async () => {
    const io = testIo({ cwd: "/" });
    await expect(exportShortcut.run(["--app", "--no-outputs"], io)).rejects.toThrow(
      InvalidArguments,
    );
    await expect(exportShortcut.run(["--app", "--ts"], io)).rejects.toThrow(InvalidArguments);
    await expect(exportShortcut.run(["--markdown", "--ts"], io)).rejects.toThrow(InvalidArguments);
    await expect(exportShortcut.run(["--format", "htmlApp", "--no-outputs"], io)).rejects.toThrow(
      InvalidArguments,
    );
  });
});
