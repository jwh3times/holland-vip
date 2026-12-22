import { expect } from "@playwright/test";

const CRASH = "PARITY_RENDER_CRASH";

/**
 * A browser check that crashes the page while it renders, by patching one chunk for this page only,
 * then clears the fault and retries.
 *
 * @param {object} site
 * @param {string} site.expression code the page evaluates while it renders, found in one chunk only
 * @param {(page: import("@playwright/test").Page) => import("@playwright/test").Locator} site.recovered
 *   what is visible again after the retry
 * @param {"desktop" | "mobile"} [site.viewport]
 */
export function crashCheck({ expression, recovered, viewport }) {
  return {
    name: "the error page recovers from a crash",
    viewport,
    allowProblems: new RegExp(CRASH),
    run: async ({ page, url }) => {
      let patched = 0;
      await page.addInitScript(() => {
        window.parityCrash = true;
      });
      await page.route("**/_next/static/chunks/*.js", async (route) => {
        const response = await route.fetch();
        const body = await response.text();
        if (!body.includes(expression)) return route.fulfill({ response });
        patched += 1;
        return route.fulfill({
          response,
          body: body.replace(
            expression,
            `(()=>{if(window.parityCrash)throw new Error("${CRASH}");return ${expression}})()`
          ),
        });
      });
      await page.goto(url);
      await expect(page.getByRole("heading", { name: "Something went wrong!" })).toBeVisible();
      expect(patched).toBe(1);
      await page.evaluate(() => {
        window.parityCrash = false;
      });
      await page.getByRole("button", { name: "Try Again" }).click();
      await expect(recovered(page)).toBeVisible();
    },
  };
}
