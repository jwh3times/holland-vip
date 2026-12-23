// @vitest-environment node
import { describe, expect, it } from "vitest";
import { compareCaptures, findInconsistencies } from "@/scripts/parity/compare.mjs";

const CSP = "default-src 'self'; img-src 'self' data:; form-action 'none'";
const PAGE_CACHE = "public, max-age=0, must-revalidate";
const EDGE_CACHE = "public, max-age=14400, must-revalidate";

function response(role: string, contentType: string, sha256: string, cache = PAGE_CACHE) {
  return {
    role,
    status: 200,
    redirects: [] as Array<{ status: number; location: string }>,
    contentType,
    headers: {
      "access-control-allow-origin": "*",
      "cache-control": cache,
      "content-security-policy": CSP,
      "x-frame-options": "SAMEORIGIN",
    } as Record<string, string>,
    bytes: 10,
    sha256,
    compressed: false,
    revalidates: true,
    edgeManaged: null as string | null,
  };
}

interface Page {
  buildId: string;
  metadata: {
    lang: string;
    title: string;
    canonical: string | null;
    meta: Record<string, string>;
  };
  links: string[];
  text: string;
  edge: { analyticsBeacons: number; emailObfuscation: boolean; scriptDetection: boolean };
}

/** A capture of the live domain, with the edits and cache lifetimes only that domain has. */
function liveCapture() {
  const html = "text/html; charset=utf-8";
  const missing = { ...response("missing", html, "404", "no-store"), status: 404 };
  const robots = response("file", "text/plain; charset=utf-8", "robots", EDGE_CACHE);
  const capture = {
    site: "example",
    kind: "live",
    environment: { platform: "win32", chromium: "150.0" },
    http: {
      responses: {
        "/": { ...response("page", html, "home"), compressed: true },
        "/index.html": {
          ...response("variant", html, "home"),
          redirects: [{ status: 308, location: "/" }],
        },
        "/nope": missing,
        "/robots.txt": { ...robots, edgeManaged: "crawler rules" },
        "/index.txt": response("payload", "text/plain; charset=utf-8", "payload"),
        "/_next/static/chunks/a1.js": response("asset", "application/javascript", "js", EDGE_CACHE),
        "/_next/static/media/f1.woff2": response("asset", "font/woff2", "font", EDGE_CACHE),
      } as Record<string, ReturnType<typeof response>>,
      pages: {
        "/": {
          buildId: "build-1",
          metadata: {
            lang: "en",
            title: "Example",
            canonical: null,
            meta: { robots: "index, follow" },
          },
          links: ["#about", "mailto:me@example.test"],
          text: "Example Person",
          edge: { analyticsBeacons: 1, emailObfuscation: true, scriptDetection: true },
        },
        "/nope": {
          buildId: "build-1",
          metadata: { lang: "en", title: "Not found", canonical: null, meta: {} },
          links: ["/"],
          text: "Page Not Found",
          // Cloudflare adds no beacon to an error page.
          edge: { analyticsBeacons: 0, emailObfuscation: false, scriptDetection: true },
        },
      } as Record<string, Page>,
      httpRedirect: { status: 301, location: "https://example.test/" } as {
        status: number;
        location: string;
      } | null,
    },
    browser: {
      checks: {
        "content security policy is enforced": { ok: true, detail: "form-action" },
        "analytics delivery": { ok: true, liveOnly: true, detail: "204" },
      } as Record<string, { ok: boolean; liveOnly?: boolean; detail: string }>,
    },
    performance: {
      lighthouse: "13.9.0",
      runs: 5,
      medians: { score: 95, lcp: 1000, cls: 0.01, ttfb: 100, transferBytes: 100_000 },
    },
    screenshots: ["home-desktop-light"],
  };
  // The zone caches static files, and drops the ETag of whatever it rewrites.
  for (const record of Object.values(capture.http.responses)) {
    if (record.role === "file" || record.role === "asset")
      record.headers["accept-ranges"] = "bytes";
    record.revalidates = record.contentType !== html && record.edgeManaged === null;
  }
  return capture;
}

type Capture = ReturnType<typeof liveCapture>;

/** The same build on a preview host: no edge edits, no zone cache lifetime, kept out of search. */
function previewCapture() {
  const capture = liveCapture();
  capture.kind = "preview";
  capture.http.httpRedirect = null;
  for (const page of Object.values(capture.http.pages)) {
    page.edge = { analyticsBeacons: 0, emailObfuscation: false, scriptDetection: false };
  }
  for (const record of Object.values(capture.http.responses)) {
    if (record.role === "file" || record.role === "asset") {
      record.headers["cache-control"] = PAGE_CACHE;
    }
    delete record.headers["accept-ranges"];
    record.revalidates = record.status === 200;
    if (record.status === 200) record.headers["x-robots-tag"] = "noindex";
    record.edgeManaged = null;
  }
  delete capture.browser.checks["analytics delivery"];
  return capture;
}

