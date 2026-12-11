import { describe, expect, it } from "vitest";

import { linkCellIds, renderAgentFallback } from "./agentMarkdown.js";

describe("agentMarkdown", () => {
  it("converts inline code and bare cell IDs into clickable jump buttons", () => {
    const html = linkCellIds("<p>Created <code>c_ab12cd</code> and updated c_0099zz.</p>");
    expect(html).toContain('data-jump-cell="c_ab12cd"');
    expect(html).toContain('data-jump-cell="c_0099zz"');
    expect(html).not.toContain("<code>c_ab12cd</code>");
  });

  it("leaves fenced code blocks, multi-token inline code, links, and attributes untouched", () => {
    const html = linkCellIds(
      '<pre><code>const id = "c_ab12cd";</code></pre><p><code>cell("c_112233")</code> <a href="https://example.com/c_445566">c_445566</a></p>',
    );
    expect(html).not.toContain("data-jump-cell");
  });

  it("ignores malformed or overly long IDs", () => {
    const html = linkCellIds("<p>c_ab12cde foo_c_ab12cd c_AB12CD</p>");
    expect(html).not.toContain("data-jump-cell");
  });

  it("escapes HTML in the fallback renderer while keeping cell pills", () => {
    const html = renderAgentFallback("<script>alert(1)</script> in c_ab12cd");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&#60;script&#62;");
    expect(html).toContain('data-jump-cell="c_ab12cd"');
  });
});
