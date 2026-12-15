// Token-boundary matching for daemonProcess.matchesWorkspaceArg.
import { describe, expect, it } from "vitest";

import { matchesWorkspaceArg } from "./daemonProcess.js";

describe("matchesWorkspaceArg", () => {
  it("matches exact --workspace <folder> tokens at end-of-line or followed by whitespace", () => {
    expect(matchesWorkspaceArg("node dist/main.js --workspace /app", "/app")).toBe(true);
    expect(matchesWorkspaceArg("node dist/main.js --workspace /app --port 4321", "/app")).toBe(
      true,
    );
    expect(matchesWorkspaceArg("--workspace /app --port 4321", "/app")).toBe(true);
    expect(
      matchesWorkspaceArg("node main.js --workspace /my app/dir --port 1", "/my app/dir"),
    ).toBe(true);
    expect(matchesWorkspaceArg("node main.js --workspace /app-v2 --workspace /app", "/app")).toBe(
      true,
    );
  });

  it("rejects prefix collisions like /app-v2 or /app/sub", () => {
    expect(matchesWorkspaceArg("node dist/main.js --workspace /app-v2", "/app")).toBe(false);
    expect(matchesWorkspaceArg("node dist/main.js --workspace /app/sub --port 1", "/app")).toBe(
      false,
    );
    expect(matchesWorkspaceArg("node dist/main.js foo--workspace /app", "/app")).toBe(false);
    expect(matchesWorkspaceArg("node dist/main.js --other /app", "/app")).toBe(false);
  });
});