/** The same build on its pinned Pages deployment, which adds the beacon and its own noindex. */
function rollbackCapture() {
  const capture = previewCapture();
  capture.kind = "rollback";
  capture.http.pages["/"].edge.analyticsBeacons = 1;
  return capture;
}

/** The same build served locally: only the headers the export itself declares. */
function exportCapture() {
  const capture = previewCapture();
  capture.kind = "export";
  for (const record of Object.values(capture.http.responses)) {
    record.compressed = false;
    record.revalidates = false;
    delete record.headers["access-control-allow-origin"];
    delete record.headers["x-robots-tag"];
  }
  delete (capture as Partial<Capture>).performance;
  return capture;
}

const SAME_PIXELS = [{ name: "home-desktop-light", ratio: 0, sameSize: true }];

function compare(candidate: Capture, visual = SAME_PIXELS, baseline = liveCapture()) {
  return compareCaptures(baseline, candidate, { visual });
}

/** Apply one change to a matching candidate and return what the comparison says about it. */
function afterChange(change: (capture: Capture) => void, make = liveCapture) {
  const candidate = make();
  change(candidate);
  return compare(candidate);
}

describe("compareCaptures", () => {
  it("passes a target that behaves like the baseline", () => {
    expect(compare(liveCapture())).toMatchObject({ verdict: "pass", findings: [], skipped: [] });
  });

  it("passes a matching preview and names the checks only the live domain can answer", () => {
    const { verdict, findings, skipped } = compare(previewCapture());

    expect(findings).toEqual([]);
    expect(verdict).toBe("pass");
    expect(skipped.map(({ check }) => check).sort()).toEqual([
      "analytics delivery",
      "edge cache",
      "edge page edits",
      "http to https redirect",
    ]);
  });

  it.each<[string, (capture: Capture) => void, string, string]>([
    [
      "a missing page answering 200",
      (c) => (c.http.responses["/nope"].status = 200),
      "status",
      "/nope",
    ],
    [
      "a dropped redirect",
      (c) => (c.http.responses["/index.html"].redirects = []),
      "redirects",
      "/index.html",
    ],
    [
      "a wrong MIME type",
      (c) => (c.http.responses["/robots.txt"].contentType = "text/html"),
      "content type",
      "/robots.txt",
    ],
    [
      "changed file bytes",
      (c) => (c.http.responses["/robots.txt"].sha256 = "x"),
      "content",
      "/robots.txt",
    ],
    ["a path left out", (c) => delete c.http.responses["/index.txt"], "response", "/index.txt"],
    ["a page left out", (c) => delete c.http.pages["/"], "page", "/"],
    [
      "a missing security header",
      (c) => delete c.http.responses["/nope"].headers["x-frame-options"],
      "x-frame-options",
      "/nope",
    ],
    [
      "a weakened error-page policy",
      (c) =>
        (c.http.responses["/nope"].headers["content-security-policy"] = CSP.replace(
          "data:",
          "data: blob:"
        )),
      "content-security-policy",
      "/nope",
    ],
    ["changed page text", (c) => (c.http.pages["/"].text = "Someone Else"), "text", "/"],
    ["a blank error page", (c) => (c.http.pages["/nope"].text = ""), "text", "/nope"],
    ["a changed link", (c) => (c.http.pages["/"].links = ["#about"]), "links", "/"],
    [
      "changed metadata",
      (c) => (c.http.pages["/"].metadata.title = "Other"),
      "metadata: title",
      "/",
    ],
    [
      "a changed robots directive",
      (c) => (c.http.pages["/"].metadata.meta.robots = "none"),
      "metadata: meta",
      "/",
    ],
    [
      "a live domain that lost its analytics",
      (c) => (c.http.pages["/"].edge.analyticsBeacons = 0),
      "analytics",
      "/",
    ],
    [
      "plain HTTP left unredirected",
      (c) => (c.http.httpRedirect = null),
      "http to https redirect",
      "http://",
    ],
    [
      "a live domain hidden from search",
      (c) => (c.http.responses["/"].headers["x-robots-tag"] = "noindex"),
      "indexing",
      "/",
    ],
    [
      "a failed browser check",
      (c) => (c.browser.checks["content security policy is enforced"].ok = false),
      "browser",
      "content security policy is enforced",
    ],
    [
      "a browser check that was not run",
      (c) => delete c.browser.checks["content security policy is enforced"],
      "browser",
      "content security policy is enforced",
    ],
    [
      "a browser check that recorded something else, such as fewer fonts",
      (c) => (c.browser.checks["content security policy is enforced"].detail = "img-src"),
      "browser",
      "content security policy is enforced",
    ],
    [
      "a failed check the baseline does not have",
      (c) => (c.browser.checks["a new check"] = { ok: false, detail: "broken" }),
      "browser",
      "a new check",
    ],
    ["too few performance runs", (c) => (c.performance.runs = 4), "performance", "runs"],
    ["another site", (c) => (c.site = "other"), "site", "other"],
  ])("fails on %s", (_name, change, check, subject) => {
    const { verdict, findings } = afterChange(change);

    expect(verdict).toBe("fail");
    expect(findings).toMatchObject([{ severity: "block", check, subject }]);
  });

  it("ignores payload bytes, which change with every build", () => {
    const { findings } = afterChange((c) => (c.http.responses["/index.txt"].sha256 = "rebuilt"));

    expect(findings).toEqual([]);
  });

  it("reads a policy by directive, whatever its order", () => {
    const { findings } = afterChange((c) => {
      c.http.responses["/"].headers["content-security-policy"] =
        "form-action 'none'; img-src data: 'self'; default-src 'self'";
    });

    expect(findings).toEqual([]);
  });

  it("fails a preview that search engines may index or that reports to production analytics", () => {
    const { findings } = afterChange((c) => {
      delete c.http.responses["/"].headers["x-robots-tag"];
      c.http.pages["/"].edge.analyticsBeacons = 1;
    }, previewCapture);

    expect(findings.map(({ severity, check }) => [severity, check])).toEqual([
      ["block", "indexing"],
      ["block", "analytics"],
    ]);
  });

  it("accepts renamed build output with the same headers and font bytes", () => {
    const { findings } = afterChange((c) => {
      const { responses } = c.http;
      responses["/_next/static/chunks/b2.js"] = {
        ...responses["/_next/static/chunks/a1.js"],
        sha256: "rebuilt",
      };
      delete responses["/_next/static/chunks/a1.js"];
      responses["/_next/static/media/f2.woff2"] = responses["/_next/static/media/f1.woff2"];
      delete responses["/_next/static/media/f1.woff2"];
      c.http.pages["/"].buildId = "build-2";
    });

    expect(findings).toEqual([]);
  });

  it.each<[string, (capture: Capture) => void]>([
    ["is not served", (c) => (c.http.responses["/_next/static/chunks/a1.js"].status = 404)],
    [
      "carries another policy",
      (c) =>
        (c.http.responses["/_next/static/chunks/a1.js"].headers["content-security-policy"] =
          "default-src 'self'"),
    ],
    [
      "keeps its name but changes its bytes",
      (c) => (c.http.responses["/_next/static/chunks/a1.js"].sha256 = "corrupt"),
    ],
    [
      "is a font with other bytes",
      (c) => (c.http.responses["/_next/static/media/f1.woff2"].sha256 = "other"),
    ],
    ["type disappears", (c) => delete c.http.responses["/_next/static/chunks/a1.js"]],
  ])("fails when a hashed asset %s", (_name, change) => {
    expect(afterChange(change).verdict).toBe("fail");
  });

  it("fails when a renamed font has other bytes", () => {
    const { findings } = afterChange(({ http: { responses } }) => {
      responses["/_next/static/media/f2.woff2"] = {
        ...responses["/_next/static/media/f1.woff2"],
        sha256: "other",
      };
      delete responses["/_next/static/media/f1.woff2"];
    });

    expect(findings).toMatchObject([{ severity: "block", check: "fonts" }]);
  });

  it.each<[string, (capture: Capture) => void, string, string]>([
    [
      "a page's cache lifetime",
      (c) => (c.http.responses["/"].headers["cache-control"] = "public, max-age=3600"),
      "cache-control",
      "/",
    ],
    [
      "a file's cache lifetime between two live captures",
      (c) => (c.http.responses["/robots.txt"].headers["cache-control"] = PAGE_CACHE),
      "cache-control",
      "/robots.txt",
    ],
    ["lost compression", (c) => (c.http.responses["/"].compressed = false), "compression", "/"],
    [
      "lost revalidation",
      (c) => (c.http.responses["/index.txt"].revalidates = false),
      "revalidation",
      "/index.txt",
    ],
    [
      "an unlisted header",
      (c) => (c.http.responses["/nope"].headers["x-new"] = "1"),
      "x-new",
      "/nope",
    ],
    [
      "other Cloudflare crawler rules",
      (c) => (c.http.responses["/robots.txt"].edgeManaged = "other rules"),
      "edge managed content",
      "/robots.txt",
    ],
    [
      "email obfuscation turned off",
      (c) => (c.http.pages["/"].edge.emailObfuscation = false),
      "emailObfuscation",
      "/",
    ],
    [
      "script detection turned off",
      (c) => (c.http.pages["/"].edge.scriptDetection = false),
      "scriptDetection",
      "/",
    ],
  ])("asks for review on %s", (_name, change, check, subject) => {
    const { verdict, findings } = afterChange(change);

    expect(verdict).toBe("review");
    expect(findings).toMatchObject([{ severity: "review", check, subject }]);
  });

  it("fails when required evidence was not captured", () => {
    const { verdict, findings } = afterChange((c) => {
      delete (c as Partial<Capture>).browser;
      delete (c as Partial<Capture>).performance;
    });

    expect(verdict).toBe("fail");
    expect(findings.map(({ subject }) => subject)).toEqual(["browser", "performance"]);
  });

  it("asks for review above 0.1% changed pixels or on any size change", () => {
    const visual = (ratio: number, sameSize = true) =>
      compare(liveCapture(), [{ name: "home-desktop-light", ratio, sameSize }]).verdict;

    expect(visual(0.001)).toBe("pass");
    expect(visual(0.0011)).toBe("review");
    expect(visual(0, false)).toBe("review");
    expect(compare(liveCapture(), []).verdict).toBe("fail");
  });

  it.each<[keyof Capture["performance"]["medians"], number, number]>([
    ["score", 91, 90],
    ["lcp", 1099, 1100],
    ["cls", 0.029, 0.03],
    ["ttfb", 119, 120],
    ["transferBytes", 104_999, 105_000],
  ])("advises on %s from the agreed threshold without failing", (metric, within, beyond) => {
    const at = (value: number) => afterChange((c) => (c.performance.medians[metric] = value));

    expect(at(within).findings).toEqual([]);
    expect(at(beyond)).toMatchObject({
      verdict: "pass",
      findings: [{ severity: "advisory", subject: metric }],
    });
  });

  it("does not compare timings or pixels measured in different environments", () => {
    const candidate = liveCapture();
    candidate.environment.platform = "linux";
    candidate.performance.medians.lcp = 9000;
    const { verdict, findings, skipped } = compare(candidate, [
      { name: "home-desktop-light", ratio: 0.5, sameSize: true },
    ]);

    expect(verdict).toBe("review");
    expect(findings).toMatchObject([{ severity: "review", subject: "environment" }]);
    expect(skipped.map(({ check }) => check)).toEqual(["performance", "screenshots"]);
  });

  it("does not compare medians from different Lighthouse versions", () => {
    const { verdict, findings, skipped } = afterChange((c) => {
      c.performance.lighthouse = "14.0.0";
      c.performance.medians.lcp = 9000;
    });

    expect(verdict).toBe("review");
    expect(findings).toMatchObject([{ severity: "review", subject: "lighthouse" }]);
    expect(skipped.map(({ check }) => check)).toEqual(["performance"]);
  });

  it("leaves hosting-only checks out for a locally served export", () => {
    const { findings, skipped } = compare(exportCapture());

    expect(findings).toEqual([]);
    expect(skipped.map(({ check }) => check).sort()).toEqual([
      "analytics delivery",
      "edge cache",
      "edge page edits",
      "hosting behaviour",
      "http to https redirect",
      "performance",
    ]);
  });

  it.each<[string, (capture: Capture) => void, string, string]>([
    [
      "loses its declared policy",
      (c) => delete c.http.responses["/"].headers["content-security-policy"],
      "block",
      "content-security-policy",
    ],
    [
      "would hide the site from search",
      (c) => (c.http.responses["/"].headers["x-robots-tag"] = "noindex"),
      "block",
      "indexing",
    ],
    [
      "builds in a beacon Cloudflare would double",
      (c) => (c.http.pages["/"].edge.analyticsBeacons = 1),
      "block",
      "analytics",
    ],
    [
      "declares a header the site does not send",
      (c) => (c.http.responses["/"].headers["x-new"] = "1"),
      "review",
      "x-new",
    ],
  ])("reports an export that %s", (_name, change, severity, check) => {
    const { findings } = afterChange(change, exportCapture);

    expect(findings).toMatchObject([{ severity, check, subject: "/" }]);
  });

  it.each([
    ["a file for a year", "/robots.txt", "public, max-age=31536000, immutable"],
    ["a file for an hour", "/robots.txt", "public, max-age=3600, must-revalidate"],
    ["a page as long as the zone caches files", "/", EDGE_CACHE],
  ])("asks for review when a preview caches %s", (_name, subject, cacheControl) => {
    const { findings } = afterChange((c) => {
      c.http.responses[subject].headers["cache-control"] = cacheControl;
    }, previewCapture);

    expect(findings).toMatchObject([{ severity: "review", check: "cache-control", subject }]);
  });

  it("passes a matching rollback target and says its noindex proves nothing", () => {
    const { findings, skipped } = compare(rollbackCapture());

    expect(findings).toEqual([]);
    expect(skipped.map(({ check }) => check)).toContain("indexing");
  });

  it.each<[string, (baseline: Capture) => void, string, string]>([
    [
      "a noindex the live site itself declared is gone",
      (b) => (b.http.responses["/"].headers["x-robots-tag"] = "noindex"),
      "block",
      "indexing",
    ],
    [
      "a live page stops revalidating between two live captures",
      (b) => (b.http.responses["/"].revalidates = true),
      "review",
      "revalidation",
    ],
    [
      "the baseline has too few performance runs",
      (b) => (b.performance.runs = 4),
      "block",
      "performance",
    ],
  ])("reports when %s", (_name, change, severity, check) => {
    const baseline = liveCapture();
    change(baseline);

    expect(compare(liveCapture(), SAME_PIXELS, baseline).findings).toMatchObject([
      { severity, check },
    ]);
  });

  it("asks for review when a page stops revalidating between two pinned deployments", () => {
    const candidate = rollbackCapture();
    candidate.http.responses["/"].revalidates = false;

    expect(compare(candidate, SAME_PIXELS, rollbackCapture()).findings).toMatchObject([
      { severity: "review", check: "revalidation", subject: "/" },
    ]);
  });

  describe("with a baseline recaptured from the pinned deployment", () => {
    const against = (change: (capture: Capture) => void) => {
      const candidate = liveCapture();
      change(candidate);
      return compare(candidate, SAME_PIXELS, rollbackCapture());
    };

    it("passes a matching live site", () => {
      expect(against(() => {}).findings).toEqual([]);
    });

    it.each<[string, (capture: Capture) => void, string, string?]>([
      [
        "analytics are not delivered",
        (c) => (c.browser.checks["analytics delivery"].ok = false),
        "browser",
      ],
      ["plain HTTP is served", (c) => (c.http.httpRedirect = null), "http to https redirect"],
      [
        "plain HTTP redirects to plain HTTP",
        (c) => (c.http.httpRedirect = { status: 301, location: "http://example.test/" }),
        "http to https redirect",
      ],
      [
        "a page is no longer compressed",
        (c) => (c.http.responses["/"].compressed = false),
        "compression",
        "review",
      ],
      [
        "a file it does not rewrite stops revalidating",
        (c) => (c.http.responses["/index.txt"].revalidates = false),
        "revalidation",
        "review",
      ],
      [
        "the site is hidden from search",
        (c) => (c.http.responses["/"].headers["x-robots-tag"] = "noindex"),
        "indexing",
      ],
    ])("still reports a live site when %s", (_name, change, check, severity = "block") => {
      expect(against(change).findings).toMatchObject([{ severity, check }]);
    });
  });

  it("refuses a baseline whose own capture failed a check", () => {
    const baseline = liveCapture();
    baseline.browser.checks["content security policy is enforced"].ok = false;
    const { verdict, findings } = compare(liveCapture(), SAME_PIXELS, baseline);

    expect(verdict).toBe("fail");
    expect(findings).toMatchObject([{ severity: "block", check: "baseline" }]);
    expect(findings[0].message).toContain("content security policy is enforced");
  });

  it("refuses a preview or an export as the baseline", () => {
    for (const baseline of [previewCapture(), exportCapture()]) {
      const { verdict, findings } = compare(liveCapture(), SAME_PIXELS, baseline);

      expect(verdict).toBe("fail");
      expect(findings).toContainEqual(
        expect.objectContaining({ severity: "block", check: "baseline" })
      );
    }
  });
});

