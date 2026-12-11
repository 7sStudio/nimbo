// The secrets as a terminal reads them: one row per name with its flags in words and its note, the flags waiting for
// the person said with the command that applies them, and what of `.nimbo/secrets.json` could not be read.
import type { SecretInfo } from "@jsnb/core";
import { secretsAccept, secretsFlag, secretsList, secretsSet } from "@jsnb/core";

import { table } from "./table.js";

/** The flags of `secret` in words. */
function flagWords(secret: SecretInfo): string {
  return [
    secret.live ? (secret.livePrefix ? "live (prefix)" : "live") : "",
    secret.heldBack ? "held back" : "",
    secret.public ? (secret.client ? "public" : "public, kept from client cells") : "",
    secret.show ? "shown" : "",
    secret.pending.length > 0 ? `pending: ${secret.pending.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

const rowOf = (secret: SecretInfo): readonly string[] => [
  secret.name,
  flagWords(secret),
  secret.note ?? "",
];

/** The line that says how to apply the pending flags. */
const pendingLine = (secrets: readonly SecretInfo[]): string => {
  const waiting = secrets.filter((secret) => secret.pending.length > 0).map((each) => each.name);
  if (waiting.length === 0) return "";
  return `Pending flags came with .nimbo/secrets.json and are not applied: nimbo secrets accept --name ${waiting[0] ?? ""} applies them${waiting.length > 1 ? " (one name at a time)" : ""}.\n`;
};

const renderers: Readonly<Record<string, (output: unknown) => string | undefined>> = {
  [secretsList.name]: (output) => {
    const parsed = secretsList.output.safeParse(output);
    if (!parsed.success) return undefined;
    const { secrets, warnings } = parsed.data;
    const rows =
      secrets.length === 0
        ? "No secrets in .env. Add one: nimbo secrets set --name NAME (the value is asked for).\n"
        : table(secrets.map(rowOf));
    return `${rows}${pendingLine(secrets)}${warnings.map((warning) => `warning: ${warning}\n`).join("")}`;
  },
  ...Object.fromEntries(
    [secretsSet, secretsFlag, secretsAccept].map((command) => [
      command.name,
      (output: unknown) => {
        const parsed = command.output.safeParse(output);
        if (!parsed.success) return undefined;
        const { secret } = parsed.data;
        return table([rowOf(secret)]) + pendingLine([secret]);
      },
    ]),
  ),
};

export const secretsText = (name: string, output: unknown): string | undefined =>
  renderers[name]?.(output);
