// Tests jsnb/no-flaky-timing with ESLint's RuleTester: blind waitForTimeout sleeps and wall-clock
// upper-bound assertions are rejected while deterministic bounds and lower-bound checks pass.
import { RuleTester } from "eslint";
import { describe, it } from "vitest";

import { noFlakyTiming } from "./no-flaky-timing.js";

const tester = new RuleTester({ languageOptions: { ecmaVersion: 2024, sourceType: "module" } });
const testFile = "/repo/packages/ui/e2e/sample.spec.ts";

describe("jsnb/no-flaky-timing", () => {
  it("allows non-timing upper bounds, lower bounds, observable waits, and inline disables", () => {
    tester.run("no-flaky-timing", noFlakyTiming, {
      valid: [
        { filename: testFile, code: "expect(bytes).toBeLessThan(20_480);" },
        { filename: testFile, code: "expect(items.length).toBeLessThanOrEqual(10);" },
        { filename: testFile, code: "expect(widthOf(forms)).toBeLessThanOrEqual(340);" },
        { filename: testFile, code: "expect(await buildCpuUntil(pause(300))).toBeLessThan(0.1);" },
        {
          filename: testFile,
          code: "expect(performance.now() - start).toBeGreaterThanOrEqual(25);",
        },
        { filename: testFile, code: "expect(Date.now() - start).toBeGreaterThan(0);" },
        { filename: testFile, code: "expect(performance.now() - start).not.toBeLessThan(25);" },
        { filename: testFile, code: "expect(elapsed).toBeGreaterThan(0);" },
        {
          filename: testFile,
          code: "await expect(page.locator('#ok')).toBeVisible({ timeout: 2000 });",
        },
        {
          filename: testFile,
          code: "const deadline = Date.now() + 5000; const count = runUntil(deadline); expect(count).toBeLessThan(10);",
        },
        {
          filename: testFile,
          code: "const stats = { startedAt: Date.now(), count: 3 }; expect(stats.count).toBeLessThan(10);",
        },
        {
          filename: testFile,
          code: "const { count } = { startedAt: Date.now(), count: 3 }; expect(count).toBeLessThan(10);",
        },
        {
          filename: testFile,
          code: "/* eslint-disable-next-line rule-to-test/no-flaky-timing -- intentional debounce spacing */\nawait page.waitForTimeout(450);",
        },
      ],
      invalid: [],
    });
  });

  it("rejects waitForTimeout calls on pages and frames", () => {
    tester.run("no-flaky-timing", noFlakyTiming, {
      valid: [],
      invalid: [
        {
          filename: testFile,
          code: "await page.waitForTimeout(1000);",
          errors: [{ messageId: "waitForTimeout" }],
        },
        {
          filename: testFile,
          code: "await frame.waitForTimeout(250);",
          errors: [{ messageId: "waitForTimeout" }],
        },
        {
          filename: testFile,
          code: 'await page["waitForTimeout"](500);',
          errors: [{ messageId: "waitForTimeout" }],
        },
        {
          filename: testFile,
          code: "await page?.waitForTimeout(500);",
          errors: [{ messageId: "waitForTimeout" }],
        },
      ],
    });
  });

  it("rejects direct and scope-tracked wall-clock upper-bound assertions", () => {
    tester.run("no-flaky-timing", noFlakyTiming, {
      valid: [],
      invalid: [
        {
          filename: testFile,
          code: "const start = performance.now(); expect(performance.now() - start).toBeLessThan(1000);",
          errors: [{ messageId: "wallClockBound" }],
        },
        {
          filename: testFile,
          code: "const t0 = Date.now(); expect(Date.now() - t0).toBeLessThanOrEqual(1500);",
          errors: [{ messageId: "wallClockBound" }],
        },
        {
          filename: testFile,
          code: "const t0 = performance.now(); const dt = performance.now() - t0; expect(dt).toBeLessThan(500);",
          errors: [{ messageId: "wallClockBound" }],
        },
        {
          filename: testFile,
          code: "const t0 = Date.now(); const t1 = Date.now(); expect(t1 - t0).toBeLessThan(500);",
          errors: [{ messageId: "wallClockBound" }],
        },
        {
          filename: testFile,
          code: "let took = 0; const t0 = performance.now(); took = performance.now() - t0; expect(took).toBeLessThan(100);",
          errors: [{ messageId: "wallClockBound" }],
        },
        {
          filename: testFile,
          code: "const { heldMs } = timed(() => run()); expect(heldMs).toBeLessThan(50);",
          errors: [{ messageId: "wallClockBound" }],
        },
        {
          filename: testFile,
          code: "expect(elapsed).toBeLessThanOrEqual(200);",
          errors: [{ messageId: "wallClockBound" }],
        },
        {
          filename: testFile,
          code: "expect(result.elapsedMs).toBeLessThan(200);",
          errors: [{ messageId: "wallClockBound" }],
        },
        {
          filename: testFile,
          code: "const timing = { ms: performance.now() - start }; expect(timing.ms).toBeLessThan(100);",
          errors: [{ messageId: "wallClockBound" }],
        },
        {
          filename: testFile,
          code: "const t0 = process.hrtime.bigint(); expect(Number(process.hrtime.bigint() - t0) / 1e6).toBeLessThan(200);",
          errors: [{ messageId: "wallClockBound" }],
        },
        {
          filename: testFile,
          code: "expect.soft(Date.now() - t0).toBeLessThan(1000);",
          errors: [{ messageId: "wallClockBound" }],
        },
        {
          filename: testFile,
          code: "await expect(Promise.resolve(performance.now() - start)).resolves.toBeLessThan(1000);",
          errors: [{ messageId: "wallClockBound" }],
        },
      ],
    });
  });
});