/** A calendar of `length` days that ends on the last day given, and is quiet on all the others. */
function calendar(counts: Record<string, number>, length = 365) {
  const last = Date.parse(Object.keys(counts).at(-1) ?? "");
  const days: Record<string, number> = {};
  for (let ago = length - 1; ago >= 0; ago -= 1) {
    const date = new Date(last - ago * 86_400_000).toISOString().slice(0, 10);
    days[date] = counts[date] ?? 0;
  }
  return days;
}

/** What a page was built from: a year of history, active only in its last days. */
const githubData = () => ({
  source: "live" as string | null,
  repositories: {
    Press: { stars: 2, pushed: "2026-12-20" },
    causet: { stars: 0, pushed: "2026-12-19" },
  } as Record<string, { stars: number; pushed: string } | null>,
  contributions: {
    shown: {
      "12-month stat": 15,
      "30-day stat": 15,
      "heatmap total": 15,
      "heatmap summary": 15,
    } as Record<string, number | null>,
    days: calendar({ "2026-12-20": 12, "2026-12-22": 3 }),
  },
});
type GithubData = ReturnType<typeof githubData>;

describe("compareCaptures on Caitlyn's Worker", () => {
  function pagesBaseline() {
    const capture = liveCapture();
    capture.site = "caitlyn";
    capture.http.responses["/_next/static/chunks/c1.css"] = {
      ...response("asset", "text/css; charset=utf-8", "css", EDGE_CACHE),
    };
    return capture;
  }

  /** The same build as Workers Static Assets answers it, with the differences the owner accepted. */
  function workerCapture() {
    const capture = previewCapture();
    capture.site = "caitlyn";
    const { responses } = capture.http;
    responses["/_next/static/chunks/c1.css"] = {
      ...responses["/_next/static/chunks/a1.js"],
      headers: { ...responses["/_next/static/chunks/a1.js"].headers },
      contentType: "text/css",
      sha256: "css",
    };
    responses["/_next/static/chunks/a1.js"].contentType = "text/javascript";
    for (const path of ["/", "/index.html", "/nope"]) responses[path].contentType = "text/html";
    for (const path of ["/robots.txt", "/index.txt"]) responses[path].contentType = "text/plain";
    responses["/nope"].headers["cache-control"] = PAGE_CACHE;
    for (const { headers } of Object.values(responses)) {
      delete headers["access-control-allow-origin"];
    }
    return capture;
  }

  it("passes the header differences the owner accepted, and still lists each one", () => {
    const { verdict, findings } = compare(workerCapture(), SAME_PIXELS, pagesBaseline());

    expect(verdict).toBe("pass");
    expect(new Set(findings.map(({ severity }) => severity))).toEqual(new Set(["accepted"]));
    const differences = findings.map(({ check, message }) => `${check}: ${message}`);
    expect([...new Set(differences)].sort()).toEqual([
      "access-control-allow-origin: expected *, found nothing",
      "cache-control: expected no-store, found public, max-age=0, must-revalidate",
      "content type: expected application/javascript, found text/javascript",
      "content type: expected text/css; charset=utf-8, found text/css",
      "content type: expected text/html; charset=utf-8, found text/html",
      "content type: expected text/plain; charset=utf-8, found text/plain",
    ]);
  });

  /** The findings that still count once a Worker differs in one more way. */
  function countedAfter(change: (capture: Capture) => void, baseline = pagesBaseline()) {
    const candidate = workerCapture();
    change(candidate);
    const { findings } = compare(candidate, SAME_PIXELS, baseline);
    return findings.filter(({ severity }) => severity !== "accepted");
  }

  it.each<[string, string, string, string]>([
    ["a script served as a download", "/_next/static/chunks/a1.js", "application/octet-stream", ""],
    ["a missing page labelled as a script", "/nope", "text/javascript", ""],
    ["a page in another charset", "/", "text/html", "; charset=iso-8859-1"],
    ["a page served as plain text", "/", "text/plain", ""],
  ])("still fails on %s", (_name, subject, type, charset) => {
    const counted = countedAfter((c) => {
      c.http.responses[subject].contentType = `${type}${charset}`;
    });

    expect(counted).toMatchObject([{ severity: "block", check: "content type", subject }]);
  });

  it.each([
    ["an error page that may be stored", "cache-control", "public, max-age=3600"],
    ["files opened to one other origin", "access-control-allow-origin", "https://example.test"],
  ])("still asks for review of %s", (_name, check, value) => {
    const counted = countedAfter((c) => {
      c.http.responses["/nope"].headers[check] = value;
    });

    expect(counted).toMatchObject([{ severity: "review", check, subject: "/nope" }]);
  });

  it("still asks for review when a page that was never stored may now be", () => {
    const baseline = pagesBaseline();
    baseline.http.responses["/"].headers["cache-control"] = "no-store";

    expect(countedAfter(() => {}, baseline)).toMatchObject([
      { severity: "review", check: "cache-control", subject: "/" },
    ]);
  });

  it("still asks for review when another header changes by the same values", () => {
    const baseline = pagesBaseline();
    baseline.http.responses["/"].headers["timing-allow-origin"] = "*";

    expect(countedAfter(() => {}, baseline)).toMatchObject([
      { severity: "review", check: "timing-allow-origin", subject: "/" },
    ]);
  });

  it("accepts none of it from a pinned Pages deployment or another site's Worker", () => {
    const rollback = workerCapture();
    rollback.kind = "rollback";
    rollback.http.pages["/"].edge.analyticsBeacons = 1;
    const otherSite = workerCapture();
    const otherBaseline = pagesBaseline();
    otherSite.site = otherBaseline.site = "holland-vip";

    for (const [candidate, baseline] of [
      [rollback, pagesBaseline()],
      [otherSite, otherBaseline],
    ]) {
      const { verdict, findings } = compare(candidate, SAME_PIXELS, baseline);
      expect(verdict).toBe("fail");
      expect(new Set(findings.map(({ severity }) => severity))).toEqual(
        new Set(["block", "review"])
      );
    }
  });
});

