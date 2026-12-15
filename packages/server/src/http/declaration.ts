// The connection's declaration: `?client=ui|cli|mcp|file&agent=<name>` on the WebSocket upgrade,
// `X-Jsnb-Client` and `X-Jsnb-Agent` over HTTP. An undeclared or unknown client counts as `cli`; whether that is an
// agent or the person at a terminal follows from the agent name it gave. The name comes from outside and is shown,
// stored and printed: one line, no control characters, a few dozen characters at most.
import { agentName } from "@jsnb/core";

import type { ClientKind, Declaration } from "../commands/context.js";

const kinds: readonly ClientKind[] = ["ui", "cli", "mcp", "file"];

const kindOf = (value: string | undefined | null): ClientKind =>
  kinds.find((kind) => kind === value) ?? "cli";

/** The declaration from a `client` and an `agent` value; `"ui"` is granted only when proven (`allowUi`). */
export function declarationOf(
  client: string | undefined | null,
  agent: string | undefined | null,
  options: { readonly allowUi?: boolean } = {},
): Declaration {
  const raw = kindOf(client);
  const resolved: ClientKind = raw === "ui" && options.allowUi !== true ? "cli" : raw;
  const name = agentName(agent);
  return name === undefined ? { client: resolved } : { client: resolved, agent: name };
}

/** A header's single value (a repeated header counts as absent). */
export const headerValue = (value: string | readonly string[] | undefined): string | undefined =>
  typeof value === "string" ? value : undefined;
