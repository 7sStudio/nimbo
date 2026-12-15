// Coalesced scheduler for reactive client-control updates (sliders, inputs, selects, checkboxes).
// Debounces rapid input streams (e.g. slider drags) and coalesces updates arriving while a dependent run is in flight
// into a single follow-up run, while clearing timers cleanly on cell dispose, realm reset, or detach.

export type ControlScheduler = {
  /** Schedules a reactive dependent run for `cell`; debounced unless `immediate`, coalesced while a run is in flight. */
  readonly schedule: (cell: string, immediate: boolean) => void;
  /** Cancels any pending debounce timer or queued run for `cell`. */
  readonly clearCell: (cell: string) => void;
  /** Cancels all pending debounce timers and queued runs. */
  readonly clearAll: () => void;
  /** Permanently cancels timers and ignores future control events. */
  readonly dispose: () => void;
};

export function createControlScheduler(
  runFor: (cells: ReadonlySet<string>) => Promise<unknown>,
  debounceMs = 80,
): ControlScheduler {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const pending = new Set<string>();
  let inFlight = false;
  let disposed = false;

  const isDisposed = (): boolean => disposed;
  const flush = async (): Promise<void> => {
    if (inFlight || isDisposed()) return;
    inFlight = true;
    try {
      while (pending.size > 0 && !isDisposed()) {
        const batch = new Set(pending);
        pending.clear();
        try {
          await runFor(batch);
        } catch {
          // A failed run is reported by the caller; keep the scheduler alive for future control changes.
        }
      }
    } finally {
      inFlight = false;
    }
  };

  const clearCell = (cell: string): void => {
    const timer = timers.get(cell);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(cell);
    }
    pending.delete(cell);
  };

  const clearAll = (): void => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    pending.clear();
  };

  return {
    schedule: (cell, immediate) => {
      if (disposed) return;
      const existing = timers.get(cell);
      if (existing !== undefined) clearTimeout(existing);
      const fire = (): void => {
        timers.delete(cell);
        if (disposed) return;
        pending.add(cell);
        void flush();
      };
      if (immediate) {
        fire();
        return;
      }
      timers.set(cell, setTimeout(fire, debounceMs));
    },
    clearCell,
    clearAll,
    dispose: () => {
      disposed = true;
      clearAll();
    },
  };
}