describe("compareCaptures on a site built from GitHub data", () => {
  const withData = (change: (data: GithubData) => void = () => {}) => {
    const capture = liveCapture();
    const data = githubData();
    change(data);
    return { ...capture, http: { ...capture.http, githubData: data } };
  };
  const against = (change: (data: GithubData) => void) =>
    compare(withData(change), SAME_PIXELS, withData());

  it("passes a later build of the same commit, with newer data", () => {
    const { verdict, findings } = against((data) => {
      data.repositories.Press = { stars: 5, pushed: "2026-12-29" };
      // A year on GitHub drops its oldest days, and merged work can still add to recent ones.
      data.contributions.days = calendar({ "2026-12-20": 12, "2026-12-22": 4, "2026-12-23": 4 });
      for (const place of Object.keys(data.contributions.shown)) {
        data.contributions.shown[place] = 20;
      }
    });

    expect(findings).toEqual([]);
    expect(verdict).toBe("pass");
  });

  it.each<[string, (data: GithubData) => void, string]>([
    [
      "a card without its repository line",
      (data) => (data.repositories.Press = null),
      "Press shows no repository data",
    ],
    ["a card that is gone", (data) => delete data.repositories.causet, "causet"],
    ["an empty calendar", (data) => (data.contributions.days = {}), "no contribution calendar"],
    [
      "a hero stat from other data than the heatmap",
      (data) => (data.contributions.shown["12-month stat"] = 99),
      "12-month stat",
    ],
    [
      "a 30-day stat that is not the last 30 days",
      (data) => (data.contributions.shown["30-day stat"] = null),
      "30-day stat",
    ],
    [
      "a day missing from the calendar",
      (data) => {
        data.contributions.days = calendar({ "2026-12-20": 12, "2026-12-22": 3 }, 366);
        delete data.contributions.days["2026-12-21"];
      },
      "2026-12-21",
    ],
    [
      "a calendar cut short, whatever its totals",
      (data) => {
        data.contributions.days = calendar({ "2026-12-20": 12, "2026-12-22": 3 }, 364);
      },
      "only 364 days",
    ],
    ["no source marker", (data) => (data.source = null), "source"],
  ])("fails on %s", (_name, change, message) => {
    const { verdict, findings } = against(change);

    expect(verdict).toBe("fail");
    expect(findings).toMatchObject([{ severity: "block", check: "github data", subject: "/" }]);
    expect(findings[0].message).toContain(message);
  });

  it("counts the 30-day stat over the calendar's last 30 days only", () => {
    const october = Array.from({ length: 31 }, (_, day) => String(day + 1).padStart(2, "0"));
    const days = calendar(Object.fromEntries(october.map((day) => [`2026-10-${day}`, 1])));
    const month = (shown: number) => (data: GithubData) => {
      data.contributions.days = days;
      for (const place of Object.keys(data.contributions.shown)) {
        data.contributions.shown[place] = 31;
      }
      data.contributions.shown["30-day stat"] = shown;
    };
    const verdict = (shown: number) =>
      compare(withData(month(shown)), SAME_PIXELS, withData(month(30))).verdict;

    expect(verdict(30)).toBe("pass");
    expect(verdict(31)).toBe("fail");
  });

  it.each<[string, (data: GithubData) => void, string]>([
    ["the reviewed fallback data", (data) => (data.source = "fallback"), "fallback"],
    [
      "an older repository push",
      (data) => (data.repositories.Press = { stars: 2, pushed: "2026-12-01" }),
      "2026-12-01",
    ],
    [
      "fewer stars",
      (data) => (data.repositories.Press = { stars: 1, pushed: "2026-12-20" }),
      "1 stars",
    ],
    [
      "a calendar that ends earlier",
      (data) => {
        data.contributions.days = calendar({ "2026-12-20": 15, "2026-12-21": 0 });
      },
      "2026-12-21",
    ],
    [
      "less history on the days both cover, as a token that sees less would give",
      (data) => {
        data.contributions.days = calendar({ "2026-12-22": 2, "2026-12-23": 13 });
      },
      "2 contributions",
    ],
  ])("asks for review on %s", (_name, change, message) => {
    const { verdict, findings } = against(change);

    expect(verdict).toBe("review");
    expect(findings).toMatchObject([{ severity: "review", check: "github data", subject: "/" }]);
    expect(findings[0].message).toContain(message);
  });

  it("fails when the candidate's data was not captured", () => {
    const { verdict, findings } = compare(liveCapture(), SAME_PIXELS, withData());

    expect(verdict).toBe("fail");
    expect(findings).toMatchObject([{ severity: "block", check: "github data" }]);
  });

  it("refuses a baseline built from fallback data, but not a fallback export of its own", () => {
    const fallback = withData((data) => (data.source = "fallback"));

    expect(findInconsistencies(fallback)).toEqual([expect.stringContaining("fallback")]);
    expect(findInconsistencies({ ...fallback, kind: "rollback" })).toHaveLength(1);
    const { githubData: data } = fallback.http;
    const exported = exportCapture();
    expect(
      findInconsistencies({ ...exported, http: { ...exported.http, githubData: data } })
    ).toEqual([]);
  });

  it("refuses a baseline that shows no repositories", () => {
    const capture = withData((data) => (data.repositories = {}));

    expect(findInconsistencies(capture)).toEqual(["no repository data"]);
  });

  it("refuses a baseline whose totals disagree", () => {
    const capture = withData((data) => (data.contributions.shown["heatmap total"] = 1));

    expect(findInconsistencies(capture)).toEqual([expect.stringContaining("heatmap total")]);
  });
});

