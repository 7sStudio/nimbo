// Responsiveness & IntelliSense regression guard: ensures no WebSocket RPC flood on open,
// cell menus and type dropdowns open promptly, the Packages panel and page reload work without
// freezing, and live-typed dot-completion offers TypeScript members.
import { expect, test } from "./world.js";

test("menus, Packages panel, reload, and dot-completion stay responsive with no RPC storm", async ({
  world,
  page,
}) => {
  await world.jsnb("cell", "add", "-n", "demo.jsnb", "--type", "markdown", "--source", "# Hello");
  await world.jsnb("cell", "add", "-n", "demo.jsnb", "--type", "server", "--source", "");

  let agentProvidersCount = 0;
  let agentStateCount = 0;
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("websocket", (ws) => {
    ws.on("framesent", (frame) => {
      const text = String(frame.payload);
      if (text.includes('"agent.providers"')) agentProvidersCount += 1;
      if (text.includes('"agent.state"')) agentStateCount += 1;
    });
  });

  await world.open(page);
  await expect(page.locator('[data-testid="cell-list"] > li')).toHaveCount(2);

  // 1. First click on the 3-dots menu opens promptly.
  const firstCell = page.locator('[data-testid="cell-list"] > li').first();
  await firstCell.hover();
  await firstCell.locator('[data-part="more"]').click();
  await expect(page.locator('[role="menu"]')).toBeVisible({ timeout: 5000 });
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="menu"]')).toBeHidden();

  // 2. First click on the cell type chip opens promptly.
  await firstCell.locator('[data-testid="type-chip"]').click();
  await expect(page.locator('[role="menu"]')).toBeVisible({ timeout: 5000 });
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="menu"]')).toBeHidden();

  // 3. Packages side panel opens cleanly.
  await page
    .locator('[data-rail="packages"] button, button[aria-label="Packages"]')
    .first()
    .click();
  await expect(page.getByRole("heading", { level: 2, name: "Packages" })).toBeVisible({
    timeout: 5000,
  });

  // 4. Reload completes promptly and never freezes.
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-testid="cell-list"] > li')).toHaveCount(2, { timeout: 5000 });

  // 5. Live-typing a list variable followed by `.` triggers TypeScript IntelliSense.
  const serverCell = page.locator('[data-testid="cell-list"] > li').nth(1);
  await serverCell.locator(".cm-content").click();
  await page.keyboard.type("const items = [1, 2, 3];", { delay: 10 });
  await page.keyboard.press("Enter");
  await page.keyboard.type("items.", { delay: 10 });

  const popup = page.locator(".cm-tooltip-autocomplete");
  await expect(popup).toBeVisible({ timeout: 5000 });
  const options = await popup.locator("li").allTextContents();
  expect(options.some((item) => item.startsWith("map"))).toBe(true);
  expect(options.some((item) => item.startsWith("filter"))).toBe(true);

  // 6. Idle WebSocket guard: trigger a real mirror update round-trip so any reactive RPC storm
  // would fire deterministically; agent hydration must run at most once per page load (initial + reload = 2).
  await page.keyboard.press("Escape");
  await world.jsnb("cell", "add", "-n", "demo.jsnb", "--type", "server", "--source", "42");
  await expect(page.locator('[data-testid="cell-list"] > li')).toHaveCount(3, { timeout: 5000 });
  expect(agentProvidersCount).toBeLessThanOrEqual(2);
  expect(agentStateCount).toBeLessThanOrEqual(2);
  expect(pageErrors).toEqual([]);
});
