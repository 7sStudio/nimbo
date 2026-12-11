// The messages between the daemon and its language worker. Full snapshots or
// incremental cell deltas keep the worker synced without cloning unchanged cell sources on every query.
import type { CellId, CellPosition } from "@jsnb/core";
import type { EnvNames, LanguageCell } from "@jsnb/language";

export type Snapshot = {
  readonly notebook: string;
  readonly cells: readonly LanguageCell[];
  readonly env: EnvNames;
};

export type SnapshotDelta = {
  readonly notebook: string;
  readonly delta: true;
  readonly order: readonly CellId[];
  readonly changed: readonly LanguageCell[];
  readonly env?: EnvNames;
};

export type SnapshotSync = Snapshot | SnapshotDelta;

export type QueryName = "completions" | "hover" | "signature" | "definition";

export type WorkerTask =
  | { readonly op: "diagnostics"; readonly snapshot: SnapshotSync; readonly cell?: CellId }
  | {
      readonly op: "query";
      readonly snapshot: SnapshotSync;
      readonly query: QueryName;
      readonly cell: CellId;
      readonly position: CellPosition;
    }
  | {
      readonly op: "completionDetails";
      readonly snapshot: SnapshotSync;
      readonly cell: CellId;
      readonly position: CellPosition;
      readonly label: string;
    }
  | {
      readonly op: "rename";
      readonly snapshot: SnapshotSync;
      readonly cell: CellId;
      readonly position: CellPosition;
      readonly newName: string;
    }
  | { readonly op: "close"; readonly notebook: string }
  /** After an install: every project is built again, so module resolution and package types are read afresh. */
  | { readonly op: "reset" };

export type WorkerRequest = WorkerTask & { readonly id: number };

export type WorkerReply =
  | { readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly id: number; readonly ok: false; readonly message: string };

/** What the worker is started with. */
export type WorkerData = { readonly root: string; readonly fallbackTypeRoots: readonly string[] };
