// Journeys of local history: what you and an agent did is there to read by day; a deleted cell, one cell's old code and
// the whole notebook come back, each undone as easily; your typing makes one version, however often the list is read;
// a tab that only watches looks and restores nothing; Home brings back a deleted notebook.
import { existsSync } from "node:fs";

import type { Page } from "@playwright/test";

import { agentAdds, axeClean, cell, cells, settled, tipsClean } from "./cells.js";
import { test as homeTest } from "./home.js";
import { expect, rest, setTheme, test, toasts } from "./world.js";

/** axe once nothing fades any more (a toast, the theme's colours), which it would read as poor contrast. */
const axeSettled = async (page: Page): Promise<void> => {
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((each) => each.effect?.getComputedTiming().iterations !== Infinity)
        .map((each) => each.finished),
    ),
  );
  await axeClean(page);
};
const versions = (page: Page) => page.locator('[data-part="version"]');
/** What each version says, without its lines and its time. */
const said = async (page: Page): Promise<string[]> =>
  (await versions(page).allInnerTexts()).map((text) =>
    text.replaceAll(/\s*\n\s*/gu, " ").replace(/( [+−]\d+)* \d\d:\d\d$/u, ""),
  );
const showHistory = async (page: Page): Promise<void> => {
  await page.locator('[data-rail="history"]').click();
  await expect(versions(page).first()).toBeVisible();
};
const codeOf = (page: Page, n: number) =>
  cell(page, n).locator(".cm-content .cm-line").allInnerTexts();

test("what was deleted, changed or lost comes back, and going back is undone", async ({
  page,
  world,
}) => {
  const agent = (...args: readonly string[]) => world.jsnb("cell", ...args, "-n", "demo.jsnb");
  const a = await agentAdds(world, "server", "const total = 1;\ntotal");
  const b = await agentAdds(world, "server", "function average() {}");
  await agentAdds(world, "markdown", "# Notes");
  await world.jsnb("history", "list", "-n", "demo.jsnb"); // ends the version: the next is another
  await agent("update", "--cell", a, "--source", "const total = 2;\ntotal");
  await agent("delete", "--cell", b, "--yes");
  await world.open(page);
  await settled(page);
  await showHistory(page);
  await expect(versions(page)).toHaveCount(2);

  // the deleted cell's own history: the version that deleted it brings it back, and only that cell
  const lost = page.getByRole("list", { name: "Deleted cells" }).getByRole("button").first();
  await lost.click();
  await expect(page.getByTestId("history-cell")).toContainText("average");
  await versions(page).first().hover();
  await versions(page).first().getByRole("button", { name: "Restore Cell" }).click();
  await expect(cells(page)).toHaveCount(3);
  await expect.poll(() => codeOf(page, 1)).toEqual(["const total = 2;", "total"]);
  await toasts(page, "Cell restored").last().getByRole("button", { name: "Undo" }).click();
  await expect(cells(page)).toHaveCount(2);
  await page.getByTestId("history-cell").click();

  // the deleted cell, in its place
  const deleted = page.getByRole("list", { name: "Deleted cells" }).getByRole("listitem");
  await expect(deleted).toHaveCount(1);
  await deleted.hover();
  await deleted.getByRole("button", { name: "Restore Cell" }).click();
  await expect(cells(page)).toHaveCount(3);
  await expect.poll(() => codeOf(page, 2)).toEqual(["function average() {}"]);
  await expect(deleted).toHaveCount(0);

  // one cell's old code, from the diff
  await versions(page).last().getByRole("button").first().click();
  await expect(page.getByTestId("diff-title")).toContainText("Today");
  await page.getByTestId("diff-against").selectOption("now");
  const change = page.locator("[data-change]");
  await expect(change).toHaveCount(1);
  await expect(change).toContainText("Modified");
  await axeSettled(page);
  await change.hover();
  await change.getByRole("button", { name: "Restore Cell" }).click();
  await expect(page.getByTestId("diff-summary")).toHaveText("No cell changes");
  await page.getByTestId("diff-close").click();
  await expect.poll(() => codeOf(page, 1)).toEqual(["const total = 1;", "total"]);

  // the toast takes it back, then the whole notebook goes to its first version and forward again
  await toasts(page, "Cell restored").last().getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => codeOf(page, 1)).toEqual(["const total = 2;", "total"]);
  await cell(page, 3).click();
  await page.keyboard.press("d");
  await page.keyboard.press("d");
  await expect(cells(page)).toHaveCount(2);
  await expect.poll(async () => (await said(page))[0]).toBe("You: Deleted Notes");
  await versions(page).last().hover();
  await versions(page).last().getByRole("button", { name: "Restore Notebook" }).click();
  await expect(cells(page)).toHaveCount(3);
  await expect.poll(() => codeOf(page, 1)).toEqual(["const total = 1;", "total"]);
  await expect.poll(async () => (await said(page))[0]).toMatch(/^You: Went back to \d\d:\d\d$/u);
  await toasts(page, "Notebook restored").getByRole("button", { name: "Undo" }).click();
  await expect(cells(page)).toHaveCount(2);
  await axeSettled(page);
  const dismiss = page.getByRole("button", { name: "Dismiss" });
  while ((await dismiss.count()) > 0) await dismiss.first().click();
  await rest(page);
  await tipsClean(page);
  await setTheme(page, "Dark");
  await axeSettled(page);
});

