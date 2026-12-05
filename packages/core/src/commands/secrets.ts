// The secrets commands; names are dotenv names.
import { z } from "zod";

import { defineCommand } from "./define.js";

/** A dotenv name: uppercase, digits and underscores, starting with a letter. */
export const secretNamePattern = /^[A-Z][A-Z0-9_]*$/;

export const secretsList = defineCommand({
  name: "secrets.list",
  description:
    "List the secret names in the workspace .env, never their values. A server cell reads one as env.NAME; a client cell reads only the public names (secrets.publicNames: PUBLIC_* and *_PUBLISHABLE_KEY unless changed), also as env.NAME. Outputs show *** in place of a secret's value unless the user turned secrets.showInOutputs on, and what the CLI and MCP return stays redacted unless secrets.redactForAgents is off.",
  input: z.object({}),
  output: z.object({ names: z.array(z.string()) }),
});

export const secretsSet = defineCommand({
  name: "secrets.set",
  description:
    "Write one secret to the workspace .env. The kernel sees it on the next run, where a server cell reads it as env.NAME.",
  input: z.object({ name: z.string().regex(secretNamePattern), value: z.string() }),
  output: z.object({}),
  tags: { mutating: true },
});
