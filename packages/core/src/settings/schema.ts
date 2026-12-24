// The settings schema: every v1 key with its default.
// Each key's title and description are in meta.ts.
import { z } from "zod";

import type { SettingsKey } from "./keys.js";
import { settingsKeys } from "./keys.js";
import { settingsMeta } from "./meta.js";
import { patternProblem, patternsMax, publicNamePattern } from "./secrets.js";

export type { SettingMeta, SettingsKey } from "./keys.js";
export { settingsKeys, settingsMeta };

const describe = <T extends z.ZodType>(key: SettingsKey, schema: T): T =>
  schema.describe(settingsMeta[key].description);
const int = (key: SettingsKey, fallback: number) =>
  describe(key, z.number().int().positive().default(fallback));
const flag = (key: SettingsKey, fallback: boolean) => describe(key, z.boolean().default(fallback));

export const settingsShape = {
  "bridge.rpcTimeoutMs": int("bridge.rpcTimeoutMs", 60_000),
  "bridge.maxBytesPerValue": int("bridge.maxBytesPerValue", 5_242_880),
  "execution.autoRunDependents": flag("execution.autoRunDependents", false),
  "files.autoSave": describe(
    "files.autoSave",
    z.enum(["afterDelay", "onFocusChange", "interval", "off"]).default("afterDelay"),
  ),
  "files.autoSaveDelay": int("files.autoSaveDelay", 1000),
  "files.autoSaveMaxWait": int("files.autoSaveMaxWait", 10_000),
  "files.autoSaveInterval": int("files.autoSaveInterval", 120_000),
  "files.mergeExternalChanges": flag("files.mergeExternalChanges", true),
  "history.enabled": flag("history.enabled", true),
  "history.keepDays": int("history.keepDays", 30),
  "history.maxMegabytes": int("history.maxMegabytes", 100),
  "kernel.nodePath": describe("kernel.nodePath", z.string().nullable().default(null)),
  "kernel.restartOnDeath": flag("kernel.restartOnDeath", false),
  "packages.manager": describe(
    "packages.manager",
    z.enum(["auto", "pnpm", "npm", "yarn", "bun"]).default("auto"),
  ),
  "packages.searchRegistry": describe(
    "packages.searchRegistry",
    z
      .url({ protocol: /^https?$/u, error: "must be an http or https address" })
      .nullable()
      .default(null),
  ),
  "realm.headless": flag("realm.headless", false),
  "realm.headlessBrowser": describe("realm.headlessBrowser", z.string().nullable().default(null)),
  "realm.headlessIdleMs": int("realm.headlessIdleMs", 600_000),
  "realm.headlessSandbox": flag("realm.headlessSandbox", true),
  "realm.rerunOnReload": flag("realm.rerunOnReload", true),
  "outputs.maxValueBytes": int("outputs.maxValueBytes", 262_144),
  "outputs.maxStreamBytes": int("outputs.maxStreamBytes", 1_048_576),
  "outputs.maxHeightPx": int("outputs.maxHeightPx", 400),
  "outputs.defaultView": describe(
    "outputs.defaultView",
    z.enum(["auto", "tree", "grid", "raw"]).default("auto"),
  ),
  "outputs.expandDepth": describe("outputs.expandDepth", z.number().int().nonnegative().default(2)),
  "outputs.retainFullValue": flag("outputs.retainFullValue", true),
  "outputs.retainMaxBytes": int("outputs.retainMaxBytes", 67_108_864),
  "outputs.save": describe("outputs.save", z.enum(["auto", "always", "never"]).default("auto")),
  "query.timeoutMs": int("query.timeoutMs", 5000),
  "cells.titleFromFirstLine": flag("cells.titleFromFirstLine", false),
  "outline.showAllCells": flag("outline.showAllCells", false),
  "editor.fontSize": int("editor.fontSize", 13),
  "editor.tabSize": int("editor.tabSize", 2),
  "editor.wordWrap": flag("editor.wordWrap", true),
  "editor.intellisense": flag("editor.intellisense", true),
  "editor.quickSuggestions": flag("editor.quickSuggestions", true),
  "editor.suggestOnTriggerCharacters": flag("editor.suggestOnTriggerCharacters", true),
  "editor.diagnostics": flag("editor.diagnostics", true),
  "editor.lineValues": flag("editor.lineValues", true),
  "editor.formatOnRun": flag("editor.formatOnRun", false),
  "editor.syntaxTheme": describe(
    "editor.syntaxTheme",
    z
      .enum([
        "vscode",
        "github",
        "cursor",
        "jetbrains",
        "one",
        "catppuccin",
        "tokyo-night",
        "nimbo",
      ])
      .default("vscode"),
  ),
  "ui.theme": describe("ui.theme", z.enum(["system", "light", "dark"]).default("system")),
  "tutorial.showOnHome": flag("tutorial.showOnHome", true),
  "diffEditor.renderSideBySide": flag("diffEditor.renderSideBySide", true),
  "notebookDiff.showEntireNotebook": flag("notebookDiff.showEntireNotebook", false),
  "notebookDiff.rawMarkdown": flag("notebookDiff.rawMarkdown", false),
  "notebookDiff.contextCells": describe(
    "notebookDiff.contextCells",
    z.number().int().nonnegative().default(1),
  ),
  "notebookDiff.showMetadata": flag("notebookDiff.showMetadata", false),
  "notebookDiff.hideOutputs": flag("notebookDiff.hideOutputs", false),
  "secrets.showInOutputs": flag("secrets.showInOutputs", false),
  "secrets.redactFiles": flag("secrets.redactFiles", true),
  "secrets.redactForAgents": flag("secrets.redactForAgents", true),
  "secrets.redactLogs": flag("secrets.redactLogs", true),
  "secrets.allowLiveKeys": flag("secrets.allowLiveKeys", false),
  "secrets.matchKeyPrefixes": flag("secrets.matchKeyPrefixes", true),
  "secrets.minLength": describe("secrets.minLength", z.number().int().min(4).max(1024).default(8)),
  "secrets.publicNames": describe(
    "secrets.publicNames",
    z
      .array(
        z.string().regex(publicNamePattern, {
          error: "a public name is letters, digits, _, ., - and * for any run of them",
        }),
      )
      .max(64)
      .default(["PUBLIC_*", "*_PUBLISHABLE_KEY"]),
  ),
  "secrets.patterns": describe(
    "secrets.patterns",
    z
      .array(
        z.string().superRefine((source, context) => {
          const problem = patternProblem(source);
          if (problem !== undefined) context.addIssue({ code: "custom", message: problem });
        }),
      )
      .max(patternsMax, { error: `at most ${String(patternsMax)} patterns` })
      .default([]),
  ),
  "agent.provider": describe(
    "agent.provider",
    z
      .enum([
        "auto",
        "claude",
        "antigravity",
        "cursor",
        "codex",
        "gemini",
        "opencode",
        "grok",
        "http",
      ])
      .default("auto"),
  ),
  "agent.model": describe("agent.model", z.string().min(1).nullable().default(null)),
  "agent.onProviderSwitch": describe(
    "agent.onProviderSwitch",
    z.enum(["carryContext", "new"]).default("carryContext"),
  ),
  "agent.access": describe(
    "agent.access",
    z.enum(["notebook", "workspace", "full"]).default("notebook"),
  ),
  "agent.http.baseUrl": describe(
    "agent.http.baseUrl",
    z
      .url({ protocol: /^https?$/u, error: "must be an http or https address" })
      .nullable()
      .default(null),
  ),
  "agent.http.model": describe("agent.http.model", z.string().min(1).default("gpt-4o")),
  "agent.http.format": describe(
    "agent.http.format",
    z.enum(["openai", "anthropic"]).default("openai"),
  ),
  "agent.http.apiKeyEnv": describe("agent.http.apiKeyEnv", z.string().default("OPENAI_API_KEY")),
  "updates.mode": describe("updates.mode", z.enum(["auto", "manual", "off"]).default("auto")),
};

/** One Zod object with every key; parsing `{}` gives the defaults. */
export const settingsSchema = z.object(settingsShape);
export type Settings = z.infer<typeof settingsSchema>;

/** The effective settings with no file at all. */
export function settingsDefaults(): Settings {
  return settingsSchema.parse({});
}

/** True for a key only the user's file may set (every secrets.* key). */
export const isUserOnly = (key: SettingsKey): boolean => settingsMeta[key].scope === "user";

/** True when `key` is a v1 settings key. */
export function isSettingsKey(key: string): key is SettingsKey {
  return settingsKeys.some((known) => known === key);
}
