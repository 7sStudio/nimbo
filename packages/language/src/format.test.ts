import { describe, expect, it } from "vitest";

import { formatCode } from "./format.js";

describe("formatCode", () => {
  it("formats messy TypeScript and TSX cleanly with configurable tabSize", () => {
    const messy = "function add(a:number,b:number){const sum=a+b;return sum;}";
    const formatted = formatCode(messy, 2);
    expect(formatted).toContain("function add(a: number, b: number) {");
    expect(formatted).toContain("const sum = a + b;");
  });

  it("formats TSX elements without breaking JSX syntax", () => {
    const jsx = "const App=()=><div className='ok'>{1+2}</div>;";
    const formatted = formatCode(jsx, 2);
    expect(formatted).toContain("const App = () => <div className='ok'>{1 + 2}</div>;");
  });

  it("leaves syntactically broken code untouched", () => {
    const broken = "const x = (1 + ";
    expect(formatCode(broken, 2)).toBe(broken);
  });
});
