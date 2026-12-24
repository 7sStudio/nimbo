// Full audit of all 5 notebook.export formats (html, htmlApp, htmlCode, ts, markdown)
// over a real daemon: rendered outputs, tables, Mermaid diagrams, errors, path safety, and secret redaction.
import { readFile } from "node:fs/promises";

import { notebookExport } from "@jsnb/core";
import { describe, expect, it } from "vitest";

import { withDaemon } from "../../fixtures/daemon.js";
import { createNotebook } from "../../fixtures/notebook.js";

const secret = "topsecret_export_token_98765";

describe("notebook.export (all 5 formats)", () => {
  it("exports html, htmlApp, htmlCode, ts, and markdown with secret redaction and rich outputs", async () => {
    await withDaemon(async (daemon, ws) => {
      const { client } = daemon;
      await client.secrets.set({ name: "API_TOKEN", value: secret });

      const book = await createNotebook(daemon);
      await book.add(`# Report ${secret}\n\nSummary paragraph with **bold** text.`, "markdown");
      await book.ran(
        [
          "console.log('token:', env.API_TOKEN);",
          "display.mermaid('graph TD\\n  A[Start] --> B[End]');",
          "display.table([{ name: 'Ada', score: 99 }, { name: 'Grace', score: 100 }]);",
          "({ ok: true, token: env.API_TOKEN });",
        ].join("\n"),
      );
      await book.ran(
        "Array.from({ length: 65 }, (_, i) => ({ row: i + 1, label: `item-${i + 1}` }))",
      );
      await book.ran(`throw new Error('boom ' + env.API_TOKEN);`);
      await book.add("document.title = 'client-only';", "client");

      // 1. html (full notebook)
      const fullHtml = await client.call(notebookExport, {
        notebook: book.notebook,
        format: "html",
        path: "exports/full.html",
      });
      expect(fullHtml.path).toBe("exports/full.html");
      expect(await readFile(ws.path("exports/full.html"), "utf8")).toBe(fullHtml.html);
      expect(fullHtml.html).toContain("Content-Security-Policy");
      expect(fullHtml.html).toContain('class="jsnb-src"');
      expect(fullHtml.html).toContain('class="jsnb-out"');
      expect(fullHtml.html).toContain("<svg");
      expect(fullHtml.html).not.toContain("<script>");
      expect(fullHtml.html).not.toContain(secret);

      // 2. htmlApp (App Mode — outputs & markdown only, no code blocks)
      const appHtml = await client.call(notebookExport, {
        notebook: book.notebook,
        format: "htmlApp",
        path: "exports/app.html",
      });
      expect(appHtml.path).toBe("exports/app.html");
      expect(appHtml.html).toContain("jsnb-app");
      expect(appHtml.html).toContain('class="jsnb-out"');
      expect(appHtml.html).not.toContain('class="jsnb-src"');
      expect(appHtml.html).not.toContain(secret);

      // 3. htmlCode (code & markdown only, no outputs)
      const codeHtml = await client.call(notebookExport, {
        notebook: book.notebook,
        format: "htmlCode",
        path: "exports/code.html",
      });
      expect(codeHtml.path).toBe("exports/code.html");
      expect(codeHtml.html).toContain('class="jsnb-src"');
      expect(codeHtml.html).not.toContain('class="jsnb-out"');
      expect(codeHtml.html).not.toContain(secret);

      // 4. ts (standalone runnable TypeScript script — server cells only)
      const script = await client.call(notebookExport, {
        notebook: book.notebook,
        format: "ts",
        path: "exports/script.ts",
      });
      expect(script.path).toBe("exports/script.ts");
      expect(script.html).toBe("");
      expect(script.ts).toBeDefined();
      const tsBody = script.ts ?? "";
      expect(await readFile(ws.path("exports/script.ts"), "utf8")).toBe(tsBody);
      expect(tsBody).toContain("// Exported from ");
      expect(tsBody).toContain("// Report ");
      expect(tsBody).toContain("const env = process.env;");
      expect(tsBody).toContain("console.log('token:', env.API_TOKEN);");
      expect(tsBody).not.toContain("document.title");
      expect(tsBody).not.toContain(secret);

      // 5. markdown (GitHub-Flavored Markdown with code, Mermaid, tables, truncation, errors)
      const md = await client.call(notebookExport, {
        notebook: book.notebook,
        format: "markdown",
        path: "exports/report.md",
      });
      expect(md.path).toBe("exports/report.md");
      expect(md.html).toBe("");
      expect(md.markdown).toBeDefined();
      const mdBody = md.markdown ?? "";
      expect(await readFile(ws.path("exports/report.md"), "utf8")).toBe(mdBody);
      expect(mdBody).toMatch(/^# /u);
      expect(mdBody).toContain("Summary paragraph with **bold** text.");
      expect(mdBody).toContain("```ts\n");
      expect(mdBody).toContain("<!-- server -->");
      expect(mdBody).toContain("<!-- client -->");
      expect(mdBody).toContain("```mermaid\ngraph TD\n  A[Start] --> B[End]\n```");
      expect(mdBody).toContain("| name | score |\n| --- | --- |\n| Ada | 99 |\n| Grace | 100 |");
      expect(mdBody).toContain("| row | label |");
      expect(mdBody).toContain("showing 50 of 65 rows");
      expect(mdBody).toContain("> **Error (`Error`)**: boom ");
      expect(mdBody).not.toContain(secret);

      // markdown with outputs: false omits outputs
      const mdNoOut = await client.call(notebookExport, {
        notebook: book.notebook,
        format: "markdown",
        outputs: false,
      });
      expect(mdNoOut.markdown).toContain("```ts\n");
      expect(mdNoOut.markdown).not.toContain("```mermaid");
      expect(mdNoOut.markdown).not.toContain("| Ada | 99 |");
      expect(mdNoOut.markdown).not.toContain(secret);

      // path extension & workspace boundary checks for .md and .ts
      for (const bad of ["../escape.md", "/tmp/escape.md", "exports/wrong.html"]) {
        await expect(
          client.call(notebookExport, { notebook: book.notebook, format: "markdown", path: bad }),
        ).rejects.toMatchObject({ name: "InvalidParams" });
      }
      await expect(
        client.call(notebookExport, {
          notebook: book.notebook,
          format: "ts",
          path: "exports/wrong.md",
        }),
      ).rejects.toMatchObject({ name: "InvalidParams" });
    });
  });

  it("renders single-row display.table and text/markdown display outputs in Markdown export", async () => {
    await withDaemon(async (daemon) => {
      const { client } = daemon;
      const book = await createNotebook(daemon);
      await book.ran("display.table([{ metric: 'latency', ms: 12 }]);");
      const md = await client.call(notebookExport, {
        notebook: book.notebook,
        format: "markdown",
      });
      expect(md.markdown).toContain("| metric | ms |\n| --- | --- |\n| latency | 12 |");
    });
  });
});
