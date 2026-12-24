// The history file: where it is, who it belongs to, what it holds and what it lets go, on real files.
import { existsSync, statSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { textHash } from "@jsnb/core";
import type { Workspace } from "@jsnb/test-tools/workspace";
import { withWorkspace } from "@jsnb/test-tools/workspace";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { openPlace } from "./place.js";
import type { Secrets } from "./secretText.js";
import { withoutSecrets, withSecrets } from "./secretText.js";
import type { HistoryCell, HistoryStore } from "./store.js";
import { createStore } from "./store.js";

const cell = (id: string, source: string, more: Partial<HistoryCell> = {}): HistoryCell => ({
  id,
  type: "server",
  source,
  title: undefined,
  manual: false,
  ...more,
});

const noSecrets = { redact: (text: string) => text, values: () => ({}) };
const user = { by: "user" } as const;

async function storeOf(
  ws: Workspace,
  root: string,
  secrets: Secrets = noSecrets,
): Promise<HistoryStore> {
  const jsnbDir = join(root, ".nimbo");
  await mkdir(jsnbDir, { recursive: true });
  return createStore(
    await openPlace(ws.path("history"), { root, jsnbDir, warn: () => undefined }),
    {
      root,
      secrets,
    },
  );
}

/** Opens the history of `root`, writes one version of `a.nimbo.ts`, closes it. */
async function seed(ws: Workspace, root: string, source = "const a = 1;"): Promise<void> {
  const store = await storeOf(ws, root);
  store.write(store.add("a.nimbo.ts"), {
    at: "2026-01-01T00:00:00.000Z",
    kind: "first",
    author: user,
    cells: [cell("c_000001", source)],
    before: null,
  });
  store.close();
}

/** The code history has for `a.nimbo.ts` of the workspace at `root`; undefined when it has none. */
async function found(ws: Workspace, root: string): Promise<string | undefined> {
  const store = await storeOf(ws, root);
  try {
    const id = store.find("a.nimbo.ts");
    const last = id === undefined ? undefined : store.latest(id);
    return last === undefined ? undefined : store.cells(last.id)[0]?.source;
  } finally {
    store.close();
  }
}

describe("where history lives", () => {
  it("is outside the workspace, readable by its owner alone", () =>
    withWorkspace(async (ws) => {
      await seed(ws, ws.path("project"));
      const [file = ""] = await readdir(ws.path("history"));
      expect(file).toMatch(/^[0-9a-f]{24}\.db$/u);
      expect(statSync(ws.path("history")).mode & 0o777).toBe(0o700);
      expect(statSync(ws.path("history", file)).mode & 0o777).toBe(0o600);
    }));

  it("finds its own again after git clean or a fresh clone at the same path", () =>
    withWorkspace(async (ws) => {
      await seed(ws, ws.path("project"));
      await rm(ws.path("project"), { recursive: true });
      expect(await found(ws, ws.path("project"))).toBe("const a = 1;");
    }));

  it("follows a folder that moved, and leaves a copy to start its own", () =>
    withWorkspace(async (ws) => {
      await seed(ws, ws.path("project"));
      await cp(ws.path("project"), ws.path("copy"), { recursive: true });
      expect(await found(ws, ws.path("copy"))).toBeUndefined();
      await rename(ws.path("project"), ws.path("moved"));
      expect(await found(ws, ws.path("moved"))).toBe("const a = 1;");
      expect(await found(ws, ws.path("project"))).toBeUndefined();
      expect(await readdir(ws.path("history"))).toHaveLength(3);
    }));

  it("never gives a folder the history another folder's name or a made-up key claims", () =>
    withWorkspace(async (ws) => {
      await seed(ws, ws.path("secret"), "const mine = 1;");
      const pointer = JSON.parse(await readFile(ws.path("secret/.nimbo/history.json"), "utf8")) as {
        file: string;
      };
      await rm(ws.path("secret"), { recursive: true });
      await mkdir(ws.path("hostile/.nimbo"), { recursive: true });
      await writeFile(
        ws.path("hostile/.nimbo/history.json"),
        JSON.stringify({ file: pointer.file, key: "0".repeat(32) }),
      );
      expect(await found(ws, ws.path("hostile"))).toBeUndefined();
      for (const file of ["../../x.db", "a.db", 5]) {
        await writeFile(ws.path("hostile/.nimbo/history.json"), JSON.stringify({ file, key: "k" }));
        expect(await found(ws, ws.path("hostile"))).toBeUndefined();
      }
      expect(await found(ws, ws.path("secret"))).toBe("const mine = 1;");
    }));

  it("sets a broken file aside and starts again", () =>
    withWorkspace(async (ws) => {
      await seed(ws, ws.path("project"));
      const [file = ""] = await readdir(ws.path("history"));
      await writeFile(
        ws.path("history", file),
        "this is no database, whatever its name says".repeat(200),
      );
      expect(await found(ws, ws.path("project"))).toBeUndefined();
      const files = await readdir(ws.path("history"));
      expect(files.filter((each) => each.includes(".broken-"))).toHaveLength(1);
      await seed(ws, ws.path("project"));
      expect(await found(ws, ws.path("project"))).toBe("const a = 1;");
    }));
});

describe("what history keeps", () => {
  const run = (
    work: (store: HistoryStore, notebook: number, ws: Workspace) => Promise<void> | void,
  ) =>
    withWorkspace(async (ws) => {
      await mkdir(ws.path("project"));
      await writeFile(ws.path("project/a.nimbo.ts"), "");
      const store = await storeOf(ws, ws.path("project"));
      try {
        await work(store, store.add("a.nimbo.ts"), ws);
      } finally {
        store.close();
      }
    });
  const at = (day: number, minute = 0): string =>
    new Date(Date.UTC(2026, 0, day, 0, minute)).toISOString();
  const lines = (count: number, tag: string): string =>
    Array.from(
      { length: count },
      (_, n) => `const v${String(n)} = "${tag}-${textHash(`${tag}${String(n)}`)}";`,
    ).join("\n");

  it("gives back any cells as they were, and says what changed", () =>
    run((store, notebook) => {
      const ids = fc.uniqueArray(
        fc.integer({ min: 0, max: 12 }).map((n) => `c_${String(n).padStart(6, "0")}`),
        { maxLength: 8 },
      );
      const cells = ids.chain((all) =>
        fc.tuple(
          ...all.map((id) =>
            fc.record({
              id: fc.constant(id),
              type: fc.constantFrom("server" as const, "client" as const, "markdown" as const),
              source: fc.string({ unit: "binary", maxLength: 40 }),
              title: fc.option(fc.string({ maxLength: 8 }), { nil: undefined }),
              manual: fc.boolean(),
            }),
          ),
        ),
      );
      let before: readonly HistoryCell[] | null = null;
      fc.assert(
        fc.property(cells, (now) => {
          const id = store.write(notebook, {
            at: at(1),
            kind: "edit",
            author: user,
            cells: now,
            before,
          });
          const back = store.cells(id);
          expect(
            back.map(({ id: cellId, type, source, title, manual, form }) => ({
              id: cellId,
              type,
              source,
              title,
              manual,
              form,
            })),
          ).toEqual(now.map((each) => ({ ...each, form: "whole" })));
          const was = new Map((before ?? []).map((each) => [each.id, each]));
          const changes = new Map(store.changes(id).map((each) => [each.cell, each.change]));
          for (const each of now) {
            const old = was.get(each.id);
            const expected =
              old === undefined
                ? "added"
                : JSON.stringify(old) === JSON.stringify(each)
                  ? undefined
                  : "edited";
            expect(changes.get(each.id)).toBe(expected);
            was.delete(each.id);
          }
          for (const id of was.keys()) expect(changes.get(id)).toBe("deleted");
          before = now;
        }),
        { numRuns: 150 },
      );
    }));

  it("writes a version again in place, and nothing of the first writing stays", () =>
    run((store, notebook) => {
      const input = { at: at(1), kind: "edit", author: user, before: null } as const;
      const big = lines(9000, "first");
      const id = store.write(notebook, { ...input, cells: [cell("c_000001", big)] });
      const size = store.size();
      expect(store.write(notebook, { ...input, cells: [cell("c_000001", "x")] }, id)).toBe(id);
      expect(store.cells(id).map((each) => each.source)).toEqual(["x"]);
      expect(store.size()).toBeLessThan(size / 2);
      expect(store.list(notebook, { limit: 10 })).toHaveLength(1);
    }));

  it("lets go of old versions but never the newest of a notebook that exists", () =>
    run((store, notebook, ws) => {
      let before: readonly HistoryCell[] | null = null;
      for (const day of [1, 2, 20]) {
        const cells = [cell("c_000001", `day ${String(day)}`)];
        store.write(notebook, { at: at(day), kind: "edit", author: user, cells, before });
        before = cells;
      }
      const gone = store.add("gone.nimbo.ts"); // no file: deleted outside nimbo
      store.write(gone, {
        at: at(2),
        kind: "first",
        author: user,
        cells: [cell("c_000009", "g")],
        before: null,
      });
      const now = new Date(Date.UTC(2026, 1, 5));
      expect(store.prune({ days: 30, bytes: 1e9 }, now)).toBe(2);
      expect(store.list(notebook, { limit: 9 }).map((each) => each.at)).toEqual([at(20)]);
      expect(store.gone()).toEqual([]);
      expect(store.prune({ days: 1, bytes: 1e9 }, now)).toBe(0);
      expect(store.latest(notebook)?.at).toBe(at(20));
      expect(existsSync(ws.path("project/a.nimbo.ts"))).toBe(true);
    }));

  it("keeps a deleted notebook for the days counted from its deletion", () =>
    run((store, notebook) => {
      store.write(notebook, {
        at: at(1),
        kind: "first",
        author: user,
        cells: [cell("c_000001", "x")],
        before: null,
      });
      store.markDeleted(notebook, at(25));
      store.prune({ days: 30, bytes: 1e9 }, new Date(Date.UTC(2026, 1, 10)));
      expect(store.gone().map((each) => each.path)).toEqual(["a.nimbo.ts"]);
      store.prune({ days: 30, bytes: 1e9 }, new Date(Date.UTC(2026, 2, 10)));
      expect(store.gone()).toEqual([]);
    }));

  it("stays under its size, the oldest versions first, and the file really shrinks", () =>
    run(async (store, notebook, ws) => {
      let before: readonly HistoryCell[] | null = null;
      for (let n = 0; n < 60; n += 1) {
        const cells = [cell("c_000001", lines(800, String(n)))];
        store.write(notebook, { at: at(1, n), kind: "edit", author: user, cells, before });
        before = cells;
      }
      const [file = ""] = (await readdir(ws.path("history"))).filter((each) =>
        each.endsWith(".db"),
      );
      const limit = 250 * 1024;
      expect(store.size()).toBeGreaterThan(2 * limit);
      store.prune({ days: 30, bytes: limit }, new Date(Date.UTC(2026, 0, 2)));
      expect(store.size()).toBeLessThanOrEqual(limit);
      expect(statSync(ws.path("history", file)).size).toBeLessThanOrEqual(limit * 1.1);
      const left = store.list(notebook, { limit: 100 });
      expect(left[0]?.at).toBe(at(1, 59));
      expect(left.length).toBeGreaterThan(3);
      expect(left.length).toBeLessThan(60);
      expect(store.cells(left.at(-1)?.id ?? 0)[0]?.source).toContain("const v0");
    }));

  it("keeps no code over a mebibyte, only that it changed", () =>
    run((store, notebook) => {
      const data = "x".repeat(1024 * 1024 + 1);
      const id = store.write(notebook, {
        at: at(1),
        kind: "first",
        author: user,
        cells: [cell("c_000001", data)],
        before: null,
      });
      expect(store.cells(id)[0]).toMatchObject({
        form: "large",
        source: "",
        stamp: textHash(data),
      });
      expect(store.size()).toBeLessThan(200_000);
    }));

  it("erases for good", () =>
    run(async (store, notebook, ws) => {
      const needle = "a-value-typed-by-mistake";
      store.write(notebook, {
        at: at(1),
        kind: "first",
        author: user,
        cells: [cell("c_000001", needle)],
        before: null,
      });
      store.erase(notebook);
      store.close();
      for (const file of await readdir(ws.path("history")))
        expect((await readFile(ws.path("history", file))).includes(needle)).toBe(false);
    }));
});

it("a secret that .env gets later leaves the versions that had it typed in, which still come back", () =>
  withWorkspace(async (ws) => {
    await mkdir(ws.path("project"));
    const token = "tok-typed-before-env";
    let env: Record<string, string> = {};
    const secrets = {
      values: () => env,
      redact: (text: string) => (env.TOKEN === undefined ? text : text.replaceAll(token, "***")),
    };
    const store = await storeOf(ws, ws.path("project"), secrets);
    const notebook = store.add("a.nimbo.ts");
    const write = (source: string, before: string | null) =>
      store.write(notebook, {
        at: "2026-01-01T00:00:00.000Z",
        kind: "edit",
        author: { by: "agent", prompt: `use ${token}` },
        cells: [cell("c_000001", source)],
        before: before === null ? null : [cell("c_000001", before)],
      });
    const sources = Array.from({ length: 7 }, (_, n) => `// ${token}\nv${String(n)}`);
    const ids = sources.map((source, n) => write(source, sources[n - 1] ?? null));
    env = { TOKEN: token };
    write(sources[2] ?? "", null); // the same code, kept without it already
    for (let from: number | null = 0; from !== null;) from = store.hideSecrets(from, 3);
    expect(ids.map((id) => store.cells(id)[0]?.source)).toEqual(sources);
    expect(store.list(notebook, { limit: 9 }).map((each) => each.author.prompt)).toEqual(
      Array.from({ length: 8 }, () => "use ***"),
    );
    store.erase(store.add("other"));
    store.close();
    for (const file of await readdir(ws.path("history")))
      expect((await readFile(ws.path("history", file))).includes(token)).toBe(false);
  }));

describe("secrets", () => {
  const values = { TOKEN: "tok-1234567890", LONGER: "tok-1234567890-more", OLD: "" };
  const secrets = {
    values: () => values,
    redact: (text: string) =>
      text
        .replaceAll(values.LONGER, "***")
        .replaceAll(values.TOKEN, "***")
        .replaceAll(/sk_live_\w+/gu, "***"),
  };

  it("are kept as the names .env gives them, and come back while it holds them", () => {
    const code = `const a = "${values.TOKEN}", b = "${values.LONGER}"; // ${values.TOKEN}`;
    const { body, masked } = withoutSecrets(code, secrets);
    expect(masked).toBe(false);
    expect(body).not.toContain("tok-");
    expect(withSecrets(body, textHash(code), values)).toEqual({ source: code, whole: true });
    const rotated = withSecrets(body, textHash(code), { ...values, TOKEN: "another-value" });
    expect(rotated).toEqual({ source: 'const a = "***", b = "***"; // ***', whole: false });
  });

  it("no name stands for are masked for good", () => {
    const code = "pay('sk_live_abc')";
    const { body, masked } = withoutSecrets(code, secrets);
    expect({ body, masked }).toEqual({ body: "pay('***')", masked: true });
    expect(withSecrets(body, textHash(code), values).whole).toBe(false);
  });

  it("never reach the file, whatever the code around them", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.string({ unit: "binary" }),
            fc.constantFrom(values.TOKEN, values.LONGER, "\u0000", "sk_live_x"),
          ),
        ),
        (parts) => {
          const code = parts.join("");
          const { body, masked } = withoutSecrets(code, secrets);
          expect(body).not.toContain(values.TOKEN);
          const back = withSecrets(body, textHash(code), values);
          if (!masked) expect(back).toEqual({ source: code, whole: true });
          expect(back.whole).toBe(!masked);
        },
      ),
      { numRuns: 500 },
    );
  });
});