test("typing is one version while the list is read, and a cell and a text find their own", async ({
  page,
  world,
}) => {
  await agentAdds(world, "server", "const first = 1;");
  await agentAdds(world, "server", "const second = 2;");
  await world.open(page);
  await settled(page);
  await showHistory(page);
  await cell(page, 1).locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+a");
  for (const text of ["const renamed = 1;", " // one", " // two"]) {
    await page.keyboard.type(text);
    await expect
      .poll(async () => (await said(page))[0], { timeout: 10_000 })
      .toBe("You: Edited renamed");
    // eslint-disable-next-line jsnb/no-flaky-timing -- a pause that writes, not one that ends the version
    await page.waitForTimeout(1300);
  }
  await expect(versions(page)).toHaveCount(2);
  await expect(cell(page, 1).locator(".cm-content")).toBeFocused();
  await versions(page).first().getByRole("button").first().click();
  await expect(page.locator("[data-change]")).toContainText("// one // two");
  await page.getByTestId("diff-close").click();

  await page.getByTestId("history-search").fill("SECOND");
  await expect(versions(page)).toHaveCount(1);
  await page.getByTestId("history-search").fill("never written");
  await expect(page.getByTestId("history")).toHaveText("No results");
  await page.getByTestId("history-search").fill("");

  await cell(page, 2).click();
  await page.keyboard.press(".");
  await cell(page, 2).hover();
  await cell(page, 2).click({ button: "right", position: { x: 8, y: 12 } });
  await page.getByRole("menuitem", { name: "Cell History" }).click();
  await expect(page.getByTestId("history-cell")).toContainText("second");
  await expect(versions(page)).toHaveCount(1);
  await page.getByTestId("history-cell").click();
  await expect(versions(page)).toHaveCount(2);
});

test("a watching tab reads history and restores nothing; cleared, it is gone for both", async ({
  page,
  world,
  context,
}) => {
  const a = await agentAdds(world, "server", "const a = 1;");
  await world.jsnb("history", "list", "-n", "demo.jsnb");
  await world.jsnb("cell", "update", "-n", "demo.jsnb", "--cell", a, "--source", "const a = 2;");
  await world.open(page);
  await showHistory(page);
  await expect(versions(page)).toHaveCount(2);
  const second = await context.newPage();
  await world.open(second);
  await expect(second.getByTestId("page-state")).toHaveAttribute("data-state", "viewOnly");
  await expect(versions(second)).toHaveCount(2); // the view the other tab left open
  await versions(second).last().hover();
  await expect(second.getByRole("button", { name: /^Restore/u })).toHaveCount(0);
  await expect(second.getByRole("button", { name: "Clear History…" })).toHaveCount(0);
  await versions(second).last().getByRole("button").first().click();
  await expect(second.getByTestId("notebook-diff")).toContainText("const a = 1;");
  await expect(second.getByTestId("diff-restore")).toHaveCount(0);

  await page.getByRole("button", { name: "Clear History…" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Clear History" }).click();
  await expect.poll(() => said(page)).toEqual(["You: First version"]);
  await expect(second.getByTestId("diff-page")).toContainText("History no longer has this version");
});

homeTest("Home brings back a deleted notebook, or erases it for good", async ({ page, world }) => {
  await world.jsnb("notebook", "create", "--path", "report.nimbo.ts");
  await world.jsnb("cell", "add", "-n", "report.nimbo.ts", "--type", "server", "--source", "42");
  await world.open(page);
  const row = page.locator('#home-list [data-path="report.nimbo.ts"]');
  const erased = page.getByTestId("deleted").locator('[data-path="report.nimbo.ts"]');
  const remove = async (): Promise<void> => {
    await row.click();
    await page.keyboard.press("Delete");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Recently Deleted");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(row).toHaveCount(0);
    await expect(erased).toBeVisible();
    expect(existsSync(world.path("report.nimbo.ts"))).toBe(false);
  };
  await remove();
  await erased.hover();
  await erased.getByRole("button", { name: "Restore report.nimbo.ts" }).click();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("deleted")).toHaveCount(0);
  expect(existsSync(world.path("report.nimbo.ts"))).toBe(true);
  await remove();
  await erased.hover();
  await erased.getByRole("button", { name: "Erase report.nimbo.ts…" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Erase" }).click();
  await expect(page.getByTestId("deleted")).toHaveCount(0);
});

test("a version that only renamed a cell says so, and its cell opens in the notebook", async ({
  page,
  world,
}) => {
  await agentAdds(world, "server", "const first = 1;");
  const second = await agentAdds(world, "server", "const second = 2;");
  await world.jsnb("history", "list", "-n", "demo.jsnb"); // ends the version: the next is another
  await world.jsnb(
    ...["cell", "update", "-n", "demo.jsnb", "--cell", second],
    ...["--meta", '{"title":"The second"}'],
  );
  await world.open(page);
  await settled(page);
  await showHistory(page);
  await versions(page).first().getByRole("button").first().click();
  const change = page.locator("[data-change]");
  await expect(change).toHaveCount(1);
  await expect(change).toContainText('"The second"');
  await change
    .getByRole("button", { name: /const second|second/u })
    .first()
    .click();
  await expect(page.getByTestId("diff-page")).toHaveCount(0);
  await expect(page.locator(`[data-cell="${second}"]`)).toHaveAttribute("data-selected", "");
});
