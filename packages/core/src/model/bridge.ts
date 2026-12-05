// The bridge protocol shapes that travel over the page's WebSocket.
import { z } from "zod";

import { ExecStatus } from "./execution.js";
import { CellId, ExecutionId } from "./ids.js";
import { ErrorInfo, Output } from "./output.js";

export const SnapshotBinding = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("fn") }),
  z.object({ kind: z.literal("value"), json: z.unknown() }),
  z.object({ kind: z.literal("error"), error: ErrorInfo }),
]);
export type SnapshotBinding = z.infer<typeof SnapshotBinding>;

const limit = z.number().int().positive();

/** The settings a client run applies in the page, read by the daemon for each run like the env. */
export const RealmLimits = z
  .object({
    /** `bridge.rpcTimeoutMs`: how long a stub waits for its server function. */
    rpcTimeoutMs: limit,
    /** `bridge.maxBytesPerValue`: bytes cross whole up to it, in both directions. */
    maxBytesPerValue: limit,
    /** `outputs.maxValueBytes`: a value output's json budget. */
    maxValueBytes: limit,
    /** `outputs.maxStreamBytes`: stream text per execution before `[output truncated]`. */
    maxStreamBytes: limit,
  })
  .readonly();
export type RealmLimits = z.infer<typeof RealmLimits>;

/**
 * How the page redacts a client run, from the secrets.* settings: with `reveal` only `always` (the daemon's token) is
 * masked; the key prefixes and the patterns are what the page can match, knowing no secret value. `longest`, given
 * while the page may receive a secret as it is (every one revealed, or some flagged `show`), is the length of the
 * longest secret's text: a cut the page makes drops that much before it, so it never leaves the start of a secret it
 * received as it is (a bridge result) behind.
 */
export const RealmSecrets = z
  .object({
    reveal: z.boolean(),
    always: z.array(z.string()).readonly(),
    matchKeyPrefixes: z.boolean(),
    publicNames: z.array(z.string()).readonly(),
    /** The names whose public flag wins over `publicNames`, either way. */
    publicFlags: z.record(z.string(), z.boolean()).readonly().optional(),
    patterns: z.array(z.string()).readonly(),
    longest: z.number().int().nonnegative().optional(),
  })
  .readonly();
export type RealmSecrets = z.infer<typeof RealmSecrets>;

export const RealmExecute = z
  .object({
    execution: ExecutionId,
    cell: CellId,
    code: z.string(),
    map: z.string(),
    bindings: z.record(z.string(), SnapshotBinding),
    /** The client's public env (secrets.publicNames), re-read by the daemon per run. */
    env: z.record(z.string(), z.string()).optional(),
    /** The run's limits from the notebook's settings; absent, the page's own defaults (the settings' defaults). */
    limits: RealmLimits.optional(),
    /** The run's redaction; absent, the settings' defaults. */
    secrets: RealmSecrets.optional(),
    /**
     * The server names the daemon could not bind (NotExported, KernelRestarted, ExportNotRun), in
     * the order the cell uses them: the page fails the run with the first one it does not hold itself (one of its
     * built-ins, `document` and `window` among them, or a name a client cell defined) before it runs anything.
     */
    unbound: z.record(z.string(), ErrorInfo).optional(),
  })
  .readonly();
export type RealmExecute = z.infer<typeof RealmExecute>;

/** A kernel.interrupt while the page runs a client cell: the page ends that run `interrupted`. */
export const RealmInterrupt = z.object({ execution: ExecutionId }).readonly();
export type RealmInterrupt = z.infer<typeof RealmInterrupt>;

/** The page's answer: what the run it ended had defined (for the daemon's record) and, when it used its container, that
 * container's DOM (the run's `dom` output, so the container stays in its cell); nothing for a run it did not end. */
export const RealmInterruptAnswer = z
  .object({
    defines: z.array(z.string()).readonly().optional(),
    dom: z.object({ html: z.string(), text: z.string() }).readonly().optional(),
  })
  .readonly();
export type RealmInterruptAnswer = z.infer<typeof RealmInterruptAnswer>;

/** A name the bridge layer held before a kernel restart: its defining cell and 1-based index. */
const RestartedName = z.object({ cell: CellId, index: z.number().int().positive() }).readonly();

