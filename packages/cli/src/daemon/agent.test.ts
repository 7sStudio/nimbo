// Tests who the CLI says it calls for: the flag over NIMBO_AGENT over a known agent's environment, an empty one as
// none, the flag taken out of the arguments, and the words status and doctor say it with.
import { describe, expect, it } from "vitest";

import { agentMarkers, declarationText, declaredAgent, takeAgentFlag } from "./agent.js";

describe("declaredAgent", () => {
  it("is no one at a terminal with nothing set", () => {
    expect(declaredAgent(undefined, { PATH: "/usr/bin", TERM: "xterm" })).toEqual({
      agent: undefined,
      from: null,
    });
  });

  it.each(agentMarkers)("names the agent whose environment sets $variable", (marker) => {
    const env = { [marker.variable]: marker.value ?? "1" };
    expect(declaredAgent(undefined, env)).toEqual({ agent: marker.name, from: marker.variable });
  });

  it("does not take a marker's variable set to another value, or empty", () => {
    const valued = agentMarkers.filter((marker) => marker.value !== undefined);
    for (const marker of valued) {
      expect(declaredAgent(undefined, { [marker.variable]: "0" }).agent).toBeUndefined();
    }
    for (const marker of agentMarkers) {
      expect(declaredAgent(undefined, { [marker.variable]: "" }).agent).toBeUndefined();
    }
  });

  it("takes the more precise marker when two are set", () => {
    expect(declaredAgent(undefined, { KILO_PID: "42", OPENCODE: "1" }).agent).toBe("kilo-code");
    expect(declaredAgent(undefined, { CLAUDECODE: "1", AGENT: "amp" }).agent).toBe("amp");
    expect(declaredAgent(undefined, { AGENT: "goose" }).agent).toBeUndefined();
  });

  it("takes NIMBO_AGENT over a detected agent, and the flag over both", () => {
    const env = { CLAUDECODE: "1", NIMBO_AGENT: "reviewer" };
    expect(declaredAgent(undefined, env)).toEqual({ agent: "reviewer", from: "NIMBO_AGENT" });
    expect(declaredAgent("codex", env)).toEqual({ agent: "codex", from: "--agent" });
  });

  it("declares no one for an empty flag or variable, even in an agent's environment", () => {
    expect(declaredAgent("", { CLAUDECODE: "1" })).toEqual({ agent: undefined, from: "--agent" });
    expect(declaredAgent(undefined, { CLAUDECODE: "1", NIMBO_AGENT: " " })).toEqual({
      agent: undefined,
      from: "NIMBO_AGENT",
    });
  });

  it("makes the name one short line", () => {
    expect(declaredAgent(`a\nb\u001b ${"x".repeat(100)}`, {}).agent).toBe(`a b ${"x".repeat(60)}`);
  });
});

describe("takeAgentFlag", () => {
  it("takes --agent <name> and --agent=<name> wherever they stand, the last one winning", () => {
    expect(takeAgentFlag(["ls", "--agent", "codex", "-n", "a.jsnb"])).toEqual({
      argv: ["ls", "-n", "a.jsnb"],
      agent: "codex",
    });
    expect(takeAgentFlag(["--agent=a", "cell", "add", "--agent=b"])).toEqual({
      argv: ["cell", "add"],
      agent: "b",
    });
    expect(takeAgentFlag(["ls", "--agent="])).toEqual({ argv: ["ls"], agent: "" });
  });

  it("leaves the arguments as they are without it, and after --", () => {
    expect(takeAgentFlag(["run", "c_1"])).toEqual({ argv: ["run", "c_1"] });
    expect(takeAgentFlag(["cell", "add", "--", "--agent", "x"])).toEqual({
      argv: ["cell", "add", "--", "--agent", "x"],
    });
  });

  it("leaves nimbo mcp's own --agent alone", () => {
    const argv = ["mcp", "install", "--agent", "claude-code"];
    expect(takeAgentFlag(argv)).toEqual({ argv });
  });

  it("refuses --agent with no name after it", () => {
    expect(() => takeAgentFlag(["ls", "--agent"])).toThrow(/--agent takes the agent's name/u);
    expect(() => takeAgentFlag(["ls", "--agent", "--json"])).toThrow(/InvalidArguments|--agent/u);
  });
});

describe("declarationText", () => {
  it("says who and why", () => {
    expect(declarationText({ agent: undefined, from: null })).toBe("you, no agent named");
    expect(declarationText({ agent: undefined, from: "NIMBO_AGENT" })).toBe(
      "you, no agent named (from NIMBO_AGENT)",
    );
    expect(declarationText({ agent: "claude-code", from: "CLAUDECODE" })).toBe(
      "agent claude-code (from CLAUDECODE)",
    );
  });
});
