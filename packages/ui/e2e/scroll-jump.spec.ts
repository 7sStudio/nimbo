// Journey: scrolling down inside a very long code cell reveals "Scroll to result" which fast-scrolls
// cleanly to its output; scrolling back up reveals "Scroll to top" which fast-scrolls back to the
// cell header. Both directions settle accurately without fighting manual scroll or throwing errors.
import { cell, cells } from "./cells.js";
import { expect, field, test } from "./world.js";

function longCellSource(lines = 140): string {
  const body = Array.from(
    { length: lines },
    (_, index) => `const step_${String(index + 1)} = ${String(index + 1)} * 2;`,
  );
  body.push(`({ steps: ${String(lines)}, last: step_${String(lines)}, status: "ready" });`);
  return body.join("\n");
}

test("scroll to result and scroll to top jump rapidly and land accurately on target", async ({
  page,
  world,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  const added = await world.jsnb(
    "cell",
    "add",
    "-n",
    "demo.jsnb",
    "--type",
    "server",
    "--source",
    longCellSource(),
  );
  const longId = field(added, "cell", "id");
  await world.jsnb(
    "cell",
    "add",
    "-n",
    "demo.jsnb",
    "--type",
    "markdown",
    "--source",
    Array.from({ length: 40 }, (_, i) => `Section note ${String(i + 1)}`).join("\n\n"),
  );
  await world.jsnb("cell", "run", "-n", "demo.jsnb", "--cell", longId);

  await world.open(page);
  await expect(cells(page)).toHaveCount(2);
  await expect(cell(page, 1).locator('[data-part="outputs"]')).toBeVisible();

  const scroller = page.locator("#page");
  const jumpButton = page.getByTestId("scroll-jump");

  // Initially at the top of the notebook -> jump pill stays hidden.
  await expect(jumpButton).toBeHidden();

  // Scroll downward into the tall code block -> "Scroll to result" pill appears.
  await scroller.evaluate((el) => {
    el.scrollTop = 500;
  });
  await expect(jumpButton).toBeVisible();
  await expect(jumpButton).toHaveText("Scroll to result");
  await expect(jumpButton).toHaveAttribute("data-jump-kind", "result");
  await expect(jumpButton).toHaveAttribute("data-jump-direction", "down");

  // Click "Scroll to result" -> pill hides immediately and result lands near top of #page.
  await jumpButton.click();
  await expect(jumpButton).toBeHidden();
  await expect
    .poll(async () => {
      return page.evaluate(() => {
        const pageEl = document.getElementById("page");
        const outEl = document.querySelector('[data-cell] [data-part="outputs"]');
        if (pageEl === null || outEl === null) return null;
        const pageRect = pageEl.getBoundingClientRect();
        const outRect = outEl.getBoundingClientRect();
        return outRect.top - pageRect.top;
      });
    })
    .toBeGreaterThanOrEqual(0);
  await expect
    .poll(async () => {
      return page.evaluate(() => {
        const pageEl = document.getElementById("page");
        const outEl = document.querySelector('[data-cell] [data-part="outputs"]');
        if (pageEl === null || outEl === null) return null;
        const pageRect = pageEl.getBoundingClientRect();
        const outRect = outEl.getBoundingClientRect();
        return outRect.top - pageRect.top;
      });
    })
    .toBeLessThanOrEqual(64);

  const atResultTop = await scroller.evaluate((el) => el.scrollTop);
  expect(atResultTop).toBeGreaterThan(1000);

  // Scroll back up inside the long cell -> "Scroll to top" pill appears.
  await scroller.evaluate((el, from) => {
    el.scrollTop = Math.max(0, from - 320);
  }, atResultTop);
  await expect(jumpButton).toBeVisible();
  await expect(jumpButton).toHaveText("Scroll to top");
  await expect(jumpButton).toHaveAttribute("data-jump-kind", "top");
  await expect(jumpButton).toHaveAttribute("data-jump-direction", "up");

  // Click "Scroll to top" -> pill hides immediately and viewport returns to cell top.
  await jumpButton.click();
  await expect(jumpButton).toBeHidden();
  await expect.poll(async () => scroller.evaluate((el) => el.scrollTop)).toBeLessThanOrEqual(48);

  expect(pageErrors).toEqual([]);
});
