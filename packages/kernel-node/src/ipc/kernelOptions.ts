// What the daemon passes to createNodeKernel and the settings a kernel derives from it: the
// validated notebook ref, the route base of /n/<name>, the output limits over core's defaults, the Node and the entry.
import { fileURLToPath } from "node:url";

import type { BridgeEvent, ExecutionId, FullValue, Output, Route } from "@jsnb/core";
import { InvalidParams, secretKinds } from "@jsnb/core";
import { z } from "zod";

import type {
  ChildConfig,
  DroppedEvents,
  ExportEntry,
  KernelLimits as KernelLimitsType,
  KernelSecrets as KernelSecretsType,
} from "./messages.js";
import { defaultLimits, defaultSecrets, KernelLimits, KernelSecrets } from "./messages.js";
import type { Exit, KernelEntry } from "./childProcess.js";
import { routeName, validateNotebookRef } from "./notebookRef.js";

/** An output that arrived while no execute() iteration was taking its execution's events. */
export type LateOutput = {
  readonly execution: ExecutionId;
  readonly output: Output;
  readonly full?: FullValue;
};

/** One flush of the kernel's `emit` queue: the events in order, and per name how many a burst dropped. */
export type EventBatch = {
  readonly events: readonly BridgeEvent[];
  readonly dropped: readonly DroppedEvents[];
};

export type NodeKernelOptions = {
  /** The workspace folder, absolute: the kernel's cwd. */
  readonly workspace: string;
  /** The notebook ref, validated: relative, no `..`, a .jsnb file. */
  readonly notebook: string;
  /** The daemon's port, for routeUrl() and route URLs. */
  readonly port: number;
  /** kernel.nodePath; null or absent runs the daemon's own Node. */
  readonly nodePath?: string | null;
  readonly limits?: Partial<KernelLimitsType>;
  /** The secrets.* settings at the kernel's start (core's defaults when absent); `secrets()` changes them later. */
  readonly secrets?: KernelSecretsType;
  /** The environment the child inherits; default the daemon's own. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The kernel script; default the built main.js of this package. */
  readonly entry?: KernelEntry;
  /** How long start() waits for `ready`; default 10 000 ms. */
  readonly startTimeoutMs?: number;
  /** How long stop() waits for the exit after `shutdown` before SIGKILL; default 2 000 ms. */
  readonly stopTimeoutMs?: number;
  readonly onOutput?: (late: LateOutput) => void;
  readonly onExports?: (names: readonly ExportEntry[]) => void;
  readonly onRoutes?: (routes: readonly Route[]) => void;
  /** A flush of `emit(name, data)` calls. */
  readonly onEvents?: (batch: EventBatch) => void;
  /** Whether a page holds the client realm when the kernel is ready; default true. */
  readonly pageListening?: () => boolean;
  /** Debugger.paused (true) and Debugger.resumed (false) from the kernel's inspector. */
  readonly onPause?: (paused: boolean) => void;
  /** The child died without stop() or kill(). */
  readonly onExit?: (exit: Exit) => void;
  /** The child's stdout and stderr lines and this side's notices: the kernel log. */
  readonly onLog?: (line: string) => void;
};

export type ResolvedOptions = {
  readonly workspace: string;
  readonly nodePath: string | undefined;
  readonly execPath: string;
  readonly entry: KernelEntry;
  readonly config: ChildConfig;
  readonly env: NodeJS.ProcessEnv;
  readonly secrets: KernelSecretsType;
  readonly startTimeoutMs: number;
  readonly stopTimeoutMs: number;
};

const defaultEntry = (): KernelEntry => ({
  path: fileURLToPath(new URL("../main.js", import.meta.url)),
});

/** The plain-data options (the callbacks are functions the type already checks). */
const PlainOptions = z.object({
  workspace: z.string().min(1),
  notebook: z.string(),
  port: z.number().int().min(0).max(65_535),
  nodePath: z.string().nullable().optional(),
  limits: KernelLimits.unwrap().partial().optional(),
  secrets: KernelSecrets.optional(),
  entry: z
    .object({ path: z.string().min(1), execArgv: z.array(z.string()).readonly().optional() })
    .optional(),
  startTimeoutMs: z.number().int().positive().optional(),
  stopTimeoutMs: z.number().int().nonnegative().optional(),
});

/** The child's environment: `inherited` without its live keys (by prefix or flag) unless they are allowed, and their
 * names. */
function childEnv(
  inherited: Readonly<Record<string, string | undefined>>,
  secrets: KernelSecretsType,
): { readonly env: NodeJS.ProcessEnv; readonly heldBack: readonly string[] } {
  const env: NodeJS.ProcessEnv = {};
  const heldBack: string[] = [];
  const kinds = secretKinds(secrets);
  for (const [name, value] of Object.entries(inherited)) {
    if (value === undefined) continue;
    if (kinds.heldBack(name, value)) heldBack.push(name);
    else env[name] = value;
  }
  return { env, heldBack };
}

/** The settings of a kernel for `options`; InvalidParams for options that are not valid or a ref that names no notebook. */
export function resolveOptions(options: NodeKernelOptions): ResolvedOptions {
  const parsed = PlainOptions.safeParse(options);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(({ path, message }) => ({ path, message }));
    throw new InvalidParams({ issues });
  }
  const notebook = validateNotebookRef(options.notebook);
  const limits = { ...defaultLimits(), ...options.limits };
  const secrets = options.secrets ?? defaultSecrets();
  const routeBase = `http://127.0.0.1:${String(options.port)}/n/${routeName(notebook)}`;
  const { env, heldBack } = childEnv(options.env ?? process.env, secrets);
  return {
    workspace: options.workspace,
    nodePath: options.nodePath ?? undefined,
    execPath: options.nodePath ?? process.execPath,
    entry: options.entry ?? defaultEntry(),
    config: { notebook, routeBase, limits, heldBack },
    env,
    secrets,
    startTimeoutMs: options.startTimeoutMs ?? 10_000,
    stopTimeoutMs: options.stopTimeoutMs ?? 2000,
  };
}
