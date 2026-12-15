// The named exports of CommonJS packages the lexer cannot read, found by loading them in a child Node: an IIFE's
// assignment (lodash), a function built by a call (debug), getters defined in a loop. The child cannot write or reach
// the network and sees no environment but NODE_ENV; a package that throws keeps the lexer's names; `then` never makes
// a module thenable; a package the lexer reads exports exactly its names.
import { existsSync } from "node:fs";

import { withWorkspace } from "@jsnb/test-tools/workspace";
import { describe, expect, it } from "vitest";

import { body, modulesOf } from "../../fixtures/npmSplit.js";
import { npmPage } from "../../fixtures/npmPage.js";
import { writeFiles } from "../../fixtures/packages.js";

const manifest = (name: string): string =>
  `${JSON.stringify({ name, version: "1.0.0", main: "index.js" })}\n`;

const packages = (marker: string, envFile: string): Record<string, string> => ({
  "node_modules/iife/package.json": manifest("iife"),
  "node_modules/iife/index.js": `;(function () {
  var api = { chunk: function (list) { return [list]; }, then: function () { throw new Error("called"); } };
  var freeModule = typeof module == "object" && module;
  (freeModule.exports = api)._ = api;
}.call(this));
`,
  "node_modules/made/package.json": manifest("made"),
  "node_modules/made/index.js": `function make() {
  var made = function () { return "called"; };
  made.enable = function () { return "on"; };
  return made;
}
module.exports = make();
`,
  "node_modules/getters/package.json": manifest("getters"),
  "node_modules/getters/index.js": `exports.plain = 1;
["alpha", "beta"].forEach(function (name) {
  Object.defineProperty(exports, name, { enumerable: true, get: function () { return name.toUpperCase(); } });
});
`,
  "node_modules/throws/package.json": manifest("throws"),
  "node_modules/throws/index.js": `exports.early = 1;
var own = exports;
own["late" + ""] = 2;
throw new Error("not in Node");
`,
  "node_modules/contained/package.json": manifest("contained"),
  "node_modules/contained/index.js": `var own = exports;
try { require("fs").writeFileSync(${JSON.stringify(marker)}, "written"); own["wrote" + ""] = 1; } catch (error) { own["denied_" + error.code] = 1; }
try { require("fs").readFileSync(${JSON.stringify(envFile)}, "utf8"); own["readEnv" + ""] = 1; } catch (error) { own["envReadDenied_" + error.code] = 1; }
own["env_" + Object.keys(process.env).sort().join("__")] = 1;
own["not-an-ident"] = 1;
own["0"] = 1;
own["colon:key"] = 1;
`,
  "node_modules/plain/package.json": manifest("plain"),
  "node_modules/plain/index.js": "exports.x = 1;\nexports.y = 2;\n",
});

/** The names a bundle exports, `default` and `"module.exports"` aside. */
const exportedNames = (text: string): string[] => {
  const list = /export \{ (__nimboModule as default[^}]*) \};/.exec(text)?.[1] ?? "";
  return [...list.matchAll(/ as "([^"]+)"/g)]
    .map((match) => match[1] ?? "")
    .filter((name) => name !== "module.exports");
};

describe("a CommonJS package the lexer cannot read", () => {
  it("exports the keys its module holds once loaded in a child Node, which reads but cannot write", async () => {
    await withWorkspace(async (ws) => {
      const marker = ws.path("marker.txt");
      const envFile = ws.path(".env");
      await writeFiles(ws, {
        ".env": "TOP_SECRET=super-secret-value\n",
        ...packages(marker, envFile),
      });
      const modules = await modulesOf(ws);
      const page = npmPage(modules.npm, ws.path("page"));

      const iife = await page.load("/npm/iife");
      expect((iife.chunk as (list: number[]) => unknown)([1])).toEqual([[1]]);
      expect(Object.keys(iife).sort()).toEqual([
        "_",
        "__nimboCjs",
        "chunk",
        "default",
        "module.exports",
      ]);

      const made = await page.load("/npm/made");
      expect((made.enable as () => string)()).toBe("on");
      expect((made.default as () => string)()).toBe("called");

      const getters = await page.load("/npm/getters");
      expect([getters.plain, getters.alpha, getters.beta]).toEqual([1, "ALPHA", "BETA"]);

      expect(exportedNames(body(await modules.get("throws")))).toEqual(["early"]);
      const containedNames = exportedNames(body(await modules.get("contained")));
      expect(containedNames).toContain("denied_ERR_ACCESS_DENIED");
      expect(containedNames).toContain("envReadDenied_ERR_ACCESS_DENIED");
      expect(containedNames).not.toContain("readEnv");
      expect(containedNames).not.toContain("not-an-ident");
      expect(containedNames).not.toContain("0");
      expect(containedNames).not.toContain("colon:key");
      const env = containedNames.find((name) => name.startsWith("env_")) ?? "";
      // the system may add its own (macOS: __CF_USER_TEXT_ENCODING), never the daemon's
      const passed = env.slice("env_".length).split("__");
      expect(passed).toContain("NODE_ENV");
      expect(passed.filter((name) => ["PATH", "HOME", "USER"].includes(name))).toEqual([]);
      expect(existsSync(marker)).toBe(false);
      expect(exportedNames(body(await modules.get("plain")))).toEqual(["x", "y"]);
    });
  });
});
