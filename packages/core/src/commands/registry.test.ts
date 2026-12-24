// Tests the registry: every command present, names, uniqueness, tags and defaults.
import { describe, expect, it } from "vitest";

import { cellRun } from "./cell.js";
import { commandNamePattern, descriptionParts } from "./define.js";
import { expected } from "./fixtures/expected.js";
import registryGolden from "./fixtures/registry.json" with { type: "json" };
import { registryJsonSchema } from "./jsonSchema.js";
import { notebookGet, notebookRun } from "./notebook.js";
import {
  commandByName,
  commandNames,
  commands,
  coreToolCommands,
  publicCommands,
} from "./registry.js";

const tagged = (tag: "mutating" | "destructive" | "internal" | "streaming" | "idempotent") =>
  commands.filter((c) => c.tags[tag]).map((c) => c.name);

describe("commands", () => {
  it("has every command in registry order", () => {
    expect(commandNames).toEqual(expected);
    expect(new Set(commandNames).size).toBe(expected.length);
  });

  it("gives every descriptor a name, a description, schemas and tags", () => {
    for (const command of commands) {
      expect(command.name).toMatch(commandNamePattern);
      expect(command.description.length).toBeGreaterThan(10);
      expect(Object.keys(command.input.shape)).toBeDefined();
      expect(Object.keys(command.output.shape)).toBeDefined();
      expect(Object.keys(command.tags).sort()).toEqual([
        "destructive",
        "idempotent",
        "internal",
        "mutating",
        "streaming",
      ]);
    }
  });

  // The first sentence is the row of `nimbo <area> --help` and what an agent scans in its tool list.
  it("opens every description with one short plain sentence", () => {
    const registryName = /\b[a-z]+\.[a-zA-Z]+/u;
    const errorName = /\b[A-Z][a-z]+(?:[A-Z][a-z]+)+\b|\b[A-Z]+_[A-Z_]+\b/u;
    for (const command of commands) {
      const { first } = descriptionParts(command.description);
      expect(first.length, command.name).toBeLessThanOrEqual(80);
      expect(first, command.name).not.toMatch(registryName);
      expect(first, command.name).not.toMatch(errorName);
    }
  });

  it("splits a description after its first sentence, never inside a name", () => {
    expect(descriptionParts("Run one cell. With wait, it returns.")).toEqual({
      first: "Run one cell.",
      rest: "With wait, it returns.",
    });
    expect(descriptionParts("Read cell.update's base. Then more.").first).toBe(
      "Read cell.update's base.",
    );
    expect(descriptionParts("One sentence only.")).toEqual({
      first: "One sentence only.",
      rest: "",
    });
  });
});

// the tags
it("the tags mark the mutating commands", () => {
  const base = [
    "workspace.uploadFile",
    "notebook.create",
    "notebook.open",
    "notebook.save",
    "notebook.reload",
    "notebook.rename",
    "notebook.run",
    "notebook.clearOutputs",
  ];
  const reviews = ["cell.revert", "cell.reviewChange", "cell.markReviewed"];
  const cells = [
    "cell.add",
    "cell.update",
    "cell.patch",
    ...reviews,
    "cell.move",
    "cell.run",
    "cell.format",
    "kernel.interrupt",
  ];
  const packages = ["packages.add", "packages.remove", "packages.cancel"];
  const rest = [
    ...[
      ...packages,
      ...["secrets.set", "secrets.flag", "secrets.accept", "secrets.remove"],
      "settings.set",
      "settings.writeFile",
    ],
    ...["keybindings.set", "keybindings.reset", "keybindings.writeFile"],
    "examples.copy",
    "cache.clear",
    "history.restore",
    "history.restoreNotebook",
    "language.rename",
    "agent.prompt",
    "agent.cancel",
    "agent.reset",
    "agent.revertTurn",
    "agent.acceptTurn",
    "agent.installMcp",
  ];
  expect(tagged("mutating")).toEqual([...base, ...cells, ...rest]);
});

