// The keys typed between a quick pick's shortcut and the moment its field holds the focus. The first open loads the
// quick pick's chunk, and until it mounts the keys would land where the focus still is, a cell's editor: they are the
// quick pick's instead. Text and Backspace go into its field, or wait for it; Escape stays the page's (it closes the
// quick pick); any other key is dropped.

const fieldSelector = '[data-slot="command-input"]';

let typed = "";
let holding = false;

/** Puts `text` in `input` at its caret as if typed, or deletes before the caret, and tells its listeners. */
function typeInto(input: HTMLInputElement, text: string | null): void {
  const end = input.selectionEnd ?? input.value.length;
  const start = input.selectionStart ?? end;
  if (text === null)
    input.setRangeText("", start === end ? Math.max(0, start - 1) : start, end, "end");
  else input.setRangeText(text, start, end, "end");
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function onKey(event: KeyboardEvent): void {
  const target = event.target;
  if (target instanceof Element && target.closest("[data-overlay]") !== null) return;
  if (event.key === "Escape" || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  const text = event.key.length === 1 && !event.metaKey && !event.ctrlKey ? event.key : undefined;
  const back = event.key === "Backspace";
  if (text === undefined && !back) return;
  const input = document.querySelector<HTMLInputElement>(fieldSelector);
  if (input !== null) {
    input.focus();
    typeInto(input, text ?? null);
  } else typed = text === undefined ? typed.slice(0, -1) : typed + text;
}

/** Starts holding the keys while a quick pick is open (`open`), and stops once it closed. */
export function holdKeys(open: boolean): void {
  typed = "";
  if (open === holding) return;
  holding = open;
  if (open) window.addEventListener("keydown", onKey, { capture: true });
  else window.removeEventListener("keydown", onKey, { capture: true });
}

/** The quick pick's open-auto-focus: its field takes the focus with what was typed before it existed, the caret after
 * it (Reka's own focus would select that text, and the next key would replace it). */
export function focusField(event: Event): void {
  const input =
    event.target instanceof Element
      ? event.target.querySelector<HTMLInputElement>(fieldSelector)
      : null;
  if (input === null) return;
  event.preventDefault();
  input.focus();
  if (typed !== "") typeInto(input, typed);
  typed = "";
}
