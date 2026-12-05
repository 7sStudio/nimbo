<!-- GearMenu: the gear at the foot of the activity bar, as VS Code's Manage menu: the command palette, Settings, Keyboard Shortcuts, the theme, and last the update's item, whose words follow its state (Check for Updates…, Download Update, Downloading… 42%, Installing…, Restart to Update, Update Refused). A dot marks the gear while an update is found, under way, ready or refused. Every item dispatches a command id. -->
<script setup lang="ts">
import { Settings } from "@lucide/vue";
import { DropdownMenuTrigger } from "reka-ui";
import Tip from "../primitives/tooltip/Tip.vue";
import { computed } from "vue";

import { useDispatcher } from "../commands/dispatch";
import { updateAction, useUpdateStore } from "../store/update";
import { keysFor } from "../keyboard/keymap";
import type { MenuItem } from "../overlays/menus";
import MenuItems from "../overlays/MenuItems.vue";
import DropdownMenu from "../primitives/dropdown-menu/DropdownMenu.vue";
import DropdownMenuContent from "../primitives/dropdown-menu/DropdownMenuContent.vue";

const props = defineProps<{
  /** The current ui.theme choice. */
  theme: string;
  mac: boolean;
}>();
const emit = defineEmits<{ command: [id: string, args?: Record<string, unknown>] }>();
const dispatcher = useDispatcher();
const update = useUpdateStore();
const action = computed(() => updateAction(update.status));
/** Something to see in the update's item: found, under way or ready. */
const marked = computed(() => {
  const state = update.status?.update;
  if (state?.state === "failed") return state.refused === true;
  return ["available", "downloading", "installing", "ready"].includes(state?.state ?? "");
});

type Item = Extract<MenuItem, { kind: "item" }>;
const entry = (label: string, command: string, args?: Record<string, unknown>): Item => {
  const keys = keysFor(command, args);
  return { kind: "item", label, command, ...(args ? { args } : {}), ...(keys ? { keys } : {}) };
};
const items = computed<readonly MenuItem[]>(() => [
  entry("Command Palette", "ui.palette.open"),
  { kind: "separator" },
  entry("Settings", "ui.settings.open"),
  entry("Keyboard Shortcuts", "ui.shortcuts.open"),
  {
    kind: "sub",
    label: "Theme",
    items: (["system", "light", "dark"] as const).map((theme) => ({
      ...entry(theme.charAt(0).toUpperCase() + theme.slice(1), "ui.theme.set", { theme }),
      ...(props.theme === theme ? { current: true } : {}),
    })),
  },
  ...(action.value === null
    ? []
    : [{ kind: "separator" } as const, entry(action.value.label, "ui.update.next")]),
]);
const available = (item: Item) => dispatcher.available(item.command, item.args);
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <Tip :label="marked && action !== null ? `Manage: ${action.label}` : 'Manage'" side="right">
        <button
          type="button"
          data-rail="settings"
          aria-label="Manage"
          class="ui:relative ui:inline-flex ui:shrink-0 ui:cursor-pointer ui:items-center ui:justify-center ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:p-0 ui:text-muted ui:block-9 ui:inline-9 ui:hover:bg-well ui:hover:text-fg ui:aria-expanded:bg-well ui:aria-expanded:text-fg ui:aria-pressed:text-fg"
        >
          <Settings class="ui:block-4.5 ui:inline-4.5" aria-hidden="true" />
          <span
            v-if="marked"
            data-testid="update-badge"
            aria-hidden="true"
            class="ui:absolute ui:end-1.5 ui:inset-bs-1.5 ui:rounded-[50%] ui:bg-accent ui:block-1.75 ui:inline-1.75"
          />
        </button>
      </Tip>
    </DropdownMenuTrigger>
    <DropdownMenuContent data-overlay="menu" side="right" align="end" class="ui:min-inline-[14rem]">
      <MenuItems
        :items="items"
        :mac="props.mac"
        overlay="menu"
        :available="available"
        @choose="(item) => emit('command', item.command, item.args)"
      />
    </DropdownMenuContent>
  </DropdownMenu>
</template>
