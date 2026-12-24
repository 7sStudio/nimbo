<!-- SecretsSection: the secrets of the workspace's .env, never their values, each as code reads it (env.NAME) with its flags as small badges (Live or Held back, Public, Shown, Pending), its note where the section is wide enough (else in the name's tooltip), and which cells read it; the info icon shows how server and client cells read one. Copy as Code and Edit, and Accept on a row with pending flags (a .nimbo/secrets.json nobody accepted, from a clone), show over the row's end while it is hovered or holds the keyboard's focus. Add and Edit open one form: the name (fixed when editing), the value as a password field never echoed and cleared once saved (left empty when editing, it stays as it is), Live, Public and Show in outputs, and a note; Remove in it asks once more. What of .nimbo/secrets.json could not be read is said above the list. secrets.list on open, since an agent may have changed one. -->
<script setup lang="ts">
import type { SecretInfo } from "@jsnb/core";
import { isLiveKey, secretNamePattern, secretNoteMax } from "@jsnb/core";
import { Check, Copy, Info, Pencil, Plus, TriangleAlert } from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";

import { runsOff } from "../app/useShell";
import { useDispatcher } from "../commands/dispatch";
import Button from "../primitives/button/Button.vue";
import IconButton from "../primitives/icon-button/IconButton.vue";
import Kbd from "../primitives/kbd/Kbd.vue";
import TextInput from "../primitives/text-input/TextInput.vue";
import Tip from "../primitives/tooltip/Tip.vue";
import Tooltip from "../primitives/tooltip/Tooltip.vue";
import TooltipContent from "../primitives/tooltip/TooltipContent.vue";
import TooltipTrigger from "../primitives/tooltip/TooltipTrigger.vue";
import { copyText } from "../store/clipboard";
import { useNotebookStore } from "../store/notebook";
import { useSettingsStore } from "../store/settings";
import { useUiStore } from "../store/ui";
import type { SecretFlagChange } from "../store/workspace";
import { useWorkspaceStore } from "../store/workspace";
import { note, rowAction, rowEnd } from "./rows";
import { readersOf } from "./secretUses";
import { envExpression, publicEnvName, usage } from "./usage";
import { whenStarted } from "./whenStarted";

const dispatcher = useDispatcher();
const settings = useSettingsStore();
/** secrets.publicNames now: the names a client cell reads without a public flag. */
const publicNames = computed((): readonly string[] => {
  const names = settings.valueOf("secrets.publicNames");
  return Array.isArray(names) ? names.filter((name) => typeof name === "string") : [];
});
const workspace = useWorkspaceStore();
const notebook = useNotebookStore();
const ui = useUiStore();
const copy = (name: string) => void copyText(ui, envExpression(name), "the code");
const uses = (name: string) => {
  const cells = readersOf(notebook.cellsInOrder, name);
  if (cells.length === 0) return "unused";
  return `${cells.length === 1 ? "cell" : "cells"} ${cells.join(", ")}`;
};

const usageAt = (line: string) => (line.includes("  //") ? line.indexOf("  //") : line.length);
const codeOf = (line: string) => line.slice(0, usageAt(line));
const commentOf = (line: string) => line.slice(usageAt(line));

type Badge = { readonly text: string; readonly tone: string; readonly tip: string };
const warnTone = "ui:text-warn-text ui:bg-warn-soft";
/** The flags of a row, in words a badge holds. */
function badgesOf(secret: SecretInfo): readonly Badge[] {
  const liveWhy = secret.livePrefix ? "sk_live_ or rk_live_ value" : "Flagged live";
  return [
    ...(secret.heldBack
      ? [{ text: "Held back", tone: warnTone, tip: `${liveWhy}; cells read it as unset` }]
      : secret.live
        ? [{ text: "Live", tone: warnTone, tip: `${liveWhy}; passed (allowLiveKeys)` }]
        : []),
    ...(secret.public
      ? [
          {
            text: "Public",
            tone: "ui:text-client-text ui:bg-client-soft",
            tip: secret.client
              ? "Client cells read it"
              : "Kept from client cells: it looks like a key",
          },
        ]
      : []),
    ...(secret.show
      ? [
          {
            text: "Shown",
            tone: "ui:text-accent-text ui:bg-accent-soft",
            tip: "As it is in outputs here",
          },
        ]
      : []),
    ...(secret.pending.length > 0
      ? [
          {
            text: "Pending",
            tone: "ui:text-accent-text ui:bg-accent-soft",
            tip: `${secret.pending.join(" and ")} from .nimbo/secrets.json, not applied: Accept`,
          },
        ]
      : []),
  ];
}
// a badge ends in an ellipsis once the name is down to its 6em, rather than pushing the uses past the row's end
const badge =
  "ui:ellipsis ui:min-inline-0 ui:rounded-small ui:px-1 ui:font-sans ui:text-[0.625rem] ui:leading-4 ui:font-medium";

