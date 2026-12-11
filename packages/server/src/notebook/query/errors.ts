// How a query's failure reaches the caller of cell.outputQuery: a query the engine refuses (a
// syntax error or a runtime error of the query on this value) is INVALID_PARAMS on `query`
// with the engine's message and the offset of the mistake; a timeout is a result (`timedOut`), not an error; an engine
// that could not run (it did not load, ran out of memory, or the notebook closed) is OutputQueryFailed.
import type { QueryMode } from "@jsnb/core";
import { InvalidParams, JsnbError } from "@jsnb/core";

type Failure = { readonly mode: QueryMode; readonly reason: string };

/** The engine of a mode could not answer; `reason` is the engine's (unavailable, memory, load, crashed, closed…). */
export class OutputQueryFailed extends JsnbError {
  declare readonly data: Failure;
  constructor(data: Failure, detail: string) {
    super({
      name: "OutputQueryFailed",
      message: `The ${data.mode} query could not run: ${detail}`,
      data,
    });
  }
}

/** The query itself is wrong for this value: INVALID_PARAMS on `query`, the offset of the mistake in the message. */
export const invalidQuery = (message: string, position: number | undefined): InvalidParams =>
  new InvalidParams({
    issues: [
      {
        path: ["query"],
        message: position === undefined ? message : `${message} (at offset ${String(position)})`,
      },
    ],
  });