it("the tags mark destructive, internal, streaming and idempotent commands", () => {
  const workspace = ["workspace.stop", "workspace.open"];
  const destructive = [...workspace, "notebook.close", "notebook.delete", "cell.delete"];
  const restarts = ["kernel.restart", "realm.restart"];
  expect(tagged("destructive")).toEqual([
    ...destructive,
    ...restarts,
    "secrets.remove",
    "history.clear",
    "history.forgetNotebook",
  ]);
  const internal = [
    "workspace.uploadFile",
    "realm.attach",
    "realm.detach",
    "realm.report",
    "events.subscribe",
  ];
  expect(tagged("internal")).toEqual([
    ...internal,
    "settings.file",
    "settings.writeFile",
    "keybindings.rules",
    "keybindings.file",
    "keybindings.writeFile",
    "history.clear",
    "history.forgetNotebook",
    "language.lsp",
    "agent.providers",
    "agent.models",
    "agent.state",
    "agent.prompt",
    "agent.cancel",
    "agent.reset",
    "agent.revertTurn",
    "agent.acceptTurn",
    "agent.installMcp",
    "bridge.call",
  ]);
  expect(tagged("streaming")).toEqual(["packages.add", "packages.remove", "events.subscribe"]);
  const reviews = ["cell.revert", "cell.markReviewed"];
  expect(tagged("idempotent")).toEqual([
    "notebook.open",
    "notebook.clearOutputs",
    "cell.update",
    ...reviews,
    "cell.move",
    "cell.format",
    "secrets.flag",
    "secrets.accept",
    "keybindings.set",
    "keybindings.reset",
    "cache.clear",
    "history.restore",
    "agent.reset",
  ]);
});

describe("commandByName and publicCommands", () => {
  it("find a command and leave the internal ones out", () => {
    expect(commandByName("cell.run")).toBe(cellRun);
    expect(commandByName("cell.fly")).toBeUndefined();
    expect(publicCommands().map((c) => c.name)).toEqual(
      expected.filter((n) => !tagged("internal").includes(n)),
    );
  });

  it("keeps coreToolCommands as a valid subset of public commands", () => {
    const publicNames = new Set(publicCommands().map((c) => c.name));
    expect(coreToolCommands.size).toBe(32);
    for (const name of coreToolCommands) {
      expect(publicNames.has(name), name).toBe(true);
    }
    expect(coreToolCommands.has("cell.patch")).toBe(true);
    expect(coreToolCommands.has("notebook.search")).toBe(true);
    expect(coreToolCommands.has("kernel.scope")).toBe(true);
  });
});

describe("the defaults", () => {
  it("apply when a key is omitted", () => {
    expect(cellRun.input.parse({ notebook: "demo.jsnb", cell: "c_a1b2c3" })).toEqual({
      notebook: "demo.jsnb",
      cell: "c_a1b2c3",
      wait: true,
      timeoutMs: 30_000,
      waitAutoRun: true,
    });
    expect(notebookRun.input.parse({ notebook: "d", select: "all" })).toMatchObject({
      wait: true,
      timeoutMs: 30_000,
      stopOnError: true,
    });
    const add = commandByName("cell.add")?.input.parse({ notebook: "d", type: "server" });
    expect(add).toEqual({ notebook: "d", type: "server", source: "", run: false });
    const value = commandByName("cell.outputValue")?.input.parse({
      notebook: "d",
      cell: "c_a1b2c3",
      index: 0,
    });
    expect(value).toMatchObject({ path: "$", offset: 0, limit: 2000 });
    expect(
      commandByName("settings.set")?.input.parse({ key: "ui.theme", value: "dark" }),
    ).toMatchObject({ scope: "workspace" });
    expect(commandByName("kernel.restart")?.input.parse({ notebook: "d" })).toEqual({
      notebook: "d",
      all: false,
    });
    expect(commandByName("notebook.save")?.input.parse({ notebook: "d" })).toEqual({
      notebook: "d",
      force: false,
    });
    expect(
      commandByName("cell.patch")?.input.parse({
        notebook: "d",
        cell: "c_a1b2c3",
        edits: [{ oldText: "a", newText: "b" }],
      }),
    ).toEqual({
      notebook: "d",
      cell: "c_a1b2c3",
      edits: [{ oldText: "a", newText: "b", replaceAll: false }],
    });
    expect(commandByName("notebook.search")?.input.parse({ notebook: "d", query: "foo" })).toEqual({
      notebook: "d",
      query: "foo",
      regex: false,
      caseSensitive: false,
      maxMatches: 50,
    });
  });
});

