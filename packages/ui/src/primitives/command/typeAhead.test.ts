// The keys typed while a quick pick opens: none reaches the element that still has the focus, and the text typed
// before the field exists is in it once the quick pick focuses it.
import { afterEach, describe, expect, it } from "vitest";

import { focusField, holdKeys } from "./typeAhead.js";

const press = (target: Element, key: string) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

/** An editor under the quick pick, and its keys as the editor would see them. */
function editor() {
  const element = document.createElement("div");
  const reached: string[] = [];
  element.addEventListener("keydown", (event) => reached.push(event.key));
  document.body.append(element);
  return { element, reached };
}

function quickPick(): { content: HTMLElement; input: HTMLInputElement } {
  const content = document.createElement("div");
  content.setAttribute("data-overlay", "");
  const input = document.createElement("input");
  input.setAttribute("data-slot", "command-input");
  content.append(input);
  document.body.append(content);
  return { content, input };
}

afterEach(() => {
  holdKeys(false);
  document.body.replaceChildren();
});

describe("holdKeys", () => {
  it("keeps the keys from the editor and puts the text typed before the field exists in it", () => {
    const { element, reached } = editor();
    holdKeys(true);
    for (const key of ["T", "o", "x", "Backspace", "g", "Enter"])
      expect(press(element, key).defaultPrevented).toBe(true);
    expect(press(element, "Escape").defaultPrevented).toBe(false);
    expect(reached).toEqual(["Escape"]);
    const { content, input } = quickPick();
    let values = "";
    input.addEventListener("input", () => (values = input.value));
    // Reka's open-auto-focus, its target the quick pick's content
    content.addEventListener("open", focusField);
    const opened = new Event("open", { cancelable: true });
    content.dispatchEvent(opened);
    expect([input.value, values, document.activeElement]).toEqual(["Tog", "Tog", input]);
    expect(opened.defaultPrevented).toBe(true);
  });

  it("types into the field once it exists, and leaves the field's own keys alone", () => {
    const { element, reached } = editor();
    holdKeys(true);
    const { input } = quickPick();
    press(element, "a");
    press(element, "b");
    expect([input.value, document.activeElement, reached]).toEqual(["ab", input, []]);
    expect(press(input, "c").defaultPrevented).toBe(false);
    holdKeys(false);
    expect(press(element, "d").defaultPrevented).toBe(false);
    expect(reached).toEqual(["d"]);
  });
});
