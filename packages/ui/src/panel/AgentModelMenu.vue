<!-- AgentModelMenu: the model that answers, with its effort and the provider it comes from one step away. -->
<script setup lang="ts">
import type { AgentProviderId } from "@jsnb/core";
import { Check, ChevronDown } from "@lucide/vue";
import { DropdownMenuPortal, DropdownMenuRadioGroup, DropdownMenuTrigger } from "reka-ui";
import { computed, ref } from "vue";

import DropdownMenu from "../primitives/dropdown-menu/DropdownMenu.vue";
import DropdownMenuContent from "../primitives/dropdown-menu/DropdownMenuContent.vue";
import DropdownMenuRadioItem from "../primitives/dropdown-menu/DropdownMenuRadioItem.vue";
import DropdownMenuSeparator from "../primitives/dropdown-menu/DropdownMenuSeparator.vue";
import DropdownMenuSub from "../primitives/dropdown-menu/DropdownMenuSub.vue";
import DropdownMenuSubContent from "../primitives/dropdown-menu/DropdownMenuSubContent.vue";
import DropdownMenuSubTrigger from "../primitives/dropdown-menu/DropdownMenuSubTrigger.vue";
import { overlayHost } from "../primitives/overlay";
import ProviderIcon from "./ProviderIcon.vue";
import { composerTrigger } from "./rows";

type Option = { readonly id: string; readonly label: string };

const props = defineProps<{
  providers: readonly { readonly id: AgentProviderId; readonly name: string }[];
  provider: AgentProviderId | null;
  models: readonly Option[];
  model: string | null;
  defaultModelLabel: string;
  efforts: readonly string[];
  effort: string | null;
  formatEffort: (level: string) => string;
  disabled?: boolean;
}>();
const emit = defineEmits<{
  "update:provider": [provider: AgentProviderId];
  "update:model": [model: string | null];
  "update:effort": [effort: string];
}>();

const open = ref(false);
defineExpose({
  openMenu: () => {
    open.value = true;
  },
});

const providerName = computed(
  () => props.providers.find((each) => each.id === props.provider)?.name ?? "No provider",
);
const label = computed(() =>
  props.model === null
    ? providerName.value
    : (props.models.find((each) => each.id === props.model)?.label ?? props.model),
);
/** Beside the provider's own mark, "Claude Opus" is "Opus" and "Claude Code" is "Claude". */
const shortLabel = computed(() =>
  props.model === null
    ? label.value.replace(/ (?:Code|CLI)$/u, "")
    : label.value.replace(/^(?:Claude|Gemini) (?=\S)/u, ""),
);
const options = computed<readonly Option[]>(() => [
  { id: "", label: props.defaultModelLabel },
  ...props.models,
]);

const pickModel = (value: unknown) => {
  if (typeof value === "string") emit("update:model", value === "" ? null : value);
};
const pickEffort = (value: unknown) => {
  if (typeof value === "string") emit("update:effort", value);
};
const pickProvider = (value: unknown) => {
  const found = props.providers.find((each) => each.id === value);
  if (found !== undefined) emit("update:provider", found.id);
};
</script>

<template>
  <DropdownMenu v-model:open="open">
    <DropdownMenuTrigger as-child>
      <button
        type="button"
        data-part="agent-model-trigger"
        :data-provider="props.provider ?? undefined"
        :data-model="props.model ?? ''"
        :data-effort="props.effort ?? undefined"
        :disabled="props.disabled"
        :aria-label="`Model: ${label}`"
        :class="[composerTrigger, 'ui:min-inline-0']"
      >
        <ProviderIcon
          v-if="props.provider !== null"
          :provider="props.provider"
          class="ui:shrink-0 ui:block-3 ui:inline-3"
        />
        <span class="ui:truncate">{{ shortLabel }}</span>
        <ChevronDown
          class="ui:shrink-0 ui:opacity-60 ui:block-2.5 ui:inline-2.5"
          aria-hidden="true"
        />
      </button>
    </DropdownMenuTrigger>

    <DropdownMenuContent
      side="top"
      align="start"
      data-overlay="menu"
      data-part="agent-model-popover"
      class="ui:max-inline-72 ui:min-inline-52"
    >
      <DropdownMenuRadioGroup
        :model-value="props.model ?? ''"
        class="ui:overflow-y-auto ui:max-block-64"
        @update:model-value="pickModel"
      >
        <DropdownMenuRadioItem
          v-for="each in options"
          :key="each.id"
          :value="each.id"
          :data-part="`agent-model-option-${each.id === '' ? 'default' : each.id}`"
        >
          <template #indicator-icon>
            <Check class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </template>
          <span class="ui:truncate">{{ each.label }}</span>
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>

      <DropdownMenuSeparator v-if="props.efforts.length > 0 || props.providers.length > 1" />

      <DropdownMenuSub v-if="props.efforts.length > 0">
        <DropdownMenuSubTrigger data-part="agent-effort-subtrigger" class="ui:ps-8">
          Effort
          <span class="ui:ms-auto ui:ps-4 ui:text-tiny ui:text-muted">
            {{ props.effort === null ? "" : props.formatEffort(props.effort) }}
          </span>
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal :to="overlayHost">
          <DropdownMenuSubContent data-overlay="menu" data-part="agent-effort-submenu">
            <DropdownMenuRadioGroup
              :model-value="props.effort ?? ''"
              @update:model-value="pickEffort"
            >
              <DropdownMenuRadioItem
                v-for="level in props.efforts"
                :key="level"
                :value="level"
                :data-part="`agent-effort-option-${level}`"
              >
                <template #indicator-icon>
                  <Check class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
                </template>
                {{ props.formatEffort(level) }}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>

      <DropdownMenuSub v-if="props.providers.length > 1">
        <DropdownMenuSubTrigger data-part="agent-provider-subtrigger" class="ui:ps-8">
          Provider
          <span class="ui:ms-auto ui:truncate ui:ps-4 ui:text-tiny ui:text-muted">
            {{ providerName }}
          </span>
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal :to="overlayHost">
          <DropdownMenuSubContent data-overlay="menu" data-part="agent-provider-submenu">
            <DropdownMenuRadioGroup
              :model-value="props.provider ?? ''"
              @update:model-value="pickProvider"
            >
              <DropdownMenuRadioItem
                v-for="each in props.providers"
                :key="each.id"
                :value="each.id"
                :data-part="`agent-provider-option-${each.id}`"
              >
                <template #indicator-icon>
                  <Check class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
                </template>
                <ProviderIcon
                  :provider="each.id"
                  class="ui:shrink-0 ui:text-muted ui:block-3.5 ui:inline-3.5"
                />
                {{ each.name }}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
