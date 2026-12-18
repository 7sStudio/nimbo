// Journey: workbench chrome alignment across the left activity rail, side panel header,
// notebook tab strip, toolbar row, inspector header, and collapsed inspector rail in both themes.
import { axeClean } from "./cells.js";
import { expect, setTheme, test } from "./world.js";

test("icon rail, panel headers, notebook tabs, and toolbar align cleanly in light and dark themes", async ({
  page,
  world,
}) => {
  await world.jsnb("notebook", "create", "--path", "second.nimbo.ts");
  await world.open(page);

  await expect(page.locator('[data-testid="notebook-tabs"]')).toBeVisible();
  await expect(page.locator('[data-part="notebook-tab"]')).toHaveCount(2);

  const metrics = await page.evaluate(() => {
    const box = (selector: string) => {
      const el = document.querySelector(selector);
      if (el === null) return null;
      const rect = el.getBoundingClientRect();
      return {
        top: Math.round(rect.top * 10) / 10,
        bottom: Math.round(rect.bottom * 10) / 10,
        left: Math.round(rect.left * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
      };
    };
    return {
      railFirst: box('[data-rail="explorer"] button'),
      sideHeader: box("#side header"),
      inspectorHeader: box("#inspector header"),
      tabStrip: box('[data-testid="notebook-tabs"]'),
      firstTab: box('[data-part="notebook-tab"]'),
      firstTabIcon: box('[data-part="notebook-tab"] svg'),
      toolbar: box('[data-testid="notebook-toolbar"]'),
      toolbarFirstIcon: box('[data-testid="toolbar-add-server"] svg'),
    };
  });

  expect(metrics.railFirst).not.toBeNull();
  expect(metrics.sideHeader).not.toBeNull();
  expect(metrics.inspectorHeader).not.toBeNull();
  expect(metrics.tabStrip).not.toBeNull();
  expect(metrics.firstTab).not.toBeNull();
  expect(metrics.firstTabIcon).not.toBeNull();
  expect(metrics.toolbar).not.toBeNull();
  expect(metrics.toolbarFirstIcon).not.toBeNull();

  // Top edge and row height stay flush across rail, Explorer header, tab strip, and Inspector header.
  expect(metrics.railFirst?.top).toBe(metrics.sideHeader?.top);
  expect(metrics.railFirst?.top).toBe(metrics.tabStrip?.top);
  expect(metrics.railFirst?.top).toBe(metrics.inspectorHeader?.top);
  expect(metrics.railFirst?.height).toBe(metrics.sideHeader?.height);
  expect(metrics.railFirst?.height).toBe(metrics.tabStrip?.height);
  expect(metrics.railFirst?.height).toBe(metrics.inspectorHeader?.height);

  // First tab starts flush with the toolbar left edge and aligns its icon with the first toolbar icon.
  expect(metrics.firstTab?.left).toBe(metrics.toolbar?.left);
  expect(
    Math.abs((metrics.firstTabIcon?.left ?? 0) - (metrics.toolbarFirstIcon?.left ?? 0)),
  ).toBeLessThanOrEqual(1);

  // Collapsed Inspector rail shares the same top edge and height as the left activity rail.
  await page.locator('[data-hide="inspector"]').click();
  await expect(page.locator('[data-slot="inspector-rail"] button').first()).toBeVisible();
  const railComparison = await page.evaluate(() => {
    const left = document.querySelector('[data-rail="explorer"] button')?.getBoundingClientRect();
    const right = document
      .querySelector('[data-slot="inspector-rail"] button')
      ?.getBoundingClientRect();
    return left && right
      ? {
          leftTop: left.top,
          rightTop: right.top,
          leftHeight: left.height,
          rightHeight: right.height,
        }
      : null;
  });
  expect(railComparison).not.toBeNull();
  expect(railComparison?.rightTop).toBe(railComparison?.leftTop);
  expect(railComparison?.rightHeight).toBe(railComparison?.leftHeight);
  await page.locator('[data-switch="inspector"]').click();

  // Switching tabs updates active state cleanly and stays axe-clean in both light and dark themes.
  const secondTab = page.locator('[data-part="notebook-tab"][data-notebook="second.nimbo.ts"]');
  await secondTab.locator("button").first().click();
  await expect(secondTab).toHaveAttribute("data-active", "true");
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  await axeClean(page);

  await setTheme(page, "Dark");
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  await axeClean(page);

  // Navigate to Home and verify the shared shell keeps the exact same rail position and header alignment.
  await page.getByTestId("wordmark").click();
  await expect(page.getByTestId("summary")).toBeVisible();
  const homeMetrics = await page.evaluate(() => {
    const box = (selector: string) => {
      const el = document.querySelector(selector);
      if (el === null) return null;
      const rect = el.getBoundingClientRect();
      return {
        top: Math.round(rect.top * 10) / 10,
        left: Math.round(rect.left * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
      };
    };
    return {
      railFirst: box('[data-rail="explorer"]'),
      sideHeader: box("#side header"),
    };
  });
  expect(homeMetrics.railFirst).not.toBeNull();
  expect(homeMetrics.sideHeader).not.toBeNull();
  expect(homeMetrics.railFirst?.top).toBe(metrics.railFirst?.top);
  expect(homeMetrics.railFirst?.left).toBe(metrics.railFirst?.left);
  expect(homeMetrics.railFirst?.height).toBe(metrics.railFirst?.height);
  expect(homeMetrics.railFirst?.top).toBe(homeMetrics.sideHeader?.top);
  expect(homeMetrics.railFirst?.height).toBe(homeMetrics.sideHeader?.height);
  await axeClean(page);
});
