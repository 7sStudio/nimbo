// The settings commands; the keys come from the settings schema.
import { z } from "zod";

import { resolvedValueSchema } from "../model/settings.js";
import { settingsKeys } from "../settings/schema.js";
import { defineCommand } from "./define.js";

const key = z.enum(settingsKeys);
export const settingsGet = defineCommand({
  name: "settings.get",
  description:
    "Read the effective settings, one key or all of them. Each with the source it comes from and the value the user and the workspace file each set (absent when that file does not set the key).",
  input: z.object({ key: key.optional() }),
  output: z.object({ values: z.record(z.string(), resolvedValueSchema) }),
});

export const settingsSet = defineCommand({
  name: "settings.set",
  description:
    "Change a setting in the user or workspace file and apply it at once. The value is validated first; the workspace's file outranks the user's, as in VS Code. With reset, the key leaves that file instead. The secrets.* keys are user-only: written to the workspace file they are refused, so a cloned repository cannot weaken them.",
  input: z.object({
    key,
    value: z.unknown().optional(),
    scope: z.enum(["user", "workspace"]).default("workspace"),
    reset: z.boolean().optional(),
  }),
  output: z.object({ value: z.unknown().optional() }),
  tags: { mutating: true },
});

const scope = z.enum(["user", "workspace"]);

export const settingsFile = defineCommand({
  name: "settings.file",
  description:
    "Read the user or workspace settings file as text. Called by the page's Settings (JSON); empty when it does not exist.",
  input: z.object({ scope }),
  output: z.object({ path: z.string(), text: z.string() }),
  tags: { internal: true },
});

export const settingsWriteFile = defineCommand({
  name: "settings.writeFile",
  description:
    "Replace the user or workspace settings file and apply it. Called by the page's Settings (JSON): the file replaced by `text` (JSONC, one object of keys), applied at once.",
  input: z.object({ scope, text: z.string() }),
  output: z.object({}),
  tags: { internal: true, mutating: true },
});

export const settingsSchemaCommand = defineCommand({
  name: "settings.schema",
  description:
    "Read the settings' JSON Schema, with titles. A user-only key has scope user; for the panel and external tools.",
  input: z.object({}),
  output: z.object({ schema: z.record(z.string(), z.unknown()) }),
});
