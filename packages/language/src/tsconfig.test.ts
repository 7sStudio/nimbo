// Workspace tsconfig.json support: path aliases, baseUrl, extends, compiler options,
// Nimbo virtual-file invariants, and live reload when tsconfig.json changes on disk.
import { utimes } from "node:fs/promises";

import ts from "typescript";
import { describe, expect, test } from "vitest";

import { after, client, messages, server, withProject } from "./fixtures/project.js";
import { compilerOptions } from "./host.js";

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

describe("workspace tsconfig.json", () => {
  test("@/* and @utils/* path aliases without baseUrl give zero diagnostics, hover, completions and definition", async () => {
    const files = {
      "tsconfig.json": json({
        compilerOptions: {
          paths: {
            "@/*": ["./src/*"],
            "@utils/*": ["./src/utils/*"],
          },
        },
      }),
      "src/models/user.ts": [
        "export interface User {",
        "  readonly id: number;",
        "  readonly email: string;",
        "}",
        "export function createUser(email: string): User {",
        "  return { id: 1, email };",
        "}",
        "",
      ].join("\n"),
      "src/utils/format.ts": [
        "/** Formats an email for display. */",
        "export const formatter = {",
        "  upper(value: string): string { return value.toUpperCase(); },",
        "  domain(email: string): string { return email.split('@')[1] ?? ''; },",
        "};",
        "",
      ].join("\n"),
    };
    const source = [
      'import { createUser } from "@/models/user";',
      'import { formatter } from "@utils/format";',
      'const user = createUser("ada@nimbo.dev");',
      "const label = formatter.upper(user.email);",
      "label;",
    ].join("\n");
    await withProject(
      [server("c_000001", source)],
      (p) => {
        expect(p.diagnostics("c_000001")[0]?.diagnostics).toEqual([]);
        expect(
          p.hover("c_000001", after(source, "const user = createUser", "const user = ".length))
            ?.signature,
        ).toBe("createUser(email: string): User");
        expect(p.hover("c_000001", after(source, "const user", "const ".length))?.signature).toBe(
          "const user: User",
        );
        const defs = p.definition(
          "c_000001",
          after(source, "const user = createUser", "const user = ".length),
        );
        expect(defs[0]).toMatchObject({ file: `${p.root}/src/models/user.ts` });
      },
      { files },
    );

    const userCompletion = [
      'import { createUser } from "@/models/user";',
      'const user = createUser("ada@nimbo.dev");',
      "user.",
    ].join("\n");
    const fmtCompletion = ['import { formatter } from "@utils/format";', "formatter."].join("\n");
    await withProject(
      [server("c_000001", userCompletion), server("c_000002", fmtCompletion)],
      (p) => {
        const userLabels = p
          .completions("c_000001", after(userCompletion, "user."))
          .map((e) => e.label);
        expect(userLabels).toEqual(["email", "id"]);
        const fmtLabels = p
          .completions("c_000002", after(fmtCompletion, "formatter."))
          .map((e) => e.label);
        expect(fmtLabels).toEqual(["domain", "upper"]);
      },
      { files },
    );
  });

  test("honors baseUrl for non-relative imports and paths relative to baseUrl", async () => {
    const files = {
      "tsconfig.json": json({
        compilerOptions: {
          baseUrl: "./src",
          paths: {
            "@shared/*": ["shared/*"],
          },
        },
      }),
      "src/core/math.ts": "export function triple(n: number): number { return n * 3; }\n",
      "src/shared/tags.ts": 'export const tag = { label: "alpha", weight: 10 } as const;\n',
    };
    const source = [
      'import { triple } from "core/math";',
      'import { tag } from "@shared/tags";',
      "const out = triple(tag.weight);",
      "out;",
    ].join("\n");
    await withProject(
      [server("c_000001", source)],
      (p) => {
        expect(p.diagnostics("c_000001")[0]?.diagnostics).toEqual([]);
        expect(p.hover("c_000001", after(source, "const out", "const ".length))?.signature).toBe(
          "const out: number",
        );
      },
      { files },
    );
  });

  test("resolves extends chains for paths and compiler flags", async () => {
    const files = {
      "tsconfig.base.json": json({
        compilerOptions: {
          paths: { "@/*": ["./src/*"] },
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          strictNullChecks: false,
        },
      }),
      "tsconfig.json": json({
        extends: "./tsconfig.base.json",
        compilerOptions: {
          noImplicitAny: true,
        },
      }),
      "src/greet.ts": "export function greet(name: string): string { return `hi ${name}`; }\n",
    };
    const okSource = [
      'import { greet } from "@/greet";',
      "function sealed(_target: Function) {}",
      "@sealed",
      "class Service {",
      "  label: string = null;",
      "  run(who: string) { return greet(who); }",
      "}",
      "new Service();",
    ].join("\n");
    const implicitAnySource = "function bad(x) { return x; }";
    await withProject(
      [server("c_000001", okSource), server("c_000002", implicitAnySource)],
      (p) => {
        expect(p.diagnostics("c_000001")[0]?.diagnostics).toEqual([]);
        expect(messages(p, "c_000002")).toEqual(["Parameter 'x' implicitly has an 'any' type."]);
      },
      { files },
    );
  });

  test("honors strict: false, custom typeRoots/types, and jsxImportSource", async () => {
    const files = {
      "tsconfig.json": json({
        compilerOptions: {
          strict: false,
          typeRoots: ["./custom-types"],
          types: ["custom-global"],
          jsxImportSource: "my-jsx",
        },
      }),
      "custom-types/custom-global/index.d.ts":
        "declare const CUSTOM_MAGIC: { readonly version: 7 };\n",
      "node_modules/my-jsx/jsx-runtime.d.ts": [
        "export namespace JSX {",
        "  interface IntrinsicElements { box: { size: number }; }",
        "}",
        "",
      ].join("\n"),
    };
    const serverSource = "const x: string = null;\nCUSTOM_MAGIC.version;";
    const clientSource = "const el = <box size={4} />;\nel;";
    await withProject(
      [server("c_000001", serverSource), client("c_000002", clientSource)],
      (p) => {
        expect(p.diagnostics("c_000001")[0]?.diagnostics).toEqual([]);
        expect(
          p.hover("c_000001", after(serverSource, "CUSTOM_MAGIC.version", "CUSTOM_MAGIC.".length))
            ?.signature,
        ).toBe("(property) version: 7");
        expect(p.diagnostics("c_000002")[0]?.diagnostics).toEqual([]);
      },
      { files },
    );
  });

  test("preserves Nimbo virtual-file invariants over conflicting tsconfig.json options", async () => {
    const files = {
      "tsconfig.json": json({
        compilerOptions: {
          module: "CommonJS",
          moduleResolution: "Node",
          noEmit: false,
          allowJs: false,
          jsx: "none",
          resolveJsonModule: false,
          allowImportingTsExtensions: false,
          paths: { "@/*": ["./src/*"] },
        },
      }),
      "src/data.json": json({ count: 3 }),
      "src/helper.ts": "export const value = 99;\n",
    };
    const source = [
      'import data from "@/data.json";',
      'import { value } from "@/helper.ts";',
      "const sum = data.count + value;",
      "sum;",
    ].join("\n");
    await withProject(
      [server("c_000001", source)],
      (p) => {
        const opts = compilerOptions("client", p.root, []);
        expect(opts.module).toBe(ts.ModuleKind.ESNext);
        expect(opts.moduleResolution).toBe(ts.ModuleResolutionKind.Bundler);
        expect(opts.noEmit).toBe(true);
        expect(opts.allowJs).toBe(true);
        expect(opts.jsx).toBe(ts.JsxEmit.ReactJSX);
        expect(opts.allowImportingTsExtensions).toBe(true);
        expect(opts.resolveJsonModule).toBe(true);
        expect(p.diagnostics("c_000001")[0]?.diagnostics).toEqual([]);
        expect(p.hover("c_000001", after(source, "const sum", "const ".length))?.signature).toBe(
          "const sum: number",
        );
      },
      { files },
    );
  });

  test("reloads tsconfig.json automatically when its mtime changes or on reset", async () => {
    const files = {
      "tsconfig.json": json({
        compilerOptions: {
          paths: {},
        },
      }),
      "src/utils/calc.ts": "export function answer(): number { return 42; }\n",
    };
    const source = 'import { answer } from "@/utils/calc";\nconst n = answer();\nn;';
    await withProject(
      [server("c_000001", source)],
      async (p) => {
        expect(p.diagnostics("c_000001")[0]?.diagnostics.length).toBeGreaterThan(0);

        await p.write(
          "tsconfig.json",
          json({
            compilerOptions: {
              paths: { "@/*": ["./src/*"] },
            },
          }),
        );
        const later = new Date(Date.now() + 5000);
        await utimes(`${p.root}/tsconfig.json`, later, later);

        expect(p.diagnostics("c_000001")[0]?.diagnostics).toEqual([]);
        expect(p.hover("c_000001", after(source, "const n", "const ".length))?.signature).toBe(
          "const n: number",
        );

        await p.write(
          "tsconfig.json",
          json({
            compilerOptions: {
              paths: { "@/*": ["./src/*"] },
              noImplicitAny: true,
            },
          }),
        );
        p.reset();
        p.sync([server("c_000001", "function f(a) { return a; }")]);
        expect(messages(p, "c_000001")).toEqual(["Parameter 'a' implicitly has an 'any' type."]);
      },
      { files },
    );
  });

  test("reloads when an extended base tsconfig changes on disk", async () => {
    const files = {
      "tsconfig.base.json": json({
        compilerOptions: {
          paths: {},
        },
      }),
      "tsconfig.json": json({
        extends: "./tsconfig.base.json",
      }),
      "src/mod.ts": "export const ready = true;\n",
    };
    const source = 'import { ready } from "@/mod";\nready;';
    await withProject(
      [server("c_000001", source)],
      async (p) => {
        expect(p.diagnostics("c_000001")[0]?.diagnostics.length).toBeGreaterThan(0);
        await p.write(
          "tsconfig.base.json",
          json({
            compilerOptions: {
              paths: { "@/*": ["./src/*"] },
            },
          }),
        );
        const later = new Date(Date.now() + 5000);
        await utimes(`${p.root}/tsconfig.base.json`, later, later);

        expect(p.diagnostics("c_000001")[0]?.diagnostics).toEqual([]);
        expect(p.hover("c_000001", after(source, "ready;", 1))?.signature).toBe(
          "const ready: true",
        );
      },
      { files },
    );
  });
});
