<!-- Toast: one notice in the stack, a status (its title and text), an optional action (Undo ⌘Z), an optional second answer (Later) and a close; Reka's ToastRoot on our tokens. Reka closes every toast on any Escape in the page (closing a menu too): a sticky one goes only by its own buttons or its close. Reka announces the toast once, its title, text and the action's alt text, through a live region of its own: the status here is aria-live="off", so a screen reader does not hear it twice. -->
<script setup lang="ts">
import { X } from "@lucide/vue";
import { ToastAction, ToastClose, ToastDescription, ToastRoot, ToastTitle } from "reka-ui";
import type { Component } from "vue";

const props = defineProps<{
  title: string;
  description?: string;
  /** The action's label, the words a screen reader hears for it (Reka's altText) and the icon before the label. */
  action?: { readonly label: string; readonly alt: string; readonly icon?: Component };
  /** A second answer's label (Later), after the action. */
  secondary?: string;
  /** Stays until one of its own buttons or its close answers it. */
  sticky?: boolean;
}>();
const open = defineModel<boolean>("open", { default: true });
// Reka hears Escape on the whole window: the key is left alone (a menu closing on it still sees it) and a sticky toast
// ignores the close it causes
let escaped = false;
function setOpen(value: boolean): void {
  const fromEscape = escaped;
  escaped = false;
  if (!value && fromEscape && props.sticky) return;
  open.value = value;
}
function heardEscape(): void {
  escaped = true;
}
defineEmits<{ act: []; second: [] }>();
</script>

<template>
  <ToastRoot
    :open="open"
    data-slot="toast"
    class="ui:flex ui:items-center ui:gap-3 ui:rounded-card ui:border ui:border-border-2 ui:bg-bg ui:py-2.5 ui:ps-3.5 ui:pe-2 ui:text-ui ui:text-fg ui:shadow-pop ui:motion-safe:data-[state=open]:animate-enter"
    @update:open="setOpen"
    @escape-key-down="heardEscape"
  >
    <div
      role="status"
      aria-live="off"
      class="ui:flex ui:flex-1 ui:flex-col ui:gap-0.5 ui:min-inline-0"
    >
      <ToastTitle class="ui:font-medium">{{ props.title }}</ToastTitle>
      <ToastDescription v-if="props.description" class="ui:text-meta ui:text-muted">
        {{ props.description }}
      </ToastDescription>
    </div>
    <ToastAction v-if="props.action" :alt-text="props.action.alt" as-child>
      <button
        type="button"
        class="ui:inline-flex ui:cursor-pointer ui:items-center ui:gap-1.5 ui:rounded-control ui:border ui:border-border-2 ui:bg-surface ui:px-2 ui:text-small ui:font-medium ui:block-6 ui:hover:bg-surface-2"
        @click="$emit('act')"
      >
        <component
          :is="props.action.icon"
          v-if="props.action.icon"
          class="ui:block-3 ui:inline-3"
          aria-hidden="true"
        />
        {{ props.action.label }}
      </button>
    </ToastAction>
    <button
      v-if="props.secondary"
      type="button"
      class="ui:cursor-pointer ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:px-2 ui:text-small ui:font-medium ui:text-muted ui:block-6 ui:hover:bg-surface-2 ui:hover:text-fg"
      @click="$emit('second')"
    >
      {{ props.secondary }}
    </button>
    <ToastClose
      aria-label="Dismiss"
      class="ui:inline-flex ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:p-0 ui:text-muted ui:block-6 ui:inline-6 ui:hover:bg-surface-2 ui:hover:text-fg"
    >
      <X class="ui:block-3.5 ui:inline-3.5" />
    </ToastClose>
  </ToastRoot>
</template>
