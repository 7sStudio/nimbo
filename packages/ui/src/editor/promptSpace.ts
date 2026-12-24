// Room for the inline agent prompt: an empty block above the selected lines, as tall as the prompt that stands in it,
// so the prompt pushes the code down and covers none of it.
import type { Extension } from "@codemirror/state";
import { StateEffect, StateField } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";

type Space = { readonly at: number; readonly height: number };

/** The room above the line holding `at`, in px as measured; null takes it back. */
export const setPromptSpace = StateEffect.define<Space | null>({
  map: (space, changes) => (space === null ? null : { ...space, at: changes.mapPos(space.at) }),
});

class SpaceWidget extends WidgetType {
  constructor(private readonly height: number) {
    super();
  }
  override eq(other: SpaceWidget): boolean {
    return other.height === this.height;
  }
  override get estimatedHeight(): number {
    return this.height;
  }
  toDOM(): HTMLElement {
    const room = document.createElement("div");
    room.dataset.part = "prompt-space";
    room.style.blockSize = `${String(this.height)}px`;
    return room;
  }
}

export const promptSpace: Extension = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (current, tr) => {
    let next = current.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setPromptSpace)) continue;
      if (effect.value === null) next = Decoration.none;
      else {
        const line = tr.state.doc.lineAt(Math.min(effect.value.at, tr.state.doc.length));
        const widget = new SpaceWidget(effect.value.height);
        next = Decoration.set(
          Decoration.widget({ widget, block: true, side: -1 }).range(line.from),
        );
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});
