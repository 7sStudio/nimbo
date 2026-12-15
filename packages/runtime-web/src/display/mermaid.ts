// Client display.mermaid(source): renders Mermaid diagrams as themed SVGs via Pele (lazy-loaded on demand).
import { renderAsync } from "pele/lazy";

const peleTheme: Readonly<Record<string, string>> = {
  "--pele-bg": "var(--nimbo-code)",
  "--pele-fg": "var(--nimbo-fg)",
  "--pele-muted": "var(--nimbo-muted)",
  "--pele-line": "var(--nimbo-fg-2)",
  "--pele-surface": "var(--nimbo-head)",
  "--pele-surface-alt": "var(--nimbo-well)",
  "--pele-border": "var(--nimbo-grip)",
  "--pele-accent": "var(--nimbo-client)",
  "--pele-font": "var(--nimbo-font)",
  "--pele-font-mono": "var(--nimbo-mono)",
  "--pele-radius": "var(--nimbo-radius-control)",
};

function applyTheme(el: HTMLElement): void {
  for (const [key, value] of Object.entries(peleTheme)) el.style.setProperty(key, value);
}

export type MermaidHooks = {
  readonly trackRender?: (promise: Promise<unknown>) => void;
  readonly isStale?: () => boolean;
};

/** Appends a Mermaid diagram container to `parent` and populates it via Pele. */
export function createMermaid(
  parent: HTMLElement,
  source: string,
  hooks: MermaidHooks = {},
): HTMLElement {
  const host = document.createElement("div");
  host.dataset.part = "mermaid";
  host.style.overflowX = "auto";
  host.style.paddingBlock = "0.25rem";
  applyTheme(host);
  const text = source;
  parent.append(host);

  const rendered = renderAsync(text)
    .then(({ svg }) => {
      if (hooks.isStale?.() === true) return;
      const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
      const root = parsed.documentElement;
      if (root.tagName.toLowerCase() === "svg") {
        host.replaceChildren(document.importNode(root, true));
      }
    })
    .catch((error: unknown) => {
      if (hooks.isStale?.() === true) return;
      const pre = document.createElement("pre");
      pre.textContent = `${error instanceof Error ? error.message : String(error)}\n\n${text}`;
      host.replaceChildren(pre);
    });
  hooks.trackRender?.(rendered);

  return host;
}
