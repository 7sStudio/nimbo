<!-- display.mermaid: renders text/vnd.mermaid diagrams into themed SVGs via Pele (lazy-loaded per diagram type). -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";

import type { ViewInput } from "../model/output.js";

const props = defineProps<{ readonly output: ViewInput }>();

const host = ref<HTMLElement | null>(null);
const errorText = ref<string | null>(null);
const rendered = ref(false);

const source = computed(() => (props.output.kind === "display" ? props.output.data : ""));

const peleStyle: Readonly<Record<string, string>> = {
  "--pele-bg": "var(--nimbo-bg)",
  "--pele-fg": "var(--nimbo-fg)",
  "--pele-muted": "var(--nimbo-muted)",
  "--pele-line": "var(--nimbo-fg-2)",
  "--pele-surface": "var(--nimbo-surface-2)",
  "--pele-surface-alt": "var(--nimbo-surface-3)",
  "--pele-border": "var(--nimbo-border-2)",
  "--pele-accent": "var(--nimbo-client)",
  "--pele-font": "var(--nimbo-font)",
  "--pele-font-mono": "var(--nimbo-mono)",
  "--pele-radius": "var(--nimbo-radius-control)",
};

let seq = 0;

async function draw(text: string, el: HTMLElement | null): Promise<void> {
  if (el === null) return;
  const run = ++seq;
  errorText.value = null;
  rendered.value = false;
  if (text.trim() === "") {
    el.replaceChildren();
    return;
  }
  try {
    const { renderAsync } = await import("pele/lazy");
    const { svg } = await renderAsync(text);
    if (run !== seq) return;
    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = parsed.documentElement;
    if (root.tagName.toLowerCase() === "svg") {
      el.replaceChildren(document.importNode(root, true));
      rendered.value = true;
    } else {
      errorText.value = "Invalid SVG returned by Mermaid renderer.";
    }
  } catch (error) {
    if (run !== seq) return;
    el.replaceChildren();
    errorText.value = error instanceof Error ? error.message : String(error);
  }
}

watch(
  [source, host],
  ([text, el]) => {
    void draw(text, el);
  },
  { immediate: true },
);
</script>

<template>
  <div
    data-part="mermaid"
    :data-rendered="rendered ? '' : undefined"
    :style="peleStyle"
    class="ov:mx-2 ov:my-1 ov:overflow-x-auto"
  >
    <div ref="host" class="ov:inline-block ov:max-inline-full" />
    <div v-if="errorText !== null" class="ov:text-small ov:text-err">
      <p class="ov:m-0 ov:font-medium">Mermaid render error: {{ errorText }}</p>
      <pre class="ov:m-0 ov:mbs-1 ov:overflow-x-auto ov:font-mono ov:text-value ov:text-fg-2">{{
        source
      }}</pre>
    </div>
  </div>
</template>
