// One run of a client cell: its scope view, bridge layer, builtins, streams, disposers.
// A run whose cell re-ran or whose realm reset is stale: its outputs are dropped, its timers were already disposed.
import type { ErrorInfo, Output, SnapshotBinding } from "@jsnb/core";

import type { BridgeLayer } from "../bridge/layer.js";
import { createLayer, install } from "../bridge/layer.js";
import type { RealmTransport } from "../bridge/transport.js";
import type { Containers } from "../display/containers.js";
import { createDisplay } from "../display/display.js";
import { mountReactElement } from "../display/reactMount.js";
import { createBuiltins } from "./builtins.js";
import type { Disposers } from "./disposers.js";
import { createDisposers } from "./disposers.js";
import type { EventListeners } from "./events.js";
import { guard } from "./guard.js";
import type { ListenerRegistry } from "./listeners.js";
import type { PauseClock } from "../bridge/stub.js";
import type { RealmLimits } from "./options.js";
import type { Reports } from "./reports.js";
import type { Streams } from "./streams.js";
import { createStreams } from "./streams.js";
import { createView } from "./view.js";

/** What every run of a realm shares; each run has its own limits (realm.execute carries them). */
export type RunContext = {
  readonly notebook: string;
  readonly transport: RealmTransport;
  readonly record: Record<string, unknown>;
  readonly env: Readonly<Record<string, unknown>>;
  readonly containers: Containers;
  /** The realm's one listener registry. */
  readonly listeners: ListenerRegistry;
  /** The realm's `on` listeners. */
  readonly events: EventListeners;
  readonly reports: Reports;
  readonly importModule: (specifier: string) => Promise<unknown>;
  readonly errorInfo: (error: unknown) => ErrorInfo;
  /** The time the server kernel spends paused in the debugger, which a stub's timeout does not count. */
  readonly pauses: PauseClock;
  /** Called when a reactive UI control changes in `cell`. */
  readonly onControlChange: ((cell: string, immediate: boolean) => void) | undefined;
};

type RunFlags = {
  /** Until the cell's promise settles; `defines` collects names only meanwhile. */
  inProgress: boolean;
  stale: boolean;
  /** A `display.*` call of this run touched the container: the run reports a `dom` output. */
  usedContainer: boolean;
  /** `performance.now()` when the cell function was called. */
  startedAt: number;
};

export type Run = {
  readonly cell: string;
  readonly execution: string;
  /** The settings this run applies: its stubs' timeout and byte limit, its value and stream budgets. */
  readonly limits: RealmLimits;
  readonly view: Record<string, unknown>;
  readonly bridge: BridgeLayer;
  readonly defines: Set<string>;
  readonly disposers: Disposers;
  readonly streams: Streams;
  readonly flags: RunFlags;
  /** An output of this run's execution, reported while the run is current (late outputs too), dropped once stale. */
  readonly report: (output: Output) => void;
  readonly reportError: (error: unknown) => void;
  readonly install: (bindings: Readonly<Record<string, SnapshotBinding>>) => void;
  /** Resolves when a reset or a re-run abandons the run, so realm.execute answers without waiting for it. */
  readonly abandoned: Promise<undefined>;
  readonly abandon: () => void;
  /** Registers an async render (Mermaid SVG, React mount) to await before taking the DOM snapshot. */
  readonly trackRender: (promise: Promise<unknown>) => void;
  /** Waits for registered async renders to settle (bounded by `timeoutMs` and abandonment). */
  readonly awaitRenders: (timeoutMs?: number) => Promise<void>;
};

/**
 * The cell's live container, marked used by the run; a stale run gets a detached one of its own instead, so it never
 * creates, mounts or writes the live container (a run that resumes after its cell ran again, or after a reset).
 */
function containerOf(context: RunContext, cell: string, flags: RunFlags): () => HTMLElement {
  let detached: HTMLElement | undefined;
  return () => {
    if (flags.stale) return (detached ??= document.createElement("div"));
    flags.usedContainer = true;
    return context.containers.ensure(cell);
  };
}

export function createRun(
  context: RunContext,
  run: { readonly cell: string; readonly execution: string; readonly limits: RealmLimits },
): Run {
  const { cell, execution, limits } = run;
  const flags: RunFlags = { inProgress: true, stale: false, usedContainer: false, startedAt: 0 };
  const report = (output: Output): void => {
    if (!flags.stale) void context.reports.output(execution, output); // ordered by the queue; failures reach onError
  };
  const reportError = (error: unknown): void => {
    if (!flags.stale) report({ kind: "error", error: context.errorInfo(error) });
  };
  const streams = createStreams(limits.maxStreamBytes, report);
  const disposers = createDisposers();
  const bridge = createLayer();
  const defines = new Set<string>();
  const { promise: abandoned, resolve } = Promise.withResolvers<undefined>();
  const pendingRenders = new Set<Promise<unknown>>();
  const trackRender = (promise: Promise<unknown>): void => {
    const tracked = promise
      .catch(() => undefined)
      .finally(() => {
        pendingRenders.delete(tracked);
      });
    pendingRenders.add(tracked);
  };
  const awaitRenders = async (timeoutMs = 5_000): Promise<void> => {
    if (pendingRenders.size === 0 || flags.stale) return;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((done) => {
      timer = setTimeout(() => {
        timedOut = true;
        done();
      }, timeoutMs);
    });
    const shouldStop = (): boolean => flags.stale || timedOut;
    try {
      while (pendingRenders.size > 0 && !shouldStop()) {
        await Promise.race([Promise.all([...pendingRenders]), abandoned, deadline]);
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  const isStale = (): boolean => flags.stale;
  const guardCallback = <T>(callback: (value: T) => void): ((value: T) => void) => {
    const guarded = guard((value: unknown) => {
      Reflect.apply(callback, undefined, [value]);
    }, reportError);
    return (value: T) => {
      guarded(value);
    };
  };
  const ensureContainer = containerOf(context, cell, flags);
  const display = createDisplay(ensureContainer, {
    onControlChange: (immediate) => {
      if (!flags.stale) context.onControlChange?.(cell, immediate);
    },
    guardCallback,
    onError: reportError,
    trackRender,
    isStale,
    mountReact: (element, target) =>
      mountReactElement(
        element,
        target,
        context.importModule,
        (cleanup) => {
          disposers.add(cleanup);
        },
        isStale,
      ),
  });
  const { env, listeners } = context;
  const on = context.events.on({
    disposers,
    streams,
    report,
    reportError,
    maxValueBytes: limits.maxValueBytes,
  });
  const builtins = createBuiltins({ env, display, disposers, listeners, streams, reportError, on });
  const onDefine = (name: string): void => {
    if (flags.inProgress) defines.add(name);
  };
  const view = createView({
    ...context,
    bridge: bridge.values,
    builtins,
    onDefine,
    isStale: () => flags.stale,
  });
  // Stubs report `redacted a secret in the result of fn` on this run's stderr.
  const stubs = {
    ...context,
    ...limits,
    onRedacted: (fn: string) => {
      streams.write("stderr", `redacted a secret in the result of ${fn}\n`);
    },
  };
  return {
    cell,
    execution,
    limits,
    view,
    bridge,
    defines,
    disposers,
    streams,
    flags,
    report,
    reportError,
    abandoned,
    abandon: () => {
      resolve(undefined);
    },
    trackRender,
    awaitRenders,
    install: (bindings) => {
      install(bridge, bindings, stubs);
    },
  };
}
