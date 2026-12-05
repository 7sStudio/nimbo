// The secrets commands; names are dotenv names.
import { z } from "zod";

import { defineCommand } from "./define.js";

/** A dotenv name: uppercase, digits and underscores, starting with a letter. */
export const secretNamePattern = /^[A-Z][A-Z0-9_]*$/;

export const secretsList = defineCommand({
  name: "secrets.list",
  description:
    "The names in the workspace .env, never the values. A server cell reads one as env.NAME; a client cell reads only PUBLIC_* and *_PUBLISHABLE_KEY names, also as env.NAME.",
  input: z.object({}),
  output: z.object({ names: z.array(z.string()) }),
});

export const secretsSet = defineCommand({
  name: "secrets.set",
  description:
    "Write one secret to .env; the kernel sees it on the next run, where a server cell reads it as env.NAME.",
  input: z.object({ name: z.string().regex(secretNamePattern), value: z.string() }),
  output: z.object({}),
  tags: { mutating: true },
});