describe("the input schemas", () => {
  it("reject what the API rejects", () => {
    expect(
      commandByName("cell.update")?.input.safeParse({
        notebook: "d",
        cell: "c_a1b2c3",
        meta: { lastEdit: { by: "user", client: "ui", at: "t" } },
      }).success,
    ).toBe(false);
    expect(
      commandByName("secrets.set")?.input.safeParse({ name: "lower", value: "" }).success,
    ).toBe(false);
    expect(
      commandByName("settings.set")?.input.safeParse({ key: "ui.font", value: 1 }).success,
    ).toBe(false);
    expect(commandByName("packages.add")?.input.safeParse({ names: [] }).success).toBe(false);
    expect(commandByName("packages.remove")?.input.safeParse({ names: [] }).success).toBe(false);
    expect(
      commandByName("cell.outputQuery")?.input.safeParse({
        notebook: "d",
        cell: "c_a1b2c3",
        index: 0,
        mode: "filter",
        query: [{ key: "k", op: "exists" }],
      }).success,
    ).toBe(true);
    expect(
      commandByName("agent.prompt")?.input.safeParse({
        notebook: "d",
        prompt: "explain",
        access: "notebook",
      }).success,
    ).toBe(true);
    expect(
      commandByName("agent.prompt")?.input.safeParse({
        notebook: "d",
        prompt: "explain",
        access: "full",
      }).success,
    ).toBe(true);
    expect(
      commandByName("agent.prompt")?.input.safeParse({
        notebook: "d",
        prompt: "explain",
        access: "unsafe",
      }).success,
    ).toBe(false);
    expect(
      commandByName("agent.prompt")?.input.safeParse({
        notebook: "d",
        prompt: "refactor selection",
        mode: "plan",
        mentions: [{ kind: "errors" }],
        selection: {
          cell: "c_a1b2c3",
          startLine: 2,
          endLine: 4,
          startCol: 1,
          endCol: 12,
          text: "const x = 1;",
        },
      }).success,
    ).toBe(true);
    expect(
      commandByName("agent.prompt")?.input.safeParse({
        notebook: "d",
        prompt: "bad mode",
        mode: "yolo",
      }).success,
    ).toBe(false);
    expect(
      commandByName("agent.prompt")?.input.safeParse({
        notebook: "d",
        prompt: "bad selection",
        selection: {
          cell: "c_a1b2c3",
          startLine: 0,
          endLine: 1,
          text: "x",
        },
      }).success,
    ).toBe(false);
    expect(
      commandByName("agent.prompt")?.input.safeParse({
        notebook: "d",
        prompt: "oversized selection",
        selection: {
          cell: "c_a1b2c3",
          startLine: 1,
          endLine: 1,
          text: "x".repeat(50_001),
        },
      }).success,
    ).toBe(false);
    expect(notebookGet.output.shape.seq.safeParse(0).success).toBe(true);
    expect(notebookGet.output.shape.seq.safeParse(-1).success).toBe(false);
    expect(
      commandByName("cell.patch")?.input.safeParse({
        notebook: "d",
        cell: "c_a1b2c3",
        edits: [],
      }).success,
    ).toBe(false);
    expect(
      commandByName("cell.patch")?.input.safeParse({
        notebook: "d",
        cell: "c_a1b2c3",
        edits: [{ oldText: "", newText: "x" }],
      }).success,
    ).toBe(false);
    expect(
      commandByName("notebook.search")?.input.safeParse({
        notebook: "d",
        query: "",
      }).success,
    ).toBe(false);
    expect(
      commandByName("notebook.search")?.input.safeParse({
        notebook: "d",
        query: "x",
        maxMatches: 201,
      }).success,
    ).toBe(false);
  });

  it("matches the committed registry.json schema contract", () => {
    expect(JSON.parse(JSON.stringify(registryJsonSchema()))).toEqual(registryGolden);
  });
});
