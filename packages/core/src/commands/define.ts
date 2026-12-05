// defineCommand: the one registry entry shape (name, description, Zod input and output, tags).
import type { z } from "zod";

import { JsnbError } from "../errors/jsnbError.js";

export type CommandTags = {
  readonly mutating: boolean;
  readonly destructive: boolean;
  readonly internal: boolean;
  readonly streaming: boolean;
  readonly idempotent: boolean;
  /** Our addition to the registry entry: a v1.x surface registered as the contract that the server
   * answers with NotAvailable until it is built. */
  readonly planned: boolean;
};

export type CommandDescriptor<I extends z.ZodObject, O extends z.ZodObject> = {
  readonly name: string;
  readonly description: string;
  readonly input: I;
  readonly output: O;
  readonly tags: CommandTags;
};

export type AnyCommand = CommandDescriptor<z.ZodObject, z.ZodObject>;

export type CommandDefinition<I extends z.ZodObject, O extends z.ZodObject> = {
  readonly name: string;
  readonly description: string;
  readonly input: I;
  readonly output: O;
  readonly tags?: Partial<CommandTags>;
};

/** `domain.verb`: a lowercase domain, a dot, a camelCase verb. */
export const commandNamePattern = /^[a-z]+\.[a-zA-Z]+$/;

/** A description's first sentence, its one-line summary, and the rest after it (empty when it is one sentence). A
 * sentence ends at `.`, `!` or `?` before a capital, a backtick or a parenthesis, so `cell.update` never ends one. */
export function descriptionParts(description: string): {
  readonly first: string;
  readonly rest: string;
} {
  const end = /[.!?](?=\s+[A-Z`(])/u.exec(description);
  if (end === null) return { first: description, rest: "" };
  return {
    first: description.slice(0, end.index + 1),
    rest: description.slice(end.index + 1).trim(),
  };
}

const noTags: CommandTags = {
  mutating: false,
  destructive: false,
  internal: false,
  streaming: false,
  idempotent: false,
  planned: false,
};

/** Builds a typed descriptor; a name outside the pattern throws at module load, so a typo never registers. */
export function defineCommand<I extends z.ZodObject, O extends z.ZodObject>(
  definition: CommandDefinition<I, O>,
): CommandDescriptor<I, O> {
  if (!commandNamePattern.test(definition.name)) {
    throw new JsnbError({
      name: "InvalidCommandName",
      message: `${definition.name} is not a command name; use domain.verb.`,
      data: { name: definition.name },
    });
  }
  return {
    name: definition.name,
    description: definition.description,
    input: definition.input,
    output: definition.output,
    tags: { ...noTags, ...definition.tags },
  };
}
