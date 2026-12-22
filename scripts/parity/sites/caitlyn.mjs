import { expect } from "@playwright/test";

const EMAIL = "mailto:caitlyn@holland.vip";
const CRASH = "PARITY_RENDER_CRASH";

async function followNavigation(page, url, mobile) {
  await page.goto(url);
  const navigation = page.getByRole("navigation");
  for (const name of ["About", "Skills", "Experience", "Leadership", "Contact"]) {
    if (mobile) await navigation.getByRole("button", { name: "Open menu" }).click();
    await navigation.getByRole("link", { name, exact: true }).click();
    await expect(page.locator(`#${name.toLowerCase()}`)).toBeInViewport();
  }
}

async function chooseTheme(page, url, theme) {
  await page.goto(url);
  await page.getByRole("button", { name: `Activate ${theme} mode` }).click();
  await expect(page.locator("html")).toHaveClass(new RegExp(theme));
  await page.waitForLoadState("networkidle");
  await page.reload();
  await expect(page.locator("html")).toHaveClass(new RegExp(theme));
}

/**
 * Crashes the navigation while it renders, by patching one chunk for this page only, then clears
 * the fault and retries. The site's benchmarks/csp-error-boundary.mjs uses the same seam.
 */
async function crashAndRecover(page, url) {
  const label = '"Open menu"';
  let patched = 0;
  await page.addInitScript(() => {
    window.parityCrash = true;
  });
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (!body.includes(label)) return route.fulfill({ response });
    patched += 1;
    return route.fulfill({
      response,
      body: body.replace(
        label,
        `(()=>{if(window.parityCrash)throw new Error("${CRASH}");return ${label}})()`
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
  await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
}

/** What a baseline of caitlyn.holland.vip covers, and how to exercise the site in a browser. */
export const caitlyn = {
  liveUrl: "https://caitlyn.holland.vip",
  repository: "jwh3times/caitlyn-holland-vip",

  pages: ["/", "/404", "/_not-found"],
  variants: [
    "/?utm_source=parity",
    "/index",
    "/index.html",
    "/index/",
    "/404.html",
    "/404/",
    "/_not-found.html",
    "/_not-found/",
  ],
  missing: [
    "/__parity-missing__",
    "/__parity-missing__/",
    "/__parity-missing__.html",
    "/nested/__parity-missing__",
    "/__parity-missing__.png",
    "/_next/static/chunks/__parity-missing__.js",
    // Hosting configuration, consumed by the platform and never served.
    "/_headers",
  ],
  files: [
    "/apple-touch-icon.png",
    "/favicon.ico",
    "/icon-192.png",
    "/icon-512.png",
    "/icon-maskable-512.png",
    "/icon.svg",
    "/manifest.json",
    "/og-image.png",
    "/robots.txt",
    "/sitemap.xml",
  ],
  /** React flight payloads: their bytes name the build, so only their responses are compared. */
  payloads: [
    "/index.txt",
    "/_not-found.txt",
    "/__next.__PAGE__.txt",
    "/__next._tree.txt",
    "/_not-found/__next._tree.txt",
    "/_not-found/__next._not-found.__PAGE__.txt",
  ],
  /** Text that follows the build date rather than the content. */
  dynamicText: [{ name: "copyright year", pattern: "© \\d{4}" }],
  masks: [
    { selector: "footer p:nth-of-type(2)", reason: "the copyright year follows the build date" },
    {
      selector: "#experience fieldset",
      reason: "the timeline is drawn to scale up to the build month",
    },
  ],

  checks: [
    {
      name: "navigation reaches every section on desktop",
      run: ({ page, url }) => followNavigation(page, url, false),
    },
    {
      name: "navigation reaches every section on mobile",
      viewport: "mobile",
      run: ({ page, url }) => followNavigation(page, url, true),
    },
    {
      name: "a light visitor's dark choice survives a reload",
      run: ({ page, url }) => chooseTheme(page, url, "dark"),
    },
    {
      name: "a dark visitor's light choice survives a reload",
      colorScheme: "dark",
      run: ({ page, url }) => chooseTheme(page, url, "light"),
    },
    {
      name: "contact topics address the email",
      run: async ({ page, url }) => {
        await page.goto(url);
        const email = page.getByRole("link", { name: "Send Me an Email" });
        await expect(email).toHaveAttribute("href", `${EMAIL}?subject=Just%20saying%20hi`);
        await page.getByRole("button", { name: "Women in tech" }).press("Enter");
        await expect(email).toHaveAttribute("href", `${EMAIL}?subject=Women%20in%20tech`);
      },
    },
    {
      name: "the hero word and fun facts step through every entry",
      run: async ({ page, url }) => {
        await page.goto(url);
        const word = page.getByRole("button", { name: "Next word" });
        const fact = page.getByRole("button", { name: "Tell me something fun" });
        const facts = page.locator("section", { has: fact }).getByRole("status");
        for (const [button, text, count] of [
          [word, word, 7],
          [fact, facts, 4],
        ]) {
          const first = await text.innerText();
          const seen = new Set();
          for (let step = 0; step < count; step += 1) {
            seen.add(await text.innerText());
            await button.click();
          }
          expect(seen.size).toBe(count);
          await expect(text).toHaveText(first, { useInnerText: true });
        }
      },
    },
    {
      name: "the experience timeline shows one role or all of them",
      run: async ({ page, url }) => {
        await page.goto(url);
        const experience = page.locator("#experience");
        const roles = experience.getByRole("article");
        const years = experience.getByRole("radio");
        await expect(years).toHaveCount(4);
        const shown = new Set();
        for (const year of await years.all()) {
          // The radio itself is visually hidden behind its label.
          await year.check({ force: true });
          await expect(roles).toHaveCount(1);
          shown.add(await roles.innerText());
        }
        expect(shown.size).toBe(4);
        await experience.getByRole("button", { name: "Show all roles" }).click();
        await expect(roles).toHaveCount(4);
        await expect(years.first()).toBeDisabled();
      },
    },
    {
      name: "leadership filters show the entries they count",
      run: async ({ page, url }) => {
        await page.goto(url);
        const leadership = page.locator("#leadership");
        const filters = leadership.getByRole("group", { name: "Filter leadership" });
        await expect(filters.getByRole("button")).toHaveCount(4);
        for (const filter of await filters.getByRole("button").all()) {
          await filter.click();
          await expect(filter).toHaveAttribute("aria-pressed", "true");
          const count = Number(/\d+$/.exec((await filter.innerText()).trim())[0]);
          await expect(leadership.getByRole("listitem")).toHaveCount(count);
        }
      },
    },
    {
      name: "strengths flip and leadership practices explain themselves",
      run: async ({ page, url }) => {
        await page.goto(url);
        const strengths = page.getByRole("list", { name: "CliftonStrengths" });
        await expect(strengths.getByRole("button")).toHaveCount(5);
        for (const card of await strengths.getByRole("button").all()) {
          await card.click();
          await expect(card).toHaveAttribute("aria-pressed", "true");
        }
        const practices = page.getByRole("group", { name: "How I lead" }).getByRole("button");
        const explanations = new Set();
        for (const practice of await practices.all()) {
          await practice.click();
          await expect(practice).toHaveAttribute("aria-pressed", "true");
          explanations.add(await page.locator("#about").getByRole("status").innerText());
        }
        expect(explanations.size).toBeGreaterThan(1);
        expect(explanations.size).toBe(await practices.count());
      },
    },
    {
      name: "back to top returns focus and scroll",
      run: async ({ page, url }) => {
        await page.goto(url);
        const link = page.getByRole("link", { name: "Back to top" });
        await link.scrollIntoViewIfNeeded();
        await link.press("Enter");
        await expect(page.locator("#top")).toBeFocused();
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
      },
    },
    {
      name: "content is readable without JavaScript",
      javaScript: false,
      // With scripting off, Chromium itself cancels the page's script preloads.
      allowProblems: /_next\/static\/chunks\/[\w-]+\.js csp$/,
      run: async ({ page, url }) => {
        await page.goto(url);
        await expect(page.getByRole("heading", { level: 1 })).toContainText("Caitlyn Holland");
        await expect(page.locator("main > section")).toHaveCount(7);
        for (const section of await page.locator("main > section").all()) {
          await expect(section).toBeVisible();
        }
        await expect(page.locator("#experience").getByRole("article")).toHaveCount(4);
        await expect(page.locator("#leadership").getByRole("listitem")).toHaveCount(9);
      },
    },
    {
      name: "a missing page leads home",
      allowProblems: /status of 404/,
      run: async ({ page, url }) => {
        const response = await page.goto(`${url}/__parity-missing__`);
        expect(response.status()).toBe(404);
        await expect(page.getByRole("heading", { name: "Page Not Found" })).toBeVisible();
        await page.getByRole("link", { name: "Back to Home" }).click();
        await expect(page.getByRole("heading", { level: 1 })).toContainText("Caitlyn Holland");
      },
    },
    {
      name: "the error page recovers from a crash",
      viewport: "mobile",
      allowProblems: new RegExp(CRASH),
      run: ({ page, url }) => crashAndRecover(page, url),
    },
  ],
};
