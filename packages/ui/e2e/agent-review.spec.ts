// Journey: an agent's edit is read in the code, its removed lines over the added ones, and settled change by change:
// one undone, one kept, the editor's undo taking the undone one back; what is left keeps its buttons.
import { expect, field, test } from "./world.js";

test("an agent's edit is kept and undone change by change in the code", async ({ page, world }) => {
  const cell = (...args: readonly string[]) => world.jsnb("cell", ...args, "-n", "demo.jsnb");
  const added = await cell("add", "--type", "server", "--source", "const a = 1;\n//\nconst b = 1;");
  const id = field(added, "cell", "id");
  // the agent's own cell is one change of its own: kept, so only the edit below is left
  await cell("mark-reviewed", "--cell", id);
  await cell("update", "--cell", id, "--source", "const a = 2;\n//\nconst b = 2;");
  await world.open(page);

  const card = page.locator(`[data-cell="${id}"]`);
  const changes = card.locator('[data-part="review-change"]');
  const code = () => card.locator(".cm-content .cm-line").allInnerTexts();
  await expect(changes).toHaveCount(2);
  await expect(card.locator(".cm-reviewRemoved")).toHaveText(["const a = 1;", "const b = 1;"]);
  await expect(card.locator('[data-part="agent-review"]')).toContainText("2 changes");

  await card.getByRole("button", { name: "Undo the change at line 3" }).click();
  await expect(changes).toHaveCount(1);
  await expect.poll(code).toEqual(["const a = 2;", "//", "const b = 1;"]);

  // a single change needs no row of its own, but the keyboard finds one
  const row = card.locator('[data-part="agent-review"]');
  const height = async () => (await row.boundingBox())?.height ?? 0;
  expect(await height()).toBeLessThan(2);
  await page.keyboard.press("Tab");
  await row.getByRole("button", { name: "Show Diff" }).focus();
  await expect.poll(height).toBeGreaterThan(10);

  await card.getByRole("button", { name: "Keep the change at line 1" }).click();
  await expect(changes).toHaveCount(0);
  await expect.poll(code).toEqual(["const a = 2;", "//", "const b = 1;"]);

  await card.locator(".cm-line").first().click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(code).toEqual(["const a = 2;", "//", "const b = 2;"]);
  // taken back, the change is there to decide again; the kept one stays kept
  await expect(changes).toHaveCount(1);
  await expect(card.locator(".cm-reviewRemoved")).toHaveText(["const b = 1;"]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(code).toEqual(["const a = 2;", "//", "const b = 1;"]);
  await expect(changes).toHaveCount(0);
});

test("an agent's edit of a text is settled under it, or change by change while it is written", async ({
  page,
  world,
}) => {
  const cell = (...args: readonly string[]) => world.jsnb("cell", ...args, "-n", "demo.jsnb");
  const text = (first: string, last: string) => `# ${first}\n\nThe middle.\n\n${last}`;
  const source = text("Sales", "By city.");
  const added = await cell("add", "--type", "markdown", "--source", source);
  const id = field(added, "cell", "id");
  await cell("mark-reviewed", "--cell", id);
  await cell("update", "--cell", id, "--source", text("Orders", "By country."));
  await world.open(page);

  const card = page.locator(`[data-cell="${id}"]`);
  const row = card.locator('[data-part="agent-review"]');
  await expect(row).toContainText("2 changes");
  await expect(card.getByRole("heading", { name: "Orders" })).toBeVisible();

  // rendered, no change shows on its own: the keys for one leave it alone
  await card.getByRole("heading", { name: "Orders" }).click();
  await page.keyboard.press("Alt+Shift+N");
  await expect(row).toContainText("2 changes");

  await page.keyboard.press("Enter");
  await expect(card.locator('[data-part="review-change"]')).toHaveCount(2);
  await card.getByRole("button", { name: "Undo the change at line 1" }).click();
  await expect(card.locator('[data-part="review-change"]')).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(card.getByRole("heading", { name: "Sales" })).toBeVisible();
  await expect(card).toContainText("By country.");
  await row.getByRole("button", { name: "Undo" }).click();
  await expect(card).toContainText("By city.");
  await expect(row).toHaveCount(0);
});
