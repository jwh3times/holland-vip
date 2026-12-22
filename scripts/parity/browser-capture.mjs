import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { mapLimited } from "./pool.mjs";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 } },
  mobile: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};
const SCHEMES = ["light", "dark"];
const CONCURRENCY = 4;
const RUM_PATH = "/cdn-cgi/rum";
/** Web Analytics refuses submissions from any host but the live domain. */
const REFUSED_ANALYTICS = /cloudflareinsights\.com\/cdn-cgi\/rum/;

/** Opens an isolated page that records every error, failed request and policy violation. */
async function openPage(
  browser,
  { viewport = "desktop", colorScheme = "light", javaScript = true }
) {
  const context = await browser.newContext({
    ...VIEWPORTS[viewport],
    colorScheme,
    reducedMotion: "reduce",
    javaScriptEnabled: javaScript,
  });
  await context.addInitScript(() => {
    window.parityViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.parityViolations.push(`${event.effectiveDirective} blocked ${event.blockedURI}`);
    });
  });
  context.setDefaultTimeout(10_000);
  context.setDefaultNavigationTimeout(30_000);
  const page = await context.newPage();
  const problems = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      problems.push(`console: ${message.text()} (${message.location().url})`);
    }
  });
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "";
    // Leaving a page cancels what it was still loading. A script or font that is really missing
    // also logs a console error, so nothing is lost by ignoring these.
    if (reason === "net::ERR_ABORTED") return;
    problems.push(`request failed: ${request.url()} ${reason}`);
  });
  const violations = () => page.evaluate(() => window.parityViolations);
  return { context, page, problems, violations };
}

/**
 * Scroll the whole page so lazy images and on-scroll effects have run, then return to the top.
 * Sections that skip rendering off screen are rendered first: axe cannot judge what is not painted.
 */
async function settle(page) {
  await page.waitForLoadState("networkidle");
  await page.addStyleTag({ content: "* { content-visibility: visible !important; }" });
  await page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += 600) {
      window.scrollTo(0, y);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    window.scrollTo(0, 0);
    await document.fonts.ready;
    // The network was idle before the scroll, so waiting for it again waits for no lazy image.
    const loaded = [...document.images].map((image) => image.decode().catch(() => undefined));
    await Promise.race([
      Promise.all(loaded),
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ]);
  });
  await page.waitForLoadState("networkidle");
}

function requireNone(label, items) {
  if (items.length > 0) throw new Error(`${label}: ${items.join("; ")}`);
}

/** Loads a page in one theme and viewport, checks it is healthy, and photographs it. */
function pageCheck({ name, path, status, viewport, colorScheme }, { url, profile, directory }) {
  return {
    name: `${name} renders cleanly`,
    viewport,
    colorScheme,
    // The browser reports the document's own 404 as a console error.
    allowProblems: status === 404 ? /status of 404/ : undefined,
    run: async ({ page }) => {
      const response = await page.goto(new URL(path, url).href);
      if (response.status() !== status) throw new Error(`answered ${response.status()}`);
      await settle(page);
      const state = await page.evaluate(() => ({
        brokenImages: [...document.images].filter((i) => !i.naturalWidth).map((i) => i.src),
        fonts: [...document.fonts]
          .filter((font) => font.status === "loaded" && !/ Fallback$/.test(font.family))
          .map((font) => `${font.family} ${font.weight}`),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      }));
      requireNone("broken images", state.brokenImages);
      if (state.overflow > 0) throw new Error(`overflows by ${state.overflow}px`);
      const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      requireNone(
        "accessibility",
        violations.map(({ id, nodes }) => `${id} (${nodes.length})`)
      );
      await page.screenshot({
        path: join(directory, `${name}.png`),
        fullPage: true,
        animations: "disabled",
        style: profile.screenshotStyle,
        mask: profile.masks.map(({ selector }) => page.locator(selector)),
      });
      return { fonts: [...new Set(state.fonts)].sort() };
    },
  };
}