const form = ref(false);
/** The secret the form edits, or null when it adds one. */
const editing = ref<SecretInfo | null>(null);
const name = ref("");
const value = ref("");
const live = ref(false);
const isPublic = ref(false);
const show = ref(false);
const noteText = ref("");
/** The flags the form opened with: only what changed is sent. */
let opened = { live: false, public: false, show: false, note: "" };
/** Public follows the public names while the name is typed, until the box is changed by hand. */
let publicTouched = false;
const removing = ref(false);
const valid = computed(() => secretNamePattern.test(name.value));
/** A live prefix in the value typed, or in the value kept: live whatever the box says. */
const livePrefix = computed(() =>
  value.value === "" ? editing.value?.livePrefix === true : isLiveKey(value.value),
);
watch(name, (next) => {
  if (editing.value === null && !publicTouched)
    isPublic.value = publicEnvName(next, publicNames.value);
});
async function open(secret: SecretInfo | null = null): Promise<void> {
  form.value = true;
  removing.value = false;
  editing.value = secret;
  name.value = secret?.name ?? "";
  value.value = "";
  opened = {
    live: secret?.live === true && !secret.livePrefix,
    public: secret?.public ?? false,
    show: secret?.show ?? false,
    note: secret?.note ?? "",
  };
  live.value = opened.live;
  isPublic.value = opened.public;
  show.value = opened.show;
  noteText.value = opened.note;
  publicTouched = false;
  await nextTick();
  document.getElementById(secret === null ? "secret-name" : "secret-value")?.focus();
}
/** Nothing writes in a view-only or closed tab. */
const off = computed(() => runsOff(notebook));
/** The flags changed since the form opened. */
function changes(): SecretFlagChange {
  const flags: { live?: boolean; public?: boolean; show?: boolean; note?: string } = {};
  if (!livePrefix.value && live.value !== opened.live) flags.live = live.value;
  // a new secret's box starts at what the public names say of its name
  const publicBefore =
    editing.value === null ? publicEnvName(name.value, publicNames.value) : opened.public;
  if (isPublic.value !== publicBefore) flags.public = isPublic.value;
  if (show.value !== opened.show) flags.show = show.value;
  if (noteText.value.trim() !== opened.note) flags.note = noteText.value.trim();
  return flags;
}
function setLive(event: Event): void {
  if (event.target instanceof HTMLInputElement) live.value = event.target.checked;
}
const ready = computed(() => valid.value && (editing.value !== null || value.value !== ""));
/** Saves the value (when one was typed) with the flags changed, or the flags alone; the form closes and the value is
 * forgotten once the write went through, a refused one keeps the fields to correct. */
async function submit(): Promise<void> {
  if (!ready.value) return;
  const flags = changes();
  let done: unknown = {};
  if (value.value !== "")
    done = await dispatcher.request("ui.secrets.set", {
      name: name.value,
      value: value.value,
      ...flags,
    });
  else if (Object.keys(flags).length > 0)
    done = await dispatcher.request("ui.secrets.flag", { name: name.value, ...flags });
  if (done !== undefined) close();
}
async function remove(): Promise<void> {
  if (!removing.value) {
    removing.value = true;
    return;
  }
  if ((await dispatcher.request("ui.secrets.remove", { name: name.value })) !== undefined) close();
}
const accept = (secret: SecretInfo) =>
  dispatcher.request("ui.secrets.accept", { name: secret.name });
function close(): void {
  form.value = false;
  value.value = "";
  removing.value = false;
}
whenStarted(notebook, workspace.refreshSecrets);
const check =
  "ui:m-0 ui:shrink-0 ui:cursor-pointer ui:accent-fg ui:block-3.5 ui:inline-3.5 ui:disabled:cursor-default";
const checkLabel =
  "ui:flex ui:cursor-pointer ui:items-center ui:gap-1 ui:text-tiny ui:text-fg-2 ui:has-[:disabled]:cursor-default";
</script>

