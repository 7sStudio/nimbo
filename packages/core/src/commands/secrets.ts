// The secrets commands: names and flags, never a value; names are dotenv names.
import { z } from "zod";

import { secretNoteMax, weakeningFlags } from "../settings/secrets.js";
import { defineCommand } from "./define.js";

/** A dotenv name: uppercase, digits and underscores, starting with a letter. */
export const secretNamePattern = /^[A-Z][A-Z0-9_]*$/;

const name = z.string().regex(secretNamePattern);

/** The flags a call may change; one left out stays as it is. */
const flagFields = {
  live: z.boolean().optional(),
  public: z.boolean().optional(),
  show: z.boolean().optional(),
  note: z.string().max(secretNoteMax).optional(),
};

/** One secret as the listing shows it: its flags and what they do now, never its value. */
export const SecretInfo = z.object({
  name: z.string(),
  /** Treated as live: its flag, or a live key prefix in its value. */
  live: z.boolean(),
  /** The value carries a live key prefix, so it is live whatever its flag says. */
  livePrefix: z.boolean(),
  /** Live while secrets.allowLiveKeys is off: cells read it as unset. */
  heldBack: z.boolean(),
  /** Public by its flag, else by secrets.publicNames. */
  public: z.boolean(),
  /** Client cells read it now (public, and its value holds no key prefix, pattern match or live key held back). */
  client: z.boolean(),
  /** Printed as it is in the page's outputs. */
  show: z.boolean(),
  note: z.string().optional(),
  /** Flags `.nimbo/secrets.json` holds that nobody accepted yet: not applied until secrets.accept. */
  pending: z.array(z.enum(weakeningFlags)),
});
export type SecretInfo = z.infer<typeof SecretInfo>;

const flagsText =
  "Flags: live (a live or production credential: held back from cells, which read it as unset, while secrets.allowLiveKeys is off; a value starting sk_live_ or rk_live_ is live whatever the flag says, so live: false is refused for it), public (client cells may read it and redaction leaves it alone; without it secrets.publicNames decide, and public: false keeps a matching name private), show (printed as it is in the page's outputs, while saved files, agents and logs keep *** under their own settings), note (a line of text for people, at most 200 characters, never holding a secret's value). A flag left out stays as it is.";

export const secretsList = defineCommand({
  name: "secrets.list",
  description:
    "List the secrets in the workspace .env with their flags, never their values. A server cell reads one as env.NAME; a client cell reads only the public ones, also as env.NAME. Each says whether it is live (by its flag, or by a sk_live_ or rk_live_ prefix: livePrefix) and held back while secrets.allowLiveKeys is off, public and read by client cells, shown in the page's outputs, its note, and the flags .nimbo/secrets.json holds that are pending: a public or show flag nobody accepted through nimbo is not applied, since the file can come with a cloned repository (secrets.accept applies it). Outputs show *** in place of a secret's value unless the user shows it, and what the CLI and MCP return stays redacted unless secrets.redactForAgents is off. warnings says what of .nimbo/secrets.json could not be read.",
  input: z.object({}),
  output: z.object({ secrets: z.array(SecretInfo), warnings: z.array(z.string()) }),
});

export const secretsSet = defineCommand({
  name: "secrets.set",
  description: `Write one secret to the workspace .env, with its flags if given. They go to .nimbo/secrets.json. The kernel sees it on the next run, where a server cell reads it as env.NAME. ${flagsText}`,
  input: z.object({ name, value: z.string(), ...flagFields }),
  output: z.object({ secret: SecretInfo }),
  tags: { mutating: true },
});

export const secretsFlag = defineCommand({
  name: "secrets.flag",
  description: `Change a secret's flags, not its value. They go to .nimbo/secrets.json and apply from the next run, without a restart. The secret must be in .env. ${flagsText} Setting public or show here also accepts it where it was pending. A value a cell already copied into its own variables stays there until kernel.restart.`,
  input: z.object({ name, ...flagFields }),
  output: z.object({ secret: SecretInfo }),
  tags: { mutating: true, idempotent: true },
});

export const secretsAccept = defineCommand({
  name: "secrets.accept",
  description:
    "Apply the pending flags of one secret. They are the public and show flags .nimbo/secrets.json holds that nobody set or accepted through nimbo (a file that came with a cloned repository). The acceptance is kept in the user's config folder, for this workspace. Answers the flags accepted.",
  input: z.object({ name }),
  output: z.object({ accepted: z.array(z.enum(weakeningFlags)), secret: SecretInfo }),
  tags: { mutating: true, idempotent: true },
});

export const secretsRemove = defineCommand({
  name: "secrets.remove",
  description:
    "Remove one secret from the workspace .env, with its flags. Every line that sets it goes. A cell that reads it gets EnvNotSet from the next run.",
  input: z.object({ name }),
  output: z.object({}),
  tags: { mutating: true, destructive: true },
});