/** Proves the browser enforces the policy: each probe must be refused by the named directive. */
const POLICY_CHECK = {
  name: "content security policy is enforced",
  allowViolations: true,
  allowProblems: /Content Security Policy|violates the following|ERR_BLOCKED_BY_CSP|csp/i,
  run: async ({ page, url, violations }) => {
    await page.goto(url);
    await page.waitForLoadState("networkidle");
    requireNone("violations before probing", await violations());
    await page.evaluate(() => {
      const add = (tag, properties) =>
        document.body.append(Object.assign(document.createElement(tag), properties));
      add("img", { src: URL.createObjectURL(new Blob(["x"], { type: "image/png" })) });
      add("script", { src: "https://example.com/parity-probe.js" });
      const form = Object.assign(document.createElement("form"), { action: "/", method: "post" });
      document.body.append(form);
      form.submit();
    });
    await page.waitForFunction(() => window.parityViolations.length >= 3, null, { timeout: 5000 });
    const refused = (await violations()).map((violation) => violation.split(" ")[0]).sort();
    const expected = ["form-action", "img-src", "script-src-elem"];
    if (refused.join() !== expected.join()) throw new Error(`refused only ${refused.join(", ")}`);
    return { refused };
  },
};

/** The beacon Cloudflare injects, and the submission that proves it reaches Web Analytics. */
const ANALYTICS_CHECK = {
  name: "analytics delivery",
  liveOnly: true,
  run: async ({ page, url }) => {
    // Awaited together, so a page that never loads fails this check instead of the whole capture.
    const [response] = await Promise.all([
      page.waitForResponse((candidate) => new URL(candidate.url()).pathname === RUM_PATH, {
        timeout: 45_000,
      }),
      page.goto(url),
    ]);
    if (!response.ok()) throw new Error(`submission answered ${response.status()}`);
    return { status: response.status() };
  },
};

async function runCheck(browser, check, { url, kind }) {
  const session = await openPage(browser, check);
  try {
    const detail = await check.run({ ...session, url });
    const allowed = [check.allowProblems, kind === "live" ? undefined : REFUSED_ANALYTICS];
    requireNone(
      "problems",
      session.problems.filter((problem) => !allowed.some((pattern) => pattern?.test(problem)))
    );
    if (!check.allowViolations && check.javaScript !== false) {
      requireNone("policy violations", await session.violations());
    }
    return { ok: true, detail: detail ?? null };
  } catch (error) {
    const message = error.message.replace(/\u001b\[\d+m/g, "").replace(/\s+/g, " ");
    return { ok: false, detail: message.slice(0, 300) };
  } finally {
    await session.context.close();
  }
}

/** Exercises one deployment in Chromium and saves its screenshots under `directory`. */
export async function captureBrowser({ browser, url, kind, profile, directory }) {
  await mkdir(directory, { recursive: true });
  const context = { url, profile, directory };
  const renders = Object.keys(VIEWPORTS).flatMap((viewport) =>
    SCHEMES.flatMap((colorScheme) => [
      { name: `home-${viewport}-${colorScheme}`, path: "/", status: 200, viewport, colorScheme },
      {
        name: `missing-${viewport}-${colorScheme}`,
        path: "/__parity-missing__",
        status: 404,
        viewport,
        colorScheme,
      },
    ])
  );
  const checks = [
    ...renders.map((render) => pageCheck(render, context)),
    POLICY_CHECK,
    ANALYTICS_CHECK,
    ...profile.checks,
  ].filter(({ liveOnly }) => !liveOnly || kind === "live");

  // A render that fails must not leave an earlier capture's screenshot in its place.
  for (const { name } of renders) await rm(join(directory, `${name}.png`), { force: true });

  const results = await mapLimited(checks, CONCURRENCY, async (check) => {
    const result = await runCheck(browser, check, { url, kind });
    return [check.name, { ...(check.liveOnly && { liveOnly: true }), ...result }];
  });
  return { checks: Object.fromEntries(results), screenshots: renders.map(({ name }) => name) };
}