describe("compareCaptures on a site with other addresses", () => {
  const WWW = "https://www.example.test/about?from=www";
  const redirected = () => ({
    status: 200,
    redirects: [{ status: 301, location: "https://example.test/about?from=www" }],
    destination: "/about?from=www",
  });
  const withAlias = (alias: object = redirected(), make = liveCapture) => {
    const capture = make();
    return { ...capture, http: { ...capture.http, aliases: { [WWW]: alias } } };
  };

  it("passes a live site whose alias still leads to the same page", () => {
    expect(compare(withAlias(), SAME_PIXELS, withAlias()).findings).toEqual([]);
  });

  it.each([
    ["leads to the home page instead", { ...redirected(), destination: "/" }],
    ["serves a second copy of the site", { ...redirected(), redirects: [], destination: WWW }],
    ["answers with an error", { ...redirected(), status: 522 }],
  ])("fails when an alias %s", (_name, alias) => {
    const { findings } = compare(withAlias(alias), SAME_PIXELS, withAlias());

    expect(findings).toMatchObject([{ severity: "block", check: "alias", subject: WWW }]);
    expect(findInconsistencies(withAlias(alias))).toEqual([expect.stringContaining(WWW)]);
  });

  it("fails when a live candidate's alias was not captured or takes another route", () => {
    const temporary = redirected();
    temporary.redirects[0].status = 302;

    for (const candidate of [liveCapture(), withAlias(temporary)]) {
      expect(compare(candidate, SAME_PIXELS, withAlias()).findings).toMatchObject([
        { severity: "block", check: "alias", subject: WWW },
      ]);
    }
  });

  it("leaves aliases to the live domain", () => {
    const { findings, skipped } = compare(previewCapture(), SAME_PIXELS, withAlias());

    expect(findings).toEqual([]);
    expect(skipped.map(({ check }) => check)).toContain("alias");
  });

  it("still checks a live site's aliases against a baseline from its pinned deployment", () => {
    const lost = withAlias({ ...redirected(), destination: "/" });

    expect(compare(withAlias(), SAME_PIXELS, rollbackCapture()).findings).toEqual([]);
    expect(compare(lost, SAME_PIXELS, rollbackCapture()).findings).toMatchObject([
      { severity: "block", check: "alias", subject: WWW },
    ]);
  });
});

