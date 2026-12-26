import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect } from "../test.ts";

export const NARROW = { width: 320, height: 640 };

/** Check a page automatically, and that everything fits on a narrow screen. */
export async function checkAccessibility(page: Page, { hasSuggestions = false } = {}) {
  const results = await new AxeBuilder({ page })
    // Base UI hides the rest of the page while a field has suggestions. Leaving the field ends that.
    .disableRules(hasSuggestions ? ["aria-hidden-focus"] : [])
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations).toEqual([]);

  const size = page.viewportSize();
  await page.setViewportSize(NARROW);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(NARROW.width);
  if (size) {
    await page.setViewportSize(size);
  }
}
