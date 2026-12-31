import { expect } from "@playwright/test";
import { parseSecurityTxt, requireSecurityTxt } from "../../check-production-smoke.mjs";
import { crashCheck } from "../crash-check.mjs";

const SECTIONS = {
  "projects/": "projects",
  "career.log": "career",
  "impact.diff": "impact",
  "work/": "work",
  "contact.sh": "contact",
};
const HOBBY_PROJECTS = ["Nearcited", "causet", "Magic Agenda", "Press"];
/** The last line the hero's terminal types. */
const LAST_LINE = "and piloting Claude Code + spec-driven dev.";

const themeToggle = (page) => page.getByRole("button", { name: /^Theme:/ });
/** The toggle gets its label on mount, so this also waits until the page has hydrated. */
const hydrated = (page) => expect(themeToggle(page)).toBeVisible();

async function followNavigation({ page, url }) {
  await page.goto(url);
  const navigation = page.getByRole("navigation", { name: "Sections" });
  await expect(navigation.getByRole("link")).toHaveCount(Object.keys(SECTIONS).length);
  for (const [name, id] of Object.entries(SECTIONS)) {
    await navigation.getByRole("link", { name, exact: true }).click();
    await expect(page.locator(`section#${id}`)).toBeInViewport();
  }
  await page.getByRole("banner").getByRole("link", { name: /:~$/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeInViewport();
}

/** The toggle cycles auto, dark, light. */
async function chooseTheme({ page, url }, theme) {
  const isDark = (dark) =>
    dark
      ? expect(page.locator("html")).toHaveClass(/\bdark\b/)
      : expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await page.goto(url);
  await expect(themeToggle(page)).toHaveText(/auto/);
  await isDark(theme === "light");
  for (let click = 0; click < (theme === "dark" ? 1 : 2); click += 1) {
    await themeToggle(page).click();
  }
  for (const reload of [false, true]) {
    if (reload) {
      await page.waitForLoadState("networkidle");
      await page.reload();
    }
    await expect(themeToggle(page)).toHaveText(new RegExp(theme));
    await isDark(theme === "dark");
    await expect(page.getByRole("contentinfo")).toContainText(`UTF-8 · LF · ${theme}`);
  }
}

/** Lets a check read a colour as it is painted, whatever notation the stylesheet uses. */
const exposePaint = (page) =>
  page.addInitScript(() => {
    window.parityPaint = (colour) => {
      const context = new OffscreenCanvas(1, 1).getContext("2d");
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].join(" ");
    };
  });

/**
 * The screenshots mask the heatmap, whose cells change daily, so its fills are recorded here: one
 * colour per level, and the empty level only on days without a contribution.
 */
async function readHeatmap({ page, url }) {
  await exposePaint(page);
  await page.goto(url);
  const region = page.getByRole("region", { name: "Contribution heatmap" });
  await region.scrollIntoViewIfNeeded();
  await expect(
    region.getByRole("img", { name: /contributions in the last 12 months/ })
  ).toBeVisible();
  const cells = await region.locator("[data-level]").evaluateAll((elements) =>
    elements.map((element) => ({
      level: element.dataset.level,
      quiet: element.title.startsWith("0 on "),
      fill: window.parityPaint(getComputedStyle(element).backgroundColor),
    }))
  );
  const fills = {};
  for (const { level, quiet, fill } of cells) {
    expect(quiet).toBe(level === "0");
    fills[level] ??= fill;
    expect(fill).toBe(fills[level]);
  }
  expect(Object.keys(fills).sort()).toEqual(["0", "1", "2", "3", "4"]);
  expect(new Set(Object.values(fills)).size).toBe(5);
  return { fills };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The screenshots mask the timeline, which is drawn to scale up to the build month, so its drawing
 * is checked here: against its own year labels, every bar must span the dates the log gives.
 */
async function readTimeline({ page, url }) {
  await exposePaint(page);
  await page.goto(url);
  await hydrated(page);
  await page.getByRole("list", { name: "Career timeline" }).scrollIntoViewIfNeeded();
  const { labels, rows } = await page.evaluate(() => {
    const list = document.querySelector('ul[aria-label="Career timeline"]');
    const periods = document.querySelectorAll('ol[aria-label="Career log"] button');
    const box = (element) => element.getBoundingClientRect();
    return {
      labels: [...list.nextElementSibling.querySelectorAll("span:not(:has(*))")]
        .filter((label) => /^\d{4}$/.test(label.textContent))
        .map((label) => ({
          year: Number(label.textContent),
          x: (box(label).left + box(label).right) / 2,
        })),
      rows: [...list.querySelectorAll("button")].map((button, index) => {
        const lines = [...button.lastElementChild.children];
        const bar = lines.pop();
        const style = getComputedStyle(bar);
        return {
          company: button.querySelector("span > span").textContent,
          period: periods[index].textContent,
          left: box(bar).left,
          right: box(bar).right,
          height: box(bar).height,
          end: box(button.lastElementChild).right,
          gridlines: lines.map((line) => box(line).left),
          fill: window.parityPaint(style.backgroundColor),
          outline: window.parityPaint(style.borderTopColor),
        };
      }),
    };
  });
  const [first, last] = [labels[0], labels.at(-1)];
  const at = (month, year) =>
    first.x +
    ((year + MONTHS.indexOf(month) / 12 - first.year) * (last.x - first.x)) /
      (last.year - first.year);
  /** Bars stop 2px short of their end date, and boxes land on fractions of a pixel. */
  const near = (actual, expected) => expect(Math.abs(actual - expected)).toBeLessThan(4);

  expect(rows).toHaveLength(4);
  const colours = {};
  for (const { company, period, left, right, height, end, gridlines, fill, outline } of rows) {
    const [, from, fromYear, to, toYear] =
      /([A-Z][a-z]{2}) (\d{4}) - (?:Present|([A-Z][a-z]{2}) (\d{4}))/.exec(period);
    near(left, at(from, Number(fromYear)));
    if (to) near(right, at(to, Number(toYear)));
    else expect(right).toBeLessThan(end);
    expect(right).toBeGreaterThan(left);
    expect(height).toBe(20);
    expect(gridlines).toHaveLength(labels.length);
    for (const [index, line] of gridlines.entries()) near(line, labels[index].x);
    colours[company] = { fill, outline };
  }
  return { colours };
}

/** The comparison masks the numbers that follow the build date, so they are checked against it. */
async function agreeWithBuildDate({ page, url }) {
  const sitemap = await (await page.request.get(`${url}/sitemap.xml`)).text();
  const built = Number(/<lastmod>(\d{4})-/.exec(sitemap)[1]);
  const experience = built - 2013;
  await page.goto(url);
  await expect(page.getByRole("contentinfo")).toContainText(`© ${built} Holland`);
  await expect(page.locator("#top")).toContainText(`${experience}yin production`);
  const metadata = await page
    .locator("meta[content]")
    .evaluateAll((elements) => elements.map(({ content }) => content));
  for (const text of [metadata.join(" "), await page.locator("main").innerText()]) {
    const years = text.match(/\b\d+ years\b/g) ?? [];
    expect(new Set(years)).toEqual(new Set([`${experience} years`]));
  }
}

/** What a baseline of holland.vip covers, and how to exercise the site in a browser. */
export const hollandVip = {
  liveUrl: "https://holland.vip",
  homeTitle: "Jerry Holland | Senior Software Engineer",
  repository: "jwh3times/holland-vip",
  /** Other addresses that must lead to the same path on the live domain. */
  aliases: [
    "https://www.holland.vip/",
    "http://www.holland.vip/",
    "https://www.holland.vip/404?utm_source=parity",
  ],
  /** The build bakes in the Hobby Projects' repositories and the Contribution Activity. */
  githubData: true,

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
    // Folders of files, with no page of their own.
    "/projects",
    "/.well-known/",
    // Hosting configuration, consumed by the platform and never served.
    "/_headers",
  ],
  files: [
    "/.well-known/security.txt",
    "/apple-touch-icon.png",
    "/favicon.ico",
    "/icon-192.png",
    "/icon-512.png",
    "/icon-maskable-512.png",
    "/icon.svg",
    "/manifest.json",
    "/og-image.png",
    "/projects/causet.png",
    "/projects/magic-agenda.png",
    "/projects/nearcited.png",
    "/projects/press.png",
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
  /** Text that follows the build date or GitHub rather than the content. */
  dynamicText: [
    { name: "copyright year", pattern: "© \\d{4}" },
    { name: "years of experience", pattern: "\\b\\d+ y(?:ears)?\\b" },
    { name: "current role's duration", pattern: "(?<=click a company SoftPro )\\d+(?:y|mo)\\b" },
    { name: "repository data", pattern: "(?:★ [\\d,]+ · )?pushed \\d{4}-\\d{2}-\\d{2}" },
    { name: "contribution count", pattern: "\\b[\\d,]+(?= contributions\\b)" },
  ],
  masks: [
    { selector: '[data-testid="terminal-clock"]', reason: "the hero's clock shows the time" },
    {
      selector: '#top div:has(> div > div:text-is("contributions / 12mo"))',
      reason: "the hero's stats follow the build date and GitHub",
    },
    {
      selector: '#projects article span:text-matches("pushed \\\\d{4}-")',
      reason: "each card's stars and last push come from GitHub",
    },
    {
      selector: 'ul[aria-label="Career timeline"], ul[aria-label="Career timeline"] + div',
      reason: "the timeline is drawn to scale up to the build month",
    },
    {
      selector: '#career span:text-matches("^[\\\\d,]+ contributions$")',
      reason: "the total comes from GitHub",
    },
    {
      selector: '[aria-label="Contribution heatmap"]',
      reason: "the cells come from GitHub",
    },
    {
      selector: 'footer span:text-matches("^© ")',
      reason: "the copyright year follows the build date",
    },
  ],

  /**
   * A calendar needs one more column when its last week is a new one, and its square cells then make
   * the heatmap shorter. A mask cannot hide that, so the masked box keeps one height.
   */
  screenshotStyle: '[aria-label="Contribution heatmap"] { height: 150px; }',

  checks: [
    { name: "navigation reaches every section on desktop", run: followNavigation },
    {
      name: "navigation reaches every section on mobile",
      viewport: "mobile",
      run: followNavigation,
    },
    {
      name: "a light visitor's dark choice survives a reload",
      run: (session) => chooseTheme(session, "dark"),
    },
    {
      name: "a dark visitor's light choice survives a reload",
      colorScheme: "dark",
      run: (session) => chooseTheme(session, "light"),
    },
    {
      name: "the hero links to the projects and the career log",
      run: async ({ page, url }) => {
        for (const [name, id] of [
          ["./see-projects", "projects"],
          ["cat career.log", "career"],
        ]) {
          await page.goto(url);
          await page.getByRole("link", { name, exact: true }).click();
          await expect(page.locator(`section#${id}`)).toBeInViewport();
        }
      },
    },
    {
      name: "an old link to the biography still lands on it",
      run: async ({ page, url }) => {
        await page.goto(`${url}/#about`);
        await expect(page.locator("section#about")).toBeInViewport();
      },
    },
    {
      name: "the hero's terminal types its script beside a running clock",
      run: async ({ page, url }) => {
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.goto(url);
        const clock = page.getByTestId("terminal-clock");
        await expect(clock).toHaveText(/^\d{2}:\d{2}:\d{2}$/);
        const started = await clock.innerText();
        await expect(page.getByTestId("terminal-output")).not.toContainText(LAST_LINE);
        await expect(page.getByTestId("terminal-output")).toContainText(LAST_LINE, {
          timeout: 25_000,
        });
        expect(await clock.innerText()).not.toBe(started);
      },
    },
    {
      name: "hobby projects load their screenshots and replay their sample output",
      run: async ({ page, url }) => {
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.goto(url);
        await hydrated(page);
        await expect(page.locator("#projects").getByRole("article")).toHaveCount(4);
        for (const name of HOBBY_PROJECTS) {
          const card = page.locator("#projects").getByRole("article", { name });
          await card.scrollIntoViewIfNeeded();
          await expect
            .poll(() => card.getByRole("img").evaluate((image) => image.naturalWidth))
            .toBe(1600);
          const last = card.getByTestId("sample-output").locator("[data-line]").last();
          await expect(last).toHaveAttribute("data-line", "idle");
          await card.getByRole("link", { name: `open ${name}` }).focus();
          await expect(last).toHaveAttribute("data-line", "hidden");
          await expect(last).toHaveAttribute("data-line", "shown");
        }
      },
    },
    {
      name: "the career timeline and log share one open role",
      run: async ({ page, url }) => {
        await page.goto(url);
        await hydrated(page);
        const rows = page.getByRole("list", { name: "Career timeline" }).getByRole("button");
        const log = page.getByRole("list", { name: "Career log" }).getByRole("button");
        await expect(rows).toHaveCount(4);
        await expect(log).toHaveCount(4);
        await expect(log.first()).toHaveAttribute("aria-expanded", "true");
        for (let role = 3; role >= 0; role -= 1) {
          await rows.nth(role).click();
          for (let other = 0; other < 4; other += 1) {
            await expect(log.nth(other)).toHaveAttribute("aria-expanded", String(other === role));
          }
        }
        await log.first().press("Enter");
        await expect(log.first()).toHaveAttribute("aria-expanded", "false");
      },
    },
    { name: "the career timeline is drawn to scale in the light theme", run: readTimeline },
    {
      name: "the career timeline is drawn to scale in the dark theme",
      colorScheme: "dark",
      run: readTimeline,
    },
    { name: "years follow the build date", run: agreeWithBuildDate },
    { name: "the contribution heatmap is filled by level in the light theme", run: readHeatmap },
    {
      name: "the contribution heatmap is filled by level in the dark theme",
      colorScheme: "dark",
      run: readHeatmap,
    },
    {
      name: "the contribution heatmap scrolls sideways on mobile",
      viewport: "mobile",
      run: async ({ page, url }) => {
        await page.goto(url);
        const region = page.getByRole("region", { name: "Contribution heatmap" });
        await region.scrollIntoViewIfNeeded();
        const hidden = await region.evaluate((element) => {
          element.scrollLeft = element.scrollWidth;
          return element.scrollLeft;
        });
        expect(hidden).toBeGreaterThan(0);
      },
    },
    {
      name: "the security contact is current",
      run: async ({ page, url }) => {
        const response = await page.request.get(`${url}/.well-known/security.txt`);
        expect(response.status()).toBe(200);
        const text = await response.text();
        requireSecurityTxt(text, new Date(), "security.txt");
        return Object.fromEntries(parseSecurityTxt(text));
      },
    },
    {
      name: "content is readable without JavaScript",
      javaScript: false,
      // With scripting off, Chromium itself cancels the page's script preloads.
      allowProblems: /_next\/static\/chunks\/[\w-]+\.js csp$/,
      run: async ({ page, url }) => {
        await page.goto(url);
        await expect(page.getByRole("heading", { level: 1 })).toContainText("Jerry Holland");
        const sections = page.locator("main section[id]");
        await expect(sections).toHaveCount(7);
        for (const section of await sections.all()) await expect(section).toBeVisible();
        await expect(page.locator("#projects").getByRole("article")).toHaveCount(4);
        await expect(
          page.getByRole("list", { name: "Career log" }).getByRole("button")
        ).toHaveCount(4);
        await expect(
          page.locator("#career").getByRole("img", { name: /contributions/ })
        ).toBeVisible();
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
        await expect(page.getByRole("heading", { level: 1 })).toContainText("Jerry Holland");
      },
    },
    crashCheck({
      expression: '"hero-terminal"',
      recovered: (page) => page.getByTestId("hero-terminal"),
    }),
  ],
};
