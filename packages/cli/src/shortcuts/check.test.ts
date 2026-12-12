// Unit tests for `nimbo check [notebook]` and `nimbo errors [notebook]` optional positional notebook argument.
import { describe, expect, it } from "vitest";

import { InvalidArguments } from "../errors/cli.js";
import { exitCodes } from "../errors/exit.js";
import { testIo } from "../fixtures/io.js";
import { checkShortcut } from "./check.js";
import { errorsShortcut } from "./errors.js";

describe("check and errors shortcuts", () => {
  it("document optional positional [notebook] in --help", async () => {
    const checkIo = testIo({ cwd: "/" });
    expect(await checkShortcut.run(["--help"], checkIo)).toBe(exitCodes.ok);
    expect(checkIo.out()).toContain("nimbo check [notebook]");

    const errorsIo = testIo({ cwd: "/" });
    expect(await errorsShortcut.run(["--help"], errorsIo)).toBe(exitCodes.ok);
    expect(errorsIo.out()).toContain("nimbo errors [notebook]");
  });

  it("passes an optional positional notebook path into notebook resolution before contacting a daemon", async () => {
    const io = testIo({ cwd: "/workspace" });
    await expect(checkShortcut.run(["../outside.nimbo.ts"], io)).rejects.toThrow(
      /is not inside the workspace/u,
    );
    await expect(errorsShortcut.run(["../outside.nimbo.ts"], io)).rejects.toThrow(
      /is not inside the workspace/u,
    );
  });

  it("rejects both -n and a positional notebook or more than one positional argument", async () => {
    const io = testIo({ cwd: "/workspace" });
    await expect(checkShortcut.run(["-n", "a.nimbo.ts", "b.nimbo.ts"], io)).rejects.toThrow(
      InvalidArguments,
    );
    await expect(checkShortcut.run(["a.nimbo.ts", "b.nimbo.ts"], io)).rejects.toThrow(
      InvalidArguments,
    );
    await expect(errorsShortcut.run(["-n", "a.nimbo.ts", "b.nimbo.ts"], io)).rejects.toThrow(
      InvalidArguments,
    );
    await expect(errorsShortcut.run(["a.nimbo.ts", "b.nimbo.ts"], io)).rejects.toThrow(
      InvalidArguments,
    );
  });
});
