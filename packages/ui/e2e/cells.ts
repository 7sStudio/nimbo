// What the cells journeys share: the cell items by number, the agent's cell add, a wait until every
// editor has its grammar and every markdown block its prose (both are chunks of their own, so a screenshot taken
// before them would race), and axe on the page with serious and critical violations failing.
import AxeBuilder from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";

import type { World } from "./world.js";
import { expect, field } from "./world.js";

/** The list item of cell `n` (1-based), by its label ("Cell 3, server, ok"). */
export const cell = (page: Page, n: number): Locator =>
  page.getByRole("listitem", { name: new RegExp(`^Cell ${String(n)},`, "u") });

/** Every cell item. */
export const cells = (page: Page): Locator => page.getByRole("listitem", { name: /^Cell \d+,/u });

/** The agent adds a cell through the CLI; resolves its id. */
export async function agentAdds(world: World, type: string, source: string): Promise<string> {
  const added = await world.jsnb(
    "cell",
    "add",
    "-n",
    "demo.jsnb",
    "--type",
    type,
    "--source",
    source,
  );
  return field(added, "cell", "id");
}

/** Every editor highlighted and every markdown block rendered. */
export async function settled(page: Page): Promise<void> {
  await expect(page.locator('[data-part="editor"]:not([data-grammar])')).toHaveCount(0);
  await expect(page.locator(".ui\\:prose:not([data-rendered])")).toHaveCount(0);
}

/** axe over the page's own tree: no serious or critical violation. */
export async function axeClean(page: Page): Promise<void> {
  const axe = await new AxeBuilder({ page }).include(".jsnb-ui").analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual(
    [],
  );
}

/** Every control or indicator in sight whose text does not say what it is (an icon, a count, a time, `[3]`) has a
 * name and the app's tooltip, which shows on hover and on focus alike. */
export async function tipsClean(page: Page): Promise<void> {
  const untipped = await page.locator(".jsnb-ui").evaluate((root) => {
    const cryptic = /^[\s[\]\d*/.,·:<>%()+\-–…]*(ms|s|min)?[\s\]\d]*$/u;
    const controls = root.querySelectorAll<HTMLElement>(
      'button, a[href], [role="button"], [role="img"][tabindex], [tabindex="0"]',
    );
    return [...controls]
      .filter((each) => {
        if (each.closest('[aria-hidden="true"], [inert], [data-slot="tooltip-content"]'))
          return false;
        if (each.matches(".cm-content, [role=row], [role=rowgroup], [role=tree], [role=grid]"))
          return false;
        const box = each.getBoundingClientRect();
        const style = getComputedStyle(each);
        if (box.width < 2 || style.visibility === "hidden" || style.opacity === "0") return false;
        return cryptic.test(each.innerText.trim());
      })
      .filter((each) => {
        const named =
          (each.getAttribute("aria-label") ?? "") !== "" || each.hasAttribute("aria-labelledby");
        // the app's tooltip trigger, or the output viewer's icon button with the viewer's own tooltip
        const tipped =
          each.closest('[data-grace-area-trigger], [data-part="icon-button"]') !== null;
        return !named || !tipped;
      })
      .map((each) => each.getAttribute("aria-label") ?? each.outerHTML.slice(0, 120));
  });
  expect(untipped).toEqual([]);
}

/** The run fact of cell `n` ("ok", "error", "running", …). */
export const runOf = (page: Page, n: number): Locator => cell(page, n).getByTestId("run-fact");