/** Absent `bridge`: the full reset (`realm.restart`, `kernel.restart { all }`); present: a kernel restart clears only
 * the bridge layer, and each listed name fails with `KernelRestarted` until its client cell re-runs. */
/** realm.reset: everything (no key), the bridge layer only after a kernel restart (`bridge`), or this page lost the
 * notebook to a tab that took it over (`takenOver`: the full local reset, and the page turns view-only). */
export const RealmReset = z
  .object({
    bridge: z.record(z.string(), RestartedName).optional(),
    takenOver: z.literal(true).optional(),
  })
  .readonly();
export type RealmReset = z.infer<typeof RealmReset>;

/** realm.snapshot: a cell's container as an agent reads it, `text` and, with `html`, the HTML, each cut to `maxBytes`;
 * with `image`, its PNG drawn in the page, scaled down until it fits that many bytes. */
export const RealmSnapshot = z
  .object({
    cell: CellId,
    maxBytes: limit.optional(),
    html: z.boolean().optional(),
    image: limit.optional(),
  })
  .readonly();
export type RealmSnapshot = z.infer<typeof RealmSnapshot>;

/** The page's answer: `rendered` false when the cell has no container in this page (not run here, or it never used
 * `display` or `document`); `truncated` when either part was cut. */
export const RealmSnapshotAnswer = z
  .object({
    html: z.string().optional(),
    text: z.string(),
    rendered: z.boolean(),
    truncated: z.boolean(),
    /** The container's PNG (base64) at `scale`, its first 4096 by 4096 CSS pixels (`cropped` past them); `"tooLarge"`
     * when even a twentieth does not fit; absent when the container has no box. */
    image: z
      .union([
        z
          .object({
            data: z.string(),
            width: z.number().int().nonnegative(),
            height: z.number().int().nonnegative(),
            scale: z.number().positive(),
            cropped: z.boolean(),
          })
          .readonly(),
        z.literal("tooLarge"),
      ])
      .optional(),
    /** Why the page could not draw the container (a canvas it may not read, an image it could not load). */
    imageFailed: z.string().optional(),
  })
  .readonly();
export type RealmSnapshotAnswer = z.infer<typeof RealmSnapshotAnswer>;

/** realm.dispose: a client cell was deleted; the page runs its cleanups (timers, listeners, `on`, `dispose`) and drops
 * its container. */
export const RealmDispose = z.object({ cell: CellId }).readonly();
export type RealmDispose = z.infer<typeof RealmDispose>;

/** One server `emit(name, data)`: `data` in strict wire form, redacted; `at` when it was emitted. */
export const BridgeEvent = z
  .object({ name: z.string(), data: z.unknown(), at: z.string(), cell: CellId.optional() })
  .readonly();
export type BridgeEvent = z.infer<typeof BridgeEvent>;

/** realm.event: the events the daemon holds for the page, in the order they were emitted. */
export const RealmEvent = z.object({ events: z.array(BridgeEvent).readonly() }).readonly();
export type RealmEvent = z.infer<typeof RealmEvent>;

/** A count by event name. A list, never a record: an event name is the user's and may be `__proto__`. */
export const EventCounts = z
  .array(z.object({ name: z.string(), count: z.number().int().nonnegative() }).readonly())
  .readonly();
export type EventCounts = z.infer<typeof EventCounts>;

/** The page's answer: per name, how many of the events had at least one listener (the rest found none). */
export const RealmEventAnswer = z.object({ heard: EventCounts }).readonly();
export type RealmEventAnswer = z.infer<typeof RealmEventAnswer>;

/** The shape behind RealmReport; `realm.report` takes it as its input object. */
export const realmReportShape = {
  realmId: z.string(),
  execution: ExecutionId,
  output: Output.optional(),
  status: ExecStatus.optional(),
  /** A failed run's error and every run's duration, as the kernel's `status` message carries them. */
  error: ErrorInfo.optional(),
  durationMs: z.number().optional(),
  defines: z.array(z.string()).readonly().optional(),
};

export const RealmReport = z.object(realmReportShape).readonly();
export type RealmReport = z.infer<typeof RealmReport>;
