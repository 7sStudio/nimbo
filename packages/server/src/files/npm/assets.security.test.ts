// A package's files that are no module, through the daemon: the WASM a module loads beside itself, with the type
// streaming compilation needs and an ETag the page revalidates; the module's own URL in its bundle; a module file its
// `exports` leaves out (a worker) and a style sheet an `exports` key names. Nothing outside the package's real folder
// or hidden below it is served, whatever the encoding or the links, and a linked package serves assets only.
import { mkdir, symlink, writeFile } from "node:fs/promises";

import { startDaemon } from "../../fixtures/daemon.js";
import { withWorkspace } from "@jsnb/test-tools/workspace";
import { describe, expect, it } from "vitest";

import { within } from "../../fixtures/folders.js";
import { writeFiles } from "../../fixtures/packages.js";
import { pageCookie, rawHttp } from "../../fixtures/raw.js";

const wasm = "\0asm\u0001\0\0\0";

const wasmPackage = {
  "node_modules/wasmpkg/package.json": `${JSON.stringify({
    name: "wasmpkg",
    version: "1.0.0",
    type: "module",
    exports: { ".": "./dist/index.js", "./style.css": "./dist/style.css" },
  })}\n`,
  "node_modules/wasmpkg/dist/index.js":
    'export const wasmUrl = new URL("./x.wasm", import.meta.url).href;\nexport const label = "import.meta.url";\n',
  "node_modules/wasmpkg/dist/x.wasm": wasm,
  "node_modules/wasmpkg/dist/worker.js": "export const inWorker = true;\n",
  "node_modules/wasmpkg/dist/style.css": "body { color: red; }\n",
  "node_modules/wasmpkg/dist/notes.txt": "a note\n",
  "node_modules/wasmpkg/dist/.cache/inner.wasm": wasm,
  "libs/own/package.json": '{"name":"own","version":"1.0.0","main":"index.js"}\n',
  "libs/own/index.js": "export const own = 1;\n",
  "libs/own/icon.png": "png",
  "libs/own/notes.txt": "private\n",
};

describe("/npm/<package>/<a file that is no module>", () => {
  it("is the file as it is, beside the module that loads it by its own URL", async () => {
    await withWorkspace(async (ws) => {
      await writeFiles(ws, wasmPackage);
      const daemon = await startDaemon(ws);
      try {
        const cookie = await pageCookie(daemon.server.port, daemon.token);
        const get = (path: string, headers: Record<string, string> = {}) =>
          rawHttp(daemon.server.port, {
            path,
            headers: { cookie, "sec-fetch-site": "same-origin", ...headers },
          });
        const main = await get("/npm/wasmpkg");
        expect(main.body).toContain('new URL("/npm/wasmpkg/dist/index.js", import.meta.url)');
        expect(main.body).toContain('"import.meta.url"'); // a string that only reads like it stays

        const file = await get("/npm/wasmpkg/dist/x.wasm");
        expect([file.status, file.headers["content-type"], file.body]).toEqual([
          200,
          "application/wasm",
          wasm,
        ]);
        expect(file.headers["x-content-type-options"]).toBe("nosniff");
        expect(file.headers["cross-origin-resource-policy"]).toBe("same-origin");
        const etag = String(file.headers.etag);
        const again = await get("/npm/wasmpkg/dist/x.wasm", { "if-none-match": etag });
        expect([again.status, again.body]).toEqual([304, ""]);

        const worker = await get("/npm/wasmpkg/dist/worker.js");
        expect([worker.status, worker.headers["content-type"]]).toEqual([
          200,
          "text/javascript; charset=utf-8",
        ]);
        expect(worker.body).toContain("inWorker");
        const style = await get("/npm/wasmpkg/style.css");
        expect([style.headers["content-type"], style.body]).toEqual([
          "text/css; charset=utf-8",
          "body { color: red; }\n",
        ]);
        expect((await get("/npm/wasmpkg/dist/notes.txt")).body).toBe("a note\n");
        expect(
          (await rawHttp(daemon.server.port, { path: "/npm/wasmpkg/dist/x.wasm" })).status,
        ).toBe(401);
      } finally {
        await daemon.stop();
      }
    });
  });

  it("never leaves the package's real folder nor reads a hidden file, and a linked package serves assets only", async () => {
    await withWorkspace(async (ws) => {
      await writeFile(ws.path("secret.png"), "outside-the-workspace");
      const work = await within(ws, "work");
      await writeFiles(work, wasmPackage);
      const dist = work.path("node_modules/wasmpkg/dist");
      await symlink(ws.path("secret.png"), `${dist}/leak.png`);
      await symlink(`${dist}/.cache/inner.wasm`, `${dist}/hidden.wasm`);
      await mkdir(work.path("node_modules"), { recursive: true });
      await symlink(work.path("libs/own"), work.path("node_modules/own"));
      const daemon = await startDaemon(work);
      try {
        const get = (path: string) =>
          rawHttp(daemon.server.port, {
            path,
            headers: { authorization: `Bearer ${daemon.token}` },
          });
        for (const path of [
          "/npm/wasmpkg/dist/..%2F..%2F..%2F..%2Fsecret.png",
          "/npm/wasmpkg/dist/%2e%2e/%2e%2e/%2e%2e/%2e%2e/secret.png",
          "/npm/wasmpkg/dist/..%5C..%5C..%5C..%5Csecret.png",
          "/npm/wasmpkg/dist/leak.png",
          "/npm/wasmpkg/dist/hidden.wasm",
          "/npm/wasmpkg/dist/.cache/inner.wasm",
          "/npm/wasmpkg/dist/%2Ecache/inner.wasm",
          "/npm/own/notes.txt",
        ]) {
          const answer = await get(path);
          expect([path, answer.status, answer.body]).toEqual([path, 404, ""]);
        }
        const icon = await get("/npm/own/icon.png");
        expect([icon.status, icon.headers["content-type"], icon.body]).toEqual([
          200,
          "image/png",
          "png",
        ]);
      } finally {
        await daemon.stop();
      }
    });
  });
});