describe("findInconsistencies", () => {
  it.each([0, 2])("names a live page that loads %i analytics beacons", (count) => {
    const capture = liveCapture();
    capture.http.pages["/"].edge.analyticsBeacons = count;

    expect(findInconsistencies(capture)).toEqual([
      `/ loads ${count} analytics beacons, not exactly 1`,
    ]);
  });

  it("expects no beacon where Cloudflare adds none", () => {
    expect(findInconsistencies(previewCapture())).toEqual([]);
  });

  it("accepts a deployment that answers with one policy and one build", () => {
    expect(findInconsistencies(liveCapture())).toEqual([]);
  });

  it("names cached responses still carrying an earlier policy", () => {
    const capture = liveCapture();
    capture.http.responses["/robots.txt"].headers["content-security-policy"] = CSP.replace(
      "'none'",
      "'self'"
    );

    const [problem, ...rest] = findInconsistencies(capture);
    expect(rest).toEqual([]);
    expect(problem).toContain("content-security-policy");
    expect(problem).toContain("/robots.txt");
  });

  it("names a deployment whose pages come from two builds", () => {
    const capture = liveCapture();
    capture.http.pages["/about"] = { ...capture.http.pages["/"], buildId: "build-2" };

    expect(findInconsistencies(capture)).toEqual([expect.stringContaining("2 builds")]);
  });

  it("names a page that cannot be baselined because it is broken", () => {
    const capture = liveCapture();
    capture.http.responses["/"].status = 500;
    capture.http.responses["/nope"].status = 200;
    capture.http.pages["/nope"].edge.analyticsBeacons = 1;
    capture.browser.checks["content security policy is enforced"].ok = false;

    expect(findInconsistencies(capture)).toEqual([
      "/ answered 500, not 200",
      "/nope answered 200, not 404",
      expect.stringContaining("content security policy is enforced"),
    ]);
  });
});
