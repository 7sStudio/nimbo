// Everything an OutputView holds, put together: the checked output and its value, the view and height, find, the
// query bar with SQL's table, what the body shows, the full-screen dialog (or, nested in it, the way down), and the
// context every view below reads.
import type { Path } from "@jsnb/core";
import { computed, inject, provide, ref, shallowReactive, shallowRef, toRef, watch } from "vue";

import { canChartTabular, tabularChartPayload } from "../model/chartSpec.js";
import type { SwitchView } from "../model/detect.js";
import { chooseView, tableMime } from "../model/detect.js";
import type { HintContext } from "../model/hints.js";
import type { QueryPin } from "../model/query.js";
import { writeClipboard } from "./clipboard.js";
import type { ViewerContext } from "./context.js";
import { placeOf, viewerKey } from "./context.js";
import { drillKey } from "./fullscreen.js";
import type { CopyEvent, JumpTarget, OutputHeight, OutputViewProps } from "./options.js";
import { useLayout } from "./useLayout.js";
import { useQueryBar } from "./useQueryBar.js";
import { useSearch } from "./useSearch.js";
import { useShown } from "./useShown.js";
import { viewerTooltips } from "./tooltip.js";
import { useTasks } from "./useTasks.js";
import { useValue } from "./useValue.js";

export type Notify = {
  readonly view: (view: SwitchView) => void;
  readonly height: (height: OutputHeight) => void;
  readonly pin: (pin: QueryPin | undefined) => void;
  readonly copy: (event: CopyEvent) => void;
  readonly jump: (target: JumpTarget) => void;
  readonly fullscreen: () => void;
};

function hintContext(props: Readonly<OutputViewProps>): HintContext {
  const { timeZone, hints, now } = props.options ?? {};
  return {
    ...(timeZone === undefined ? {} : { timeZone }),
    ...(now === undefined ? {} : { now }),
    ...(hints === undefined ? {} : { hooks: hints }),
    ...(props.onFunctionSource === undefined ? {} : { functionSource: props.onFunctionSource }),
  };
}

export type Fullscreen = { open: boolean; json: unknown; path: Path };

export function useOutputView(props: Readonly<OutputViewProps>, notify: Notify) {
  const tasks = useTasks();
  const value = useValue(props, toRef(props, "output"));
  const layout = useLayout(props, notify);
  const late = shallowRef<ReturnType<typeof useShown>>();
  const search = useSearch({
    json: computed(() => late.value?.json.value),
    timeZone: computed(() => props.options?.timeZone),
    initial: props.options?.search,
  });

  const engines = toRef(props, "engines");
  const view = computed(() => {
    const checked = value.checked.value;
    return checked.ok && chooseView(checked.input, layout.view.value) === "grid" ? "grid" : "tree";
  });
  const bar = useQueryBar({
    engines,
    json: value.json,
    view,
    pin: props.query,
    filter: props.options?.filter,
    onPin: (pin) => {
      if (props.options?.readonly !== true) notify.pin(pin);
    },
  });

  // Shallow: the value stays raw (no deep proxy over a large tree), so the dialog can tell the output's own value.
  const fullscreen = shallowReactive<Fullscreen>({ open: false, json: undefined, path: [] });
  const { tips, owns: ownsTips } = viewerTooltips();
  const drill = inject(drillKey, undefined);
  const context: ViewerContext = {
    theme: computed(() => props.options?.theme),
    hints: computed(() => hintContext(props)),
    copy: async (what, text) => {
      if (await writeClipboard(text)) notify.copy({ what, text });
      else tasks.fail("The browser did not allow copying to the clipboard.");
    },
    jump: notify.jump,
    loadMore: computed(() => (props.onLoadMore ? value.loadMore : undefined)),
    run: tasks.run,
    fail: tasks.fail,
    // Opens the dialog; or, nested in it, goes down from this viewer's own value or shows another root there.
    openFullscreen: (json, path) => {
      if (drill && json === value.json.value) drill.down(path);
      else if (drill) drill.open(json, path);
      else {
        fullscreen.open = true;
        fullscreen.json = json;
        fullscreen.path = path;
        notify.fullscreen();
      }
    },
    drills: drill !== undefined,
    place: computed(() => drill?.place.value),
    tips,
  };
  provide(viewerKey, context);

  const shown = useShown({
    checked: value.checked,
    json: value.json,
    view: layout.view,
    bar,
    search,
    rootOf: (json) => placeOf(context, json).root,
  });
  late.value = shown;

  const chartActive = ref(false);
  const isTabular = computed(() => {
    const input = shown.input.value;
    if (input === undefined) return false;
    return (
      input.kind === "value" ||
      (input.kind === "display" && (input.mime === tableMime || input.mime === "application/json"))
    );
  });
  const chartAvailable = computed(() => {
    if (!isTabular.value) return false;
    const json = shown.json.value;
    return canChartTabular(json, placeOf(context, json).root);
  });
  const chartPayload = computed(() => {
    if (!chartActive.value || !chartAvailable.value) return undefined;
    const json = shown.json.value;
    return tabularChartPayload(json, placeOf(context, json).root);
  });
  watch(chartAvailable, (available) => {
    if (!available) chartActive.value = false;
  });

  // Full screen opens with find, its keys / values / both scope offered.
  const nested = context.drills;
  const find = ref(nested || props.options?.search !== undefined);
  return {
    value,
    layout,
    search,
    bar,
    shown,
    chart: {
      active: chartActive,
      payload: chartPayload,
      available: chartAvailable,
      setActive: (on: boolean): void => {
        chartActive.value = on;
      },
    },
    fullscreen,
    context,
    find,
    tasks,
    nested,
    ownsTips,
  };
}
