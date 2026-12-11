<!-- display.http: inspects an HTTP response (status badge, method, URL, timing, collapsible headers, formatted JSON/text body). -->
<script setup lang="ts">
import { computed, ref } from "vue";

import type { ViewInput } from "../model/output.js";

const props = defineProps<{ readonly output: ViewInput }>();

type HttpCard = {
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly statusText: string;
  readonly durationMs: number | undefined;
  readonly headers: readonly (readonly [string, string])[];
  readonly bodyKind: "json" | "text";
  readonly bodyText: string;
};

const showHeaders = ref(false);

const card = computed((): HttpCard | null => {
  if (props.output.kind !== "display") return null;
  try {
    const parsed: unknown = JSON.parse(props.output.data);
    if (parsed === null || typeof parsed !== "object") return null;
    const get = (key: string): unknown => Reflect.get(parsed, key);
    const rawHeaders = get("headers");
    const headers: (readonly [string, string])[] =
      rawHeaders !== null && typeof rawHeaders === "object"
        ? Object.entries(rawHeaders).map(
            ([k, v]) => [k, typeof v === "string" ? v : String(v)] as const,
          )
        : [];
    const bodyKind = get("bodyKind") === "json" ? "json" : "text";
    const body = get("body");
    const bodyText =
      bodyKind === "json" ? JSON.stringify(body, null, 2) : typeof body === "string" ? body : "";
    const ms = get("durationMs");
    const rawMethod = get("method");
    const rawUrl = get("url");
    const rawStatus = get("status");
    const rawStatusText = get("statusText");
    return {
      method: (typeof rawMethod === "string" ? rawMethod : "GET").toUpperCase(),
      url: typeof rawUrl === "string" ? rawUrl : "",
      status: typeof rawStatus === "number" ? rawStatus : 200,
      statusText: typeof rawStatusText === "string" ? rawStatusText : "",
      durationMs: typeof ms === "number" ? ms : undefined,
      headers,
      bodyKind,
      bodyText,
    };
  } catch {
    return null;
  }
});

const statusTone = computed(() => {
  const status = card.value?.status ?? 200;
  if (status >= 500) return "ov:bg-err-soft ov:text-err";
  if (status >= 400) return "ov:bg-warn-soft ov:text-warn";
  if (status >= 300) return "ov:bg-client-soft ov:text-client";
  return "ov:bg-ok-soft ov:text-ok";
});
</script>

<template>
  <div
    v-if="card !== null"
    data-part="http"
    class="ov:mx-2 ov:my-1 ov:flex ov:flex-col ov:gap-1.5 ov:rounded-box ov:border ov:border-border ov:bg-surface ov:p-2"
  >
    <div class="ov:flex ov:flex-wrap ov:items-center ov:gap-2 ov:font-mono ov:text-small">
      <span
        data-part="http-status"
        :class="['ov:rounded-pill ov:px-1.5 ov:py-0.5 ov:font-semibold', statusTone]"
      >
        {{ card.status }} {{ card.statusText }}
      </span>
      <span class="ov:font-semibold ov:text-fg">{{ card.method }}</span>
      <span v-if="card.url !== ''" class="ov:min-inline-0 ov:flex-1 ov:truncate ov:text-fg-2">{{
        card.url
      }}</span>
      <span v-if="card.durationMs !== undefined" class="ov:text-muted"
        >{{ Math.round(card.durationMs) }} ms</span
      >
      <button
        v-if="card.headers.length > 0"
        type="button"
        data-part="http-headers-toggle"
        class="ov:cursor-pointer ov:rounded-box ov:border ov:border-border ov:bg-surface-2 ov:px-1.5 ov:py-0.5 ov:font-sans ov:text-meta ov:text-fg-2 ov:hover:text-fg"
        @click="showHeaders = !showHeaders"
      >
        {{ showHeaders ? "Hide" : "Headers" }} ({{ card.headers.length }})
      </button>
    </div>
    <dl
      v-if="showHeaders && card.headers.length > 0"
      data-part="http-headers"
      class="ov:m-0 ov:grid ov:grid-cols-[auto_minmax(0,1fr)] ov:gap-x-3 ov:gap-y-0.5 ov:border-bs ov:border-border ov:pbs-1.5 ov:font-mono ov:text-meta"
    >
      <template v-for="[name, value] in card.headers" :key="name">
        <dt class="ov:font-medium ov:text-fg-2">{{ name }}</dt>
        <dd class="ov:m-0 ov:break-all ov:text-fg">{{ value }}</dd>
      </template>
    </dl>
    <pre
      v-if="card.bodyText !== ''"
      data-part="http-body"
      class="ov:m-0 ov:max-block-64 ov:overflow-auto ov:border-bs ov:border-border ov:pbs-1.5 ov:font-mono ov:text-value ov:leading-code ov:whitespace-pre ov:text-fg"
      >{{ card.bodyText }}</pre>
  </div>
</template>
