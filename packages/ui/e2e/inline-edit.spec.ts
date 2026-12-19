// Journey: selecting code near the bottom of a long cell and opening inline AI edit (Mod+Shift+K)
// floats the prompt popover right above the selected text without scrolling back to the cell top.
import { expect, test } from "./world.js";

function longCellSource(lines: number): string {
  const body = Array.from(
    { length: lines },
    (_, i) => `const line_${String(i + 1)} = ${String(i + 1)} * 3;`,
  );
  body.push(`line_${String(lines)};`);
  return body.join("\n");
}

test("inline AI edit floats above selected lines at the bottom of a long cell without jumping scroll", async ({
  page,
  world,
}) => {
  await world.jsnb(
    "cell",
    "add",
    "-n",
    "demo.jsnb",
    "--type",
    "server",
    "--source",
    longCellSource(140),
  );
  await world.open(page);

  const editor = page.locator('[data-part="editor"] .cm-content').first();
  await expect(editor).toBeVisible();
  const scroller = page.locator("#page");

  // Enter edit mode, then jump to the bottom of the 140-line cell so CodeMirror mounts the bottom lines.
  await editor.click();
  await expect(page.locator('[data-part="card"][data-editing]').first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+End");
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(800);

  const targetLine = page
    .locator('[data-part="editor"] .cm-line')
    .filter({ hasText: "const line_130 =" })
    .first();
  await expect(targetLine).toBeVisible();
  await targetLine.scrollIntoViewIfNeeded();

  // Place caret at line 130 and select 3 lines downward with Shift+ArrowDown.
  await targetLine.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+End");

  // Floating Edit | Chat pill should appear above the selection.
  const actionPill = page.locator('[data-part="selection-action"]');
  await expect(actionPill).toBeVisible();

  const scrollBefore = await scroller.evaluate((el) => el.scrollTop);
  const lineBox = await targetLine.boundingBox();
  expect(lineBox).not.toBeNull();

  // Open inline AI edit with Mod+Shift+K.
  await page.keyboard.press("ControlOrMeta+Shift+K");

  const promptBar = page.locator('[data-part="cell-prompt-bar"]');
  await expect(promptBar).toBeVisible();
  await expect(promptBar).toHaveAttribute("data-floating", "true");
  await expect(promptBar.locator('[data-part="selection-pill"]')).toContainText("L130–L132");

  // The scroll position must stay anchored at the bottom (no jump back to the cell top).
  const scrollAfter = await scroller.evaluate((el) => el.scrollTop);
  expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(4);

  // The floating prompt popover sits directly above the selected lines and inside the viewport.
  const barBox = await promptBar.boundingBox();
  expect(barBox).not.toBeNull();
  if (barBox !== null && lineBox !== null) {
    expect(barBox.y + barBox.height).toBeLessThanOrEqual(lineBox.y + 4);
    expect(lineBox.y - (barBox.y + barBox.height)).toBeLessThanOrEqual(32);
    expect(barBox.y).toBeGreaterThanOrEqual(80);
  }

  // Pressing Escape closes the floating prompt without jumping scroll either.
  await page.keyboard.press("Escape");
  await expect(promptBar).toHaveCount(0);
  const scrollAfterEsc = await scroller.evaluate((el) => el.scrollTop);
  expect(Math.abs(scrollAfterEsc - scrollBefore)).toBeLessThanOrEqual(4);
});
