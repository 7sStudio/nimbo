// Markdown rendering for Agent chat replies: reuses the lazy DOMPurify-sanitized markdown renderer
// and converts cell IDs (c_xxxxxx) into clickable monospace pills for jumping directly to cells.
import { loadMarkdown } from "../editor/markdown.js";

const CELL_ID_RE = /\b(c_[0-9a-z]{6})\b/gu;
const BARE_CELL_ID_RE = /^\s*(c_[0-9a-z]{6})\s*$/u;
const TAG_RE = /^<(\/?)([a-z][a-z0-9]*)/iu;
const CLOSE_CODE_RE = /^<\/code\s*>$/iu;

const CELL_PILL_CLASS =
  "ui:inline-flex ui:cursor-pointer ui:items-center ui:rounded-control ui:border ui:border-border ui:bg-well ui:px-1 ui:font-mono ui:text-tiny ui:leading-ui ui:text-agent ui:align-baseline ui:hover:border-agent/60 ui:hover:bg-agent-soft";

const cellPill = (id: string): string =>
  `<button type="button" data-jump-cell="${id}" class="${CELL_PILL_CLASS}">${id}</button>`;

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/gu, (char) => `&#${String(char.charCodeAt(0))};`);

/** Replaces cell IDs in already-sanitized HTML with clickable jump buttons, leaving code blocks,
 * multi-token inline code, links, and HTML attributes untouched. */
export function linkCellIds(sanitizedHtml: string): string {
  const tokens = sanitizedHtml.match(/<[^>]+>|[^<]+/gu);
  if (tokens === null) return sanitizedHtml;

  const out: string[] = [];
  let preDepth = 0;
  let aDepth = 0;
  let buttonDepth = 0;
  let codeDepth = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined) continue;

    if (token.startsWith("<")) {
      const match = TAG_RE.exec(token);
      if (match !== null) {
        const closing = match[1] === "/";
        const tag = (match[2] ?? "").toLowerCase();

        if (tag === "code" && !closing && preDepth === 0 && aDepth === 0 && buttonDepth === 0) {
          const inner = tokens[i + 1];
          const close = tokens[i + 2];
          if (inner !== undefined && close !== undefined && CLOSE_CODE_RE.test(close)) {
            const bare = BARE_CELL_ID_RE.exec(inner);
            const id = bare?.[1];
            if (id !== undefined) {
              out.push(cellPill(id));
              i += 2;
              continue;
            }
          }
        }

        const delta = closing ? -1 : 1;
        if (tag === "pre") preDepth = Math.max(0, preDepth + delta);
        else if (tag === "a") aDepth = Math.max(0, aDepth + delta);
        else if (tag === "button") buttonDepth = Math.max(0, buttonDepth + delta);
        else if (tag === "code") codeDepth = Math.max(0, codeDepth + delta);
      }
      out.push(token);
      continue;
    }

    if (preDepth === 0 && aDepth === 0 && buttonDepth === 0 && codeDepth === 0) {
      out.push(token.replace(CELL_ID_RE, (_, id: string) => cellPill(id)));
    } else {
      out.push(token);
    }
  }

  return out.join("");
}

/** Plain escaped fallback while the lazy markdown chunk is still loading. */
export function renderAgentFallback(source: string): string {
  return `<p>${linkCellIds(escapeHtml(source)).replace(/\n/gu, "<br>")}</p>`;
}

/** Loads the sanitized markdown renderer once and returns an HTML renderer with clickable cell pills. */
export async function loadAgentMarkdown(): Promise<(source: string) => string> {
  const render = await loadMarkdown();
  return (source: string) => linkCellIds(render(source));
}
