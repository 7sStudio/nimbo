// Arrow up at the start of the composer walks back through the prompts already sent, arrow down at its end comes
// forward again to the draft that was being written.
import type { Ref } from "vue";
import { nextTick, ref } from "vue";

export function usePromptHistory(
  draft: Ref<string>,
  input: Readonly<Ref<HTMLTextAreaElement | null>>,
  prompts: () => readonly string[],
) {
  const cursor = ref<number | null>(null);
  const stashed = ref("");

  function show(text: string, caret: "start" | "end"): void {
    draft.value = text;
    void nextTick(() => {
      const el = input.value;
      if (el === null) return;
      const at = caret === "start" ? 0 : el.value.length;
      el.setSelectionRange(at, at);
    });
  }

  /** Moves one prompt back or forward; false when the caret is not at that end or there is none. */
  function navigate(direction: -1 | 1): boolean {
    const el = input.value;
    const sent = prompts();
    if (el === null || sent.length === 0) return false;

    if (direction === -1) {
      if (el.selectionStart !== 0 || el.selectionEnd !== 0 || cursor.value === 0) return false;
      if (cursor.value === null) stashed.value = draft.value;
      cursor.value = (cursor.value ?? sent.length) - 1;
      show(sent[cursor.value] ?? "", "start");
      return true;
    }

    const end = draft.value.length;
    if (cursor.value === null || el.selectionStart !== end || el.selectionEnd !== end) return false;
    if (cursor.value < sent.length - 1) {
      cursor.value += 1;
      show(sent[cursor.value] ?? "", "end");
    } else {
      cursor.value = null;
      show(stashed.value, "end");
    }
    return true;
  }

  return {
    navigate,
    /** Typing or sending ends the walk. */
    leave: () => {
      cursor.value = null;
    },
  };
}
