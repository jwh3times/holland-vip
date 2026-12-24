// @vitest-environment node
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestHarness } from "wrangler";
import { runProductionSmoke } from "@/scripts/check-production-smoke.mjs";

const CUSTOM_DOMAIN = "https://holland.vip";
const WORKERS_DEV = "https://holland-vip.example.workers.dev";

/**
 * Serves a small export with this repository's own Worker configuration, headers and redirects in
 * the Workers runtime. The redirects and 404s are the ones Cloudflare Pages gave when the baseline in
 * docs/baselines/holland-vip was captured from the live site.
 */
describe("Workers Static Assets hosting", () => {
  let project: string;
  let server: ReturnType<typeof createTestHarness>;

  beforeAll(async () => {
    project = await mkdtemp(join(tmpdir(), "worker-hosting-"));
    const out = join(project, "out");
    const chunks = join(out, "_next/static/chunks");
    await mkdir(chunks, { recursive: true });
    await cp("public", out, { recursive: true });
    await cp("wrangler.jsonc", join(project, "wrangler.jsonc"));
    const pages = {
      "index.html": "<h1>Jerry Holland</h1>",
      "404.html": "<h1>Page Not Found</h1>",
      "_not-found.html": "<h1>Page Not Found</h1>",
      "sitemap.xml": "<urlset><url><loc>https://holland.vip/</loc></url></urlset>",
      "_next/static/chunks/app.js": "globalThis.ready = true;",
      "_next/static/chunks/app.css": "body { margin: 0 }",
    };
    for (const [name, body] of Object.entries(pages)) await writeFile(join(out, name), body);
    server = createTestHarness({ workers: [{ configPath: join(project, "wrangler.jsonc") }] });
    await server.listen();
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await rm(project, { recursive: true, force: true });
  }, 60_000);

  const get = (path: string, origin = CUSTOM_DOMAIN) =>
    server.fetch(`${origin}${path}`, { redirect: "manual" });

  it("meets the production HTTP contract, security.txt and the exact policy included", async () => {
    const fetchImpl = ((url: string, init?: { redirect?: "follow" | "manual" }) =>
      server.fetch(url, init)) as unknown as typeof fetch;

    await expect(
      runProductionSmoke({ wwwUrl: null, fetchImpl, maxAttempts: 1, logger: () => {} })
    ).resolves.toBeUndefined();
  });

  it.each([
    ["/index", "/"],
    ["/index.html", "/"],
    ["/index/", "/"],
    ["/404.html", "/404"],
    ["/404/", "/404"],
    ["/_not-found.html", "/_not-found"],
    ["/_not-found/", "/_not-found"],
    ["/index.html?utm_source=mail", "/?utm_source=mail"],
  ])("redirects %s permanently to %s in one hop", async (from, to) => {
    const response = await get(from);

    expect(response.status).toBe(308);
    expect(new URL(response.headers.get("location") ?? "", CUSTOM_DOMAIN).href).toBe(
      `${CUSTOM_DOMAIN}${to}`
    );
  });

  it.each([
    "/missing",
    "/missing/",
    "/missing.html",
    "/nested/missing",
    "/_next/static/chunks/missing.js",
    "/projects",
    "/.well-known/",
    "/_headers",
    "/_redirects",
  ])("answers %s with the error page and a real 404", async (path) => {
    const response = await get(path);

    expect(response.status).toBe(404);
    expect(await response.text()).toContain("Page Not Found");
  });

  it.each([
    ["/", "text/html; charset=utf-8"],
    // Pages says application/javascript, which browsers treat alike. A _headers rule cannot restore
    // it, because the rule would relabel the error page a missing script answers with as well.
    ["/_next/static/chunks/app.js", "text/javascript; charset=utf-8"],
    ["/_next/static/chunks/app.css", "text/css; charset=utf-8"],
    ["/_next/static/chunks/missing.js", "text/html; charset=utf-8"],
    ["/manifest.json", "application/json"],
    ["/projects/causet.png", "image/png"],
  ])("serves %s as %s", async (path, type) => {
    expect((await get(path)).headers.get("content-type")).toBe(type);
  });

  it.each(["/", "/missing", "/robots.txt", "/.well-known/security.txt"])(
    "keeps %s out of search on workers.dev and never on the site's own domain",
    async (path) => {
      expect((await get(path, WORKERS_DEV)).headers.get("x-robots-tag")).toBe("noindex");
      expect((await get(path)).headers.get("x-robots-tag")).toBeNull();
    }
  );
});