<template>
  <section
    aria-label="Secrets"
    data-section="secrets"
    class="ui:flex ui:flex-col ui:gap-1.5 ui:pbe-2 ui:min-inline-0"
  >
    <div class="ui:flex ui:items-center ui:gap-1.5 ui:px-1 ui:block-6.5 ui:min-inline-0">
      <span class="ui:text-tiny ui:font-medium ui:text-muted">In .env</span>
      <span
        data-part="count"
        class="ui:shrink-0 ui:rounded-[1em] ui:bg-well ui:px-1.5 ui:text-center ui:font-mono ui:text-[0.6875rem] ui:font-medium ui:text-fg-2 ui:min-inline-[1.25rem]"
        >{{ workspace.secrets.length }}</span
      >
      <Tooltip>
        <TooltipTrigger as-child>
          <button
            type="button"
            data-part="info"
            aria-label="Secrets Usage"
            class="ui:inline-flex ui:shrink-0 ui:cursor-help ui:items-center ui:justify-center ui:rounded-control ui:border ui:border-transparent ui:bg-transparent ui:p-0 ui:text-muted ui:block-5 ui:inline-5 ui:hover:text-fg"
          >
            <Info class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          align="start"
          data-testid="usage"
          class="ui:flex ui:flex-col ui:gap-0.5 ui:max-inline-[min(36rem,90vw)]"
        >
          <code
            v-for="line in usage.secrets"
            :key="line"
            class="ui:font-mono ui:leading-snug ui:whitespace-pre"
            >{{ codeOf(line) }}<span class="ui:text-pop-muted">{{ commentOf(line) }}</span></code
          >
        </TooltipContent>
      </Tooltip>
      <span class="ui:flex-1" />
      <IconButton label="Add Secret" :disabled="off" class="ui:block-6 ui:inline-6" @click="open()">
        <Plus class="ui:block-3.5 ui:inline-3.5" aria-hidden="true" />
      </IconButton>
    </div>

    <p
      v-for="warning in workspace.secretWarnings"
      :key="warning"
      data-testid="secrets-warning"
      role="status"
      :class="[note, 'ui:flex ui:items-start ui:gap-1 ui:text-warn-text']"
    >
      <TriangleAlert class="ui:mbs-0.5 ui:shrink-0 ui:block-3 ui:inline-3" aria-hidden="true" />
      <span>{{ warning }}</span>
    </p>
    <ul
      v-if="workspace.secrets.length > 0"
      aria-label="Secrets"
      class="ui:@container/secrets ui:m-0 ui:flex ui:list-none ui:flex-col ui:p-0"
    >
      <li
        v-for="secret in workspace.secrets"
        :key="secret.name"
        :data-secret="secret.name"
        class="ui:group/row ui:relative ui:flex ui:items-center ui:gap-1.5 ui:rounded-control ui:ps-1.75 ui:pe-1 ui:block-6.5 ui:min-inline-0 ui:hover:bg-sheet ui:has-[:focus-visible]:bg-sheet"
      >
        <!-- the name takes the room first, up to its whole length, before the note gets any -->
        <span
          :title="
            secret.note === undefined ? `env.${secret.name}` : `env.${secret.name}: ${secret.note}`
          "
          class="ui:grow-[100000] ui:basis-0 ui:ellipsis ui:font-mono ui:text-[0.71875rem] ui:text-fg ui:max-inline-max ui:min-inline-[6em]"
          ><span class="ui:text-muted">env.</span>{{ secret.name }}</span
        >
        <Tip
          v-for="each in badgesOf(secret)"
          :key="each.text"
          :label="each.text"
          :detail="each.tip"
        >
          <span data-part="badge" :class="[badge, each.tone]">{{ each.text }}</span>
        </Tip>
        <span
          v-if="secret.note !== undefined"
          data-part="note"
          :title="secret.note"
          class="ui:hidden ui:flex-1 ui:basis-0 ui:ellipsis ui:text-tiny ui:text-muted ui:min-inline-0 ui:@min-[22rem]/secrets:block"
          >{{ secret.note }}</span
        >
        <span :class="rowEnd" data-part="uses">{{ uses(secret.name) }}</span>
        <!-- over the row's end while it is hovered or focused, as VS Code's tree actions: no room taken at rest -->
        <span
          class="ui:absolute ui:inset-e-1 ui:flex ui:items-center ui:gap-0.5 ui:rounded-control ui:bg-sheet ui:ps-1"
          :class="rowAction"
        >
          <IconButton
            v-if="secret.pending.length > 0"
            :label="`Accept ${secret.pending.join(' and ')} for ${secret.name}`"
            class="ui:text-accent-text ui:block-5 ui:inline-5"
            :disabled="off"
            @click="accept(secret)"
          >
            <Check class="ui:block-3 ui:inline-3" aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Copy as Code"
            :detail="secret.client ? 'Server and Client Cells' : 'Server Cells'"
            class="ui:block-5 ui:inline-5"
            data-part="copy-code"
            @click="copy(secret.name)"
            ><Copy class="ui:block-3 ui:inline-3" aria-hidden="true"
          /></IconButton>
          <IconButton
            :label="`Edit ${secret.name}`"
            :disabled="off"
            class="ui:block-5 ui:inline-5"
            @click="open(secret)"
          >
            <Pencil class="ui:block-3 ui:inline-3" aria-hidden="true" />
          </IconButton>
        </span>
      </li>
    </ul>
    <code
      v-else-if="!form"
      data-testid="secrets-empty"
      :class="[note, 'ui:font-mono ui:whitespace-pre']"
      >{{ envExpression("NAME") }}<span class="ui:text-faint"> // server cell</span></code
    >
    <form
      v-if="form"
      :aria-label="editing === null ? 'Add a secret' : `Edit ${editing.name}`"
      class="ui:flex ui:flex-col ui:gap-1.25 ui:rounded-control ui:bg-head ui:px-1.75 ui:pbs-1.75 ui:pbe-2"
      @submit.prevent="submit"
      @keydown.esc.stop="close"
    >
      <p class="ui:m-0 ui:font-semibold">
        {{ editing === null ? "New secret" : editing.name }}
      </p>
      <label
        v-if="editing === null"
        class="ui:flex ui:flex-col ui:gap-0.5 ui:text-tiny ui:text-muted"
      >
        Name
        <TextInput
          id="secret-name"
          v-model="name"
          placeholder="STRIPE_SECRET_KEY"
          class="ui:font-mono"
          autocomplete="off"
          spellcheck="false"
          :aria-invalid="name !== '' && !valid"
        />
      </label>
      <p v-if="name !== '' && !valid" class="ui:m-0 ui:text-tiny ui:text-err">
        A-Z, 0-9 and _, starting with a letter
      </p>
      <label class="ui:flex ui:flex-col ui:gap-0.5 ui:text-tiny ui:text-muted">
        Value
        <TextInput
          id="secret-value"
          v-model="value"
          type="password"
          :placeholder="editing === null ? '' : 'Unchanged'"
          class="ui:font-mono"
          autocomplete="new-password"
          spellcheck="false"
        />
      </label>
      <div
        class="ui:flex ui:flex-wrap ui:items-center ui:gap-x-3 ui:gap-y-1"
        role="group"
        aria-label="Flags"
      >
        <Tip
          label="Live"
          :detail="
            livePrefix ? 'sk_live_ or rk_live_ value: always live' : 'Held back until allowLiveKeys'
          "
        >
          <label :class="checkLabel">
            <input
              id="secret-live"
              type="checkbox"
              :class="check"
              :disabled="livePrefix"
              :checked="livePrefix || live"
              @change="setLive"
            />Live
          </label>
        </Tip>
        <Tip label="Public" detail="Client cells read it; never masked">
          <label :class="checkLabel">
            <input
              id="secret-public"
              v-model="isPublic"
              type="checkbox"
              :class="check"
              @change="publicTouched = true"
            />Public
          </label>
        </Tip>
        <Tip label="Show in outputs" detail="This page only; files, agents and logs keep ***">
          <label :class="checkLabel">
            <input
              id="secret-show"
              v-model="show"
              type="checkbox"
              :class="check"
              :disabled="isPublic"
            />Show in outputs
          </label>
        </Tip>
      </div>
      <label class="ui:flex ui:flex-col ui:gap-0.5 ui:text-tiny ui:text-muted">
        Note
        <TextInput
          id="secret-note"
          v-model="noteText"
          :maxlength="secretNoteMax"
          autocomplete="off"
        />
      </label>
      <div class="ui:mbs-0.5 ui:flex ui:items-center ui:gap-1.5">
        <Button type="submit" variant="primary" size="sm" :disabled="!ready || off"
          >Save<Kbd class="ui:text-current ui:opacity-75">Enter</Kbd></Button
        >
        <Button type="button" size="sm" @click="close">Cancel<Kbd>Esc</Kbd></Button>
        <Button
          v-if="editing !== null"
          type="button"
          size="sm"
          class="ui:ms-auto"
          :class="removing ? 'ui:text-err-text' : ''"
          :disabled="off"
          @click="remove"
          >{{ removing ? "Remove?" : "Remove" }}</Button
        >
      </div>
    </form>
  </section>
</template>
