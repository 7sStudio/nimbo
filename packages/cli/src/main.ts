#!/usr/bin/env node
// The CLI binary: `run` over the real process, its exit code as the process's.
import { nodeTooOld } from "./nodeCheck.js";

const refusal = nodeTooOld(process.versions.node, process.execPath);
if (refusal === undefined) {
  const [{ processIo }, { run }] = await Promise.all([
    import("./io/process.js"),
    import("./run.js"),
  ]);
  process.exitCode = await run(process.argv.slice(2), processIo());
} else {
  process.stderr.write(refusal);
  process.exitCode = 1;
}
