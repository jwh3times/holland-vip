// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  captureAliases,
  captureHttp,
  captureHttpRedirect,
} from "@/scripts/parity/http-capture.mjs";
import { serveExport } from "@/scripts/parity/serve-export.mjs";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const HEADERS = `# comment
/*
  X-Frame-Options: SAMEORIGIN
  Content-Security-Policy: default-src 'self'; form-action 'none'
`;

const HOME = `<!doctype html><html lang="en"><head><title>Example</title>
<meta name="description" content="About the example"><meta name="robots" content="index, follow">
<meta property="og:image" content="https://example.test/og.png"><link rel="icon" href="/icon.svg">
<script type="application/ld+json">{"@type":"Person","name":"Example Person"}</script>
<link rel="stylesheet" href="/_next/static/chunks/abc123.css">
<script src="/_next/static/chunks/def456.js"></script></head>
<body><main><h1>Example  Person</h1><a href="mailto:me@example.test?subject=Hi">me@example.test</a>
<p>Copyright 2026</p></main>
<script>self.__next_f.push([1,"0:{\\"b\\":\\"build-id-1\\"}"])</script></body></html>`;

/** `me@example.test?subject=Hi` and `me@example.test` as Cloudflare Email Obfuscation encodes them. */
const cfEmail = (text: string, key = 0x42) =>
  [key, ...Buffer.from(text).map((byte) => byte ^ key)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** The same page after the edits Cloudflare makes only on the live custom domain. */
const EDGE_HOME = HOME.replace(
  '<a href="mailto:me@example.test?subject=Hi">me@example.test</a>',
  `<a href="/cdn-cgi/l/email-protection#${cfEmail("me@example.test?subject=Hi")}"><span class="__cf_email__" data-cfemail="${cfEmail("me@example.test")}">[email&#160;protected]</span></a>`
).replace(
  "</body>",
  `<script src="/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js"></script>
<script src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon="{}"></script>
<script>var u='/cdn-cgi/challenge-platform/scripts/jsd/main.js'</script></body>`
);

const EXPORT: Record<string, string> = {
  _headers: HEADERS,
  "index.html": HOME,
  "404.html": "<!doctype html><title>Missing</title><h1>404</h1>",
  "robots.txt": "User-agent: *\nAllow: /\n",
  "sitemap.xml":
    "<urlset><url><lastmod>2026-12-22T00:00:00Z</lastmod></url><url><lastmod>2026-12-22T00:00:00Z</lastmod></url></urlset>",
  "index.txt": "0:payload",
  "_next/static/chunks/abc123.css":
    "@font-face{src:url(../media/face-s.p.0a1b2c.woff2)} body{color:red}",
  "_next/static/chunks/def456.js": "console.log(1)",
  "_next/static/media/face-s.p.0a1b2c.woff2": "font-bytes",
};

const PROFILE = {
  pages: ["/"],
  variants: ["/index.html", "/index/"],
  missing: ["/nope", "/_next/static/nope.js"],
  files: ["/robots.txt", "/sitemap.xml"],
  payloads: ["/index.txt"],
  dynamicText: [{ name: "copyright year", pattern: "Copyright \\d{4}" }],
};

const ONLY_HOME = { ...PROFILE, variants: [], missing: [], files: [], payloads: [] };

async function site(files: Record<string, string> = EXPORT) {
  const root = await mkdtemp(join(tmpdir(), "parity-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), body);
  }
  const server = await serveExport(root);
  cleanups.push(server.close);
  return server.url;
}

/** A server that answers however the test says, for hosts that behave unlike an export. */
async function host(listener: RequestListener) {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

describe("captureHttpRedirect", () => {
  const plainServer = (status: number, headers: Record<string, string>) =>
    host((_request, response) => response.writeHead(status, headers).end());

  it("records where plain HTTP is sent, without following it", async () => {
    const url = await plainServer(301, { location: "https://example.test/" });

    expect(await captureHttpRedirect(url)).toEqual({
      status: 301,
      location: "https://example.test/",
    });
  });

  it("asks over plain HTTP when given the site's HTTPS address", async () => {
    const url = await plainServer(301, { location: "https://example.test/" });

    expect(await captureHttpRedirect(url.replace("http:", "https:"))).toMatchObject({
      status: 301,
    });
  });

  it("records that plain HTTP is served rather than redirected", async () => {
    expect(await captureHttpRedirect(await plainServer(200, {}))).toBeNull();
  });
});

describe("serveExport", () => {
  const WORKERS_DEV = `
https://:worker.:subdomain.workers.dev/*
  X-Robots-Tag: noindex
`;

  it("leaves out a header rule for another host", async () => {
    const { headers } = await fetch(await site({ ...EXPORT, _headers: HEADERS + WORKERS_DEV }));

    expect(headers.get("x-robots-tag")).toBeNull();
    expect(headers.get("x-frame-options")).toBe("SAMEORIGIN");
  });

  it("refuses a path rule it does not apply", async () => {
    const _headers = `${HEADERS}/robots.txt\n  X-Robots-Tag: noindex\n`;

    await expect(site({ ...EXPORT, _headers })).rejects.toThrow("Unsupported _headers rule");
  });

  it.each(["/_headers", "/_redirects"])("never serves %s", async (path) => {
    const url = await site({ ...EXPORT, _redirects: "/index / 308\n" });

    expect((await fetch(url + path)).status).toBe(404);
  });
});

describe("captureAliases", () => {
  it("records every hop from another address of the site, and where a visitor ends up", async () => {
    const apex = await site();
    const secure = await host((request, response) =>
      response.writeHead(301, { location: `${apex}${request.url}` }).end()
    );
    const plain = await host((request, response) =>
      response.writeHead(302, { location: `${secure}${request.url}` }).end()
    );

    expect(await captureAliases(apex, [`${plain}/robots.txt?from=www`])).toEqual({
      [`${plain}/robots.txt?from=www`]: {
        status: 200,
        redirects: [
          { status: 302, location: `${secure}/robots.txt?from=www` },
          { status: 301, location: `${apex}/robots.txt?from=www` },
        ],
        destination: "/robots.txt?from=www",
      },
    });
  });

  it("records the error an alias ends on", async () => {
    const apex = await site();
    const alias = await host((_request, response) =>
      response.writeHead(301, { location: `${apex}/no-such-page` }).end()
    );

    expect(await captureAliases(apex, [`${alias}/`])).toEqual({
      [`${alias}/`]: {
        status: 404,
        redirects: [{ status: 301, location: `${apex}/no-such-page` }],
        destination: "/no-such-page",
      },
    });
  });

  it("names the whole address when an alias serves the site itself instead of redirecting", async () => {
    const [apex, alias] = [await site(), await site()];

    expect(await captureAliases(apex, [`${alias}/`])).toEqual({
      [`${alias}/`]: { status: 200, redirects: [], destination: `${alias}/` },
    });
  });
});

describe("captureHttp", () => {
  it("records status, redirects, content type and headers for pages, variants and missing paths", async () => {
    const { responses } = await captureHttp({ url: await site(), profile: PROFILE });

    expect(responses["/"]).toMatchObject({
      status: 200,
      redirects: [],
      contentType: "text/html; charset=utf-8",
      headers: {
        "x-frame-options": "SAMEORIGIN",
        "content-security-policy": "default-src 'self'; form-action 'none'",
        "cache-control": "public, max-age=0, must-revalidate",
      },
    });
    expect(responses["/index.html"]).toMatchObject({
      status: 200,
      redirects: [{ status: 308, location: "/" }],
    });
    expect(responses["/index/"].redirects).toEqual([{ status: 308, location: "/" }]);
    for (const path of PROFILE.missing) {
      expect(responses[path]).toMatchObject({
        status: 404,
        contentType: "text/html; charset=utf-8",
        headers: { "x-frame-options": "SAMEORIGIN", "cache-control": "no-store" },
      });
    }
  });

  it("records whether an ETag really earns a 304", async () => {
    const url = await host((request, response) => {
      const fresh = request.headers["if-none-match"] === '"v1"' && request.url === "/kept.txt";
      response.writeHead(fresh ? 304 : 200, { etag: '"v1"', "content-type": "text/html" });
      response.end(fresh ? undefined : HOME);
    });
    const { responses } = await captureHttp({
      url,
      profile: { ...ONLY_HOME, files: ["/kept.txt", "/ignored.txt"] },
    });

    expect(responses["/kept.txt"].revalidates).toBe(true);
    expect(responses["/ignored.txt"].revalidates).toBe(false);
  });

  it("records a redirect to another host in full", async () => {
    const elsewhere = await host((_request, response) => response.end("moved here"));
    const url = await host((request, response) => {
      if (request.url === "/away") response.writeHead(302, { location: `${elsewhere}/there` });
      else response.writeHead(200, { "content-type": "text/html" });
      response.end(HOME);
    });
    const { responses } = await captureHttp({ url, profile: { ...ONLY_HOME, files: ["/away"] } });

    expect(responses["/away"].redirects).toEqual([{ status: 302, location: `${elsewhere}/there` }]);
  });

  it("gives up on a path that redirects forever", async () => {
    const url = await host((_request, response) =>
      response.writeHead(302, { location: "/loop" }).end()
    );

    await expect(captureHttp({ url, profile: ONLY_HOME })).rejects.toThrow("redirects more than");
  });

  it("follows every hashed asset the pages and stylesheets reference and fingerprints its bytes", async () => {
    const { responses } = await captureHttp({ url: await site(), profile: PROFILE });

    const assets = Object.entries(responses).filter(([, { role }]) => role === "asset");
    expect(assets.map(([path, { status }]) => [path, status])).toEqual([
      ["/_next/static/chunks/abc123.css", 200],
      ["/_next/static/chunks/def456.js", 200],
      ["/_next/static/media/face-s.p.0a1b2c.woff2", 200],
    ]);
    // printf 'font-bytes' | sha256sum
    expect(responses["/_next/static/media/face-s.p.0a1b2c.woff2"]).toMatchObject({
      bytes: 10,
      sha256: "a446817d40e4dc37c526fb5e30859fe0dd7bb0a7d5b3c0c56f7a0626d0019307",
    });
  });

  it("records a referenced asset the deployment does not serve", async () => {
    const files = { ...EXPORT };
    delete files["_next/static/media/face-s.p.0a1b2c.woff2"];
    const { responses } = await captureHttp({ url: await site(files), profile: PROFILE });

    expect(responses["/_next/static/media/face-s.p.0a1b2c.woff2"].status).toBe(404);
  });

  it("fingerprints a sitemap without its build date", async () => {
    const rebuilt = {
      ...EXPORT,
      "sitemap.xml": EXPORT["sitemap.xml"].replaceAll("2026-12-22", "2027-03-01"),
    };
    const moved = { ...EXPORT, "sitemap.xml": "<urlset><url><loc>/moved</loc></url></urlset>" };
    const [first, second, third] = await Promise.all(
      [EXPORT, rebuilt, moved].map(async (files) => {
        const { responses } = await captureHttp({ url: await site(files), profile: PROFILE });
        return responses["/sitemap.xml"].sha256;
      })
    );

    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("separates the robots rules Cloudflare manages from the site's own", async () => {
    const managed = [
      "# As a condition of accessing this website, you agree to abide by the following",
      "# BEGIN Cloudflare Managed content",
      "User-agent: GPTBot",
      "Disallow: /",
      "# END Cloudflare Managed Content",
      "",
      EXPORT["robots.txt"],
    ].join("\n");
    const [plain, live] = await Promise.all(
      [EXPORT["robots.txt"], managed].map(async (robots) => {
        const url = await site({ ...EXPORT, "robots.txt": robots });
        const { responses } = await captureHttp({ url, profile: PROFILE });
        return responses["/robots.txt"];
      })
    );

    expect(live.sha256).toBe(plain.sha256);
    expect(plain.edgeManaged).toBeNull();
    expect(live.edgeManaged).toMatch(/^[0-9a-f]{64}$/);
  });

  it("records the build identity, metadata, links and visible text of a page", async () => {
    const { pages } = await captureHttp({ url: await site(), profile: PROFILE });

    expect(pages["/"]).toMatchObject({
      buildId: "build-id-1",
      metadata: {
        lang: "en",
        title: "Example",
        canonical: null,
        meta: {
          description: "About the example",
          robots: "index, follow",
          "og:image": "https://example.test/og.png",
        },
        icons: [{ rel: "icon", href: "/icon.svg" }],
        structuredData: [{ "@type": "Person", name: "Example Person" }],
      },
      links: ["mailto:me@example.test?subject=Hi"],
      text: "Example Person me@example.test [copyright year]",
    });
  });

  it("records an error answered as plain text without reading it as a page", async () => {
    const url = await host((request, response) => {
      const home = request.url === "/";
      response.writeHead(home ? 200 : 404, { "content-type": home ? "text/html" : "text/plain" });
      response.end(home ? HOME : "Not found");
    });
    const { responses, pages } = await captureHttp({
      url,
      profile: { ...ONLY_HOME, missing: ["/nope"] },
    });

    expect(responses["/nope"]).toMatchObject({ status: 404, contentType: "text/plain" });
    expect(Object.keys(pages)).toEqual(["/"]);
  });

  it.each([
    ["_not-found/__next._not-found/__PAGE__.txt", "/_not-found/__next._not-found.__PAGE__.txt"],
    ["__next.about/__PAGE__.txt", "/__next.about.__PAGE__.txt"],
  ])("serves %s, split into a folder by Windows, as %s", async (file, payload) => {
    const files = { ...EXPORT, [file]: "0:payload" };
    const { responses } = await captureHttp({
      url: await site(files),
      profile: { ...ONLY_HOME, payloads: [payload] },
    });

    expect(responses[payload]).toMatchObject({ status: 200, bytes: 9 });
  });

  it("reads every variant and error page too, not only their status", async () => {
    const { pages } = await captureHttp({ url: await site(), profile: PROFILE });

    expect(Object.keys(pages)).toEqual([
      "/",
      "/_next/static/nope.js",
      "/index.html",
      "/index/",
      "/nope",
    ]);
    expect(pages["/index/"].text).toBe(pages["/"].text);
    expect(pages["/nope"]).toMatchObject({ metadata: { title: "Missing" }, text: "404" });
  });

  it("separates what Cloudflare injects on the live domain from the page itself", async () => {
    const [plain, live] = await Promise.all(
      [HOME, EDGE_HOME].map(async (home) =>
        captureHttp({ url: await site({ ...EXPORT, "index.html": home }), profile: PROFILE })
      )
    );

    expect(plain.pages["/"].edge).toEqual({
      analyticsBeacons: 0,
      emailObfuscation: false,
      scriptDetection: false,
    });
    expect(live.pages["/"].edge).toEqual({
      analyticsBeacons: 1,
      emailObfuscation: true,
      scriptDetection: true,
    });
    expect(live.pages["/"].links).toEqual(plain.pages["/"].links);
    expect(live.pages["/"].text).toBe(plain.pages["/"].text);
  });
});

/** A page that bakes in GitHub data, as the Portfolio does: two cards, one without its line. */
const PORTFOLIO = `<!doctype html><html lang="en"><head><title>Example</title>
<meta name="description" content="An engineer with 13 years of experience"><meta name="bare"></head><body>
<main data-github-data-source="live"><section id="top">
<div><div>13<span>y</span></div><div>in production</div></div>
<div><div>1,203</div><div>contributions / 12mo</div></div>
<div><div>3</div><div>contributions / 30d</div></div></section>
<section id="projects">
<article><h3>Press</h3><p>pushed further</p><span>★ 1,002 · pushed 2026-12-20</span></article>
<article><h3>causet</h3><span>pushed 2026-12-19</span></article>
<article><h3>Quiet</h3></article></section>
<section id="career"><span>1,203 contributions</span>
<div role="img" aria-label="1,203 contributions in the last 12 months on GitHub">
<div data-level="4" title="1,200 on 2026-12-20"></div><div data-level="0" title="0 on 2026-12-21"></div>
<div data-level="1" title="3 on 2026-12-22"></div></div></section></main></body></html>`;

describe("captureHttp on a page built from GitHub data", () => {
  it("masks what follows the build date in the metadata as well as in the text", async () => {
    const url = await site({ ...EXPORT, "index.html": PORTFOLIO });
    const dynamicText = [{ name: "years of experience", pattern: "\\d+ years" }];
    const { pages } = await captureHttp({ url, profile: { ...ONLY_HOME, dynamicText } });

    expect(pages["/"].metadata.meta).toEqual({
      description: "An engineer with [years of experience] of experience",
      bare: null,
    });
  });

  it("records no GitHub data for a site that has none", async () => {
    const capture = await captureHttp({ url: await site(), profile: ONLY_HOME });

    expect(capture).not.toHaveProperty("githubData");
  });

  const profile = { ...ONLY_HOME, githubData: true };

  it("records the repositories, the contribution calendar and the source behind them", async () => {
    const url = await site({ ...EXPORT, "index.html": PORTFOLIO });
    const { githubData } = await captureHttp({ url, profile });

    expect(githubData).toEqual({
      source: "live",
      repositories: {
        Press: { stars: 1002, pushed: "2026-12-20" },
        causet: { stars: 0, pushed: "2026-12-19" },
        Quiet: null,
      },
      contributions: {
        shown: {
          "12-month stat": 1203,
          "30-day stat": 3,
          "heatmap total": 1203,
          "heatmap summary": 1203,
        },
        days: { "2026-12-20": 1200, "2026-12-21": 0, "2026-12-22": 3 },
      },
    });
  });
});
