// Tests first-class TSX/JSX support in client cells: automatic react/jsx-runtime import rewriting,
// intrinsic tag preservation, cross-cell component scope resolution, and fragments.
import { describe, expect, it } from "vitest";

import { analyze } from "./analyze.js";
import { transform } from "./transform.js";

describe("TSX / JSX transform", () => {
  it("compiles JSX with automatic runtime inside the async cell wrapper", () => {
    const source = `
function App({ title }: { title: string }) {
  return <section className="card"><h1>{title}</h1><Badge text={label} /></section>;
}
const el = <App title="Nimbo" />;
`;
    const result = transform(source, { filename: "jsnb:///demo.nimbo.ts/c_000001.ts", jsx: true });
    expect(result.analysis.defines).toEqual(["App", "el"]);
    expect(result.analysis.uses).toEqual(["Badge", "label"]);
    expect(result.analysis.imports).toEqual(["react/jsx-runtime"]);
    expect(result.code).toContain('await __scope.__import("react/jsx-runtime")');
    expect(result.code).toContain('"section"');
    expect(result.code).toContain("__scope.Badge");
    expect(result.code).toContain("__scope.label");
    expect(result.code).toContain("__scope.App");
    expect(result.code).not.toMatch(/^\s*import\s+/mu);
  });

  it("supports JSX fragments and does not treat intrinsic tags as free variables", () => {
    const source = "const node = <><div>ok</div><span /></>;";
    const analysis = analyze(source, { jsx: true });
    expect(analysis.defines).toEqual(["node"]);
    expect(analysis.uses).toEqual([]);
    expect(analysis.imports).toEqual(["react/jsx-runtime"]);
  });

  it("does not inject react/jsx-runtime when a client cell uses no JSX", () => {
    const source = "const n: number = 42;\nn + 1;";
    const result = transform(source, { filename: "jsnb:///demo.nimbo.ts/c_000002.ts", jsx: true });
    expect(result.analysis.imports).toEqual([]);
    expect(result.code).not.toContain("react/jsx-runtime");
  });
});
