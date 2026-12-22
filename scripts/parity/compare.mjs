import { isDeepStrictEqual } from "node:util";
import { parseCsp } from "../check-production-smoke.mjs";

/** The review thresholds agreed in #349 and restated in #363. */
export const THRESHOLDS = {
  changedPixels: 0.001,
  performanceRuns: 5,
  scoreDrop: 5,
  lcpGrowth: 0.1,
  clsIncrease: 0.02,
  ttfbGrowth: 0.2,
  transferGrowth: 0.05,
};

const SECURITY_HEADERS = new Set([
  "content-security-policy",
  "permissions-policy",
  "referrer-policy",
  "strict-transport-security",
  "x-content-type-options",
  "x-dns-prefetch-control",
  "x-frame-options",
]);

/** Floating-point slack, so a change exactly on a threshold counts as reaching it. */
const EPSILON = 1e-9;

const HOST_ADDED = [
  "hosting behaviour",
  "a locally served export has no host cache, compression or added headers",
];
const LIVE_EDITS = ["edge page edits", "Cloudflare edits these responses on the live domain only"];

const extension = (path) => path.slice(path.lastIndexOf("."));
const show = (value) => (typeof value === "string" ? value : JSON.stringify(value)) ?? "nothing";

function sameHeader(name, left, right) {
  if (name !== "content-security-policy" || left === undefined || right === undefined) {
    return left === right;
  }
  return isDeepStrictEqual(parseCsp(left), parseCsp(right));
}

/** Collects findings, and each check that could not apply, once however many paths it covers. */
/**
 * @typedef {object} Finding
 * @property {"block" | "review" | "advisory"} severity
 * @property {string} check
 * @property {string} subject the path, browser check, metric or screenshot it is about
 * @property {string} message
 */

class Report {
  /** @type {Finding[]} */
  findings = [];
  /** @type {Map<string, string>} */
  skipped = new Map();

  add(severity, check, subject, message) {
    this.findings.push({ severity, check, subject, message });
  }

  differ(severity, check, subject, before, after) {
    this.add(severity, check, subject, `expected ${show(before)}, found ${show(after)}`);
  }

  skip(check, reason) {
    this.skipped.set(check, reason);
  }
}

function compareHeaders(report, path, before, after, { baseline, candidate }) {
  const crossesLive =
    baseline.kind !== candidate.kind && [baseline.kind, candidate.kind].includes("live");
  const names = new Set([...Object.keys(before.headers), ...Object.keys(after.headers)]);
  for (const name of names) {
    const [was, is] = [before.headers[name], after.headers[name]];
    if (name === "x-robots-tag" || sameHeader(name, was, is)) continue;
    if (SECURITY_HEADERS.has(name)) {
      report.differ("block", name, path, was, is);
    } else if (candidate.kind === "export") {
      report.skip(...HOST_ADDED);
    } else if (name === "cache-control" && crossesLive && /^(file|asset)$/.test(before.role)) {
      report.skip("edge cache lifetime", "the zone sets it on the live domain only");
    } else {
      report.differ("review", name, path, was, is);
    }
  }
}

function compareIndexing(report, path, before, after, candidate) {
  const [was, is] = [before.headers["x-robots-tag"], after.headers["x-robots-tag"]];
  if (candidate.kind === "live" && was !== is) report.differ("block", "indexing", path, was, is);
  if (candidate.kind === "preview" && after.status === 200 && !/noindex/i.test(is ?? "")) {
    report.differ("block", "indexing", path, "noindex on a preview", is);
  }
}

function compareResponse(report, path, before, after, captures) {
  if (before.status !== after.status) {
    report.differ("block", "status", path, before.status, after.status);
    return;
  }
  if (!isDeepStrictEqual(before.redirects, after.redirects)) {
    report.differ("block", "redirects", path, before.redirects, after.redirects);
  }
  if (before.contentType !== after.contentType) {
    report.differ("block", "content type", path, before.contentType, after.contentType);
  }
  compareHeaders(report, path, before, after, captures);
  compareIndexing(report, path, before, after, captures.candidate);
  if (captures.candidate.kind === "export") {
    report.skip(...HOST_ADDED);
    return;
  }
  for (const [name, check] of [
    ["compressed", "compression"],
    ["revalidates", "revalidation"],
  ]) {
    if (before[name] && !after[name]) report.differ("review", check, path, true, false);
  }
}

/** Build output is renamed whenever its bytes change, so it is compared by type, not by path. */
function compareAssets(report, before, after, captures) {
  const types = new Set(Object.keys(before).map(extension));
  for (const type of types) {
    if (!Object.keys(after).some((path) => extension(path) === type)) {
      report.add("block", "assets", type, `no ${type} asset is referenced any more`);
    }
  }
  for (const [path, record] of Object.entries(after)) {
    const twin = before[path];
    const [, reference] =
      Object.entries(before).find(([known]) => extension(known) === extension(path)) ?? [];
    if (!reference) {
      report.add("review", "assets", path, `the baseline has no ${extension(path)} asset`);
      continue;
    }
    compareResponse(report, path, twin ?? reference, record, captures);
    if (twin && record.status === 200 && twin.sha256 !== record.sha256) {
      report.add("block", "content", path, "the same hashed name serves different bytes");
    }
  }
  const fonts = (assets) =>
    Object.entries(assets)
      .filter(([path]) => extension(path) === ".woff2")
      .map(([, { sha256 }]) => sha256)
      .sort();
  if (!isDeepStrictEqual(fonts(before), fonts(after))) {
    report.add("block", "fonts", ".woff2", "the set of font files changed");
  }
}

function comparePages(report, before, after, { candidate }) {
  for (const [path, page] of Object.entries(before)) {
    const other = after[path];
    if (!other) {
      report.add("block", "page", path, "page not captured");
      continue;
    }
    for (const key of Object.keys(page.metadata)) {
      if (!isDeepStrictEqual(page.metadata[key], other.metadata[key])) {
        report.differ("block", `metadata: ${key}`, path, page.metadata[key], other.metadata[key]);
      }
    }
    if (!isDeepStrictEqual(page.links, other.links)) {
      report.differ("block", "links", path, page.links, other.links);
    }
    if (page.text !== other.text) {
      let at = 0;
      while (at < page.text.length && page.text[at] === other.text[at]) at += 1;
      const near = (text) => text.slice(Math.max(0, at - 20), at + 60);
      report.differ("block", "text", path, near(page.text), near(other.text));
    }
    const beacons = candidate.kind === "preview" ? 0 : page.edge.analyticsBeacons;
    if (candidate.kind !== "export" && other.edge.analyticsBeacons !== beacons) {
      report.differ("block", "analytics", path, beacons, other.edge.analyticsBeacons);
    }
    if (candidate.kind !== "live") {
      report.skip(...LIVE_EDITS);
      continue;
    }
    for (const edit of ["emailObfuscation", "scriptDetection"]) {
      if (page.edge[edit] !== other.edge[edit]) {
        report.differ("review", edit, path, page.edge[edit], other.edge[edit]);
      }
    }
  }
}

function compareHttp(report, captures) {
  const { baseline, candidate } = captures;
  const split = ({ responses }) => {
    const assets = {};
    const named = {};
    for (const [path, record] of Object.entries(responses)) {
      (record.role === "asset" ? assets : named)[path] = record;
    }
    return { assets, named };
  };
  const [before, after] = [split(baseline.http), split(candidate.http)];
  for (const [path, record] of Object.entries(before.named)) {
    const other = after.named[path];
    if (!other) {
      report.add("block", "response", path, "path not captured");
      continue;
    }
    compareResponse(report, path, record, other, captures);
    // Pages are compared by content and payloads name the build, so only files keep their bytes.
    if (record.role === "file" && record.sha256 !== other.sha256) {
      report.add("block", "content", path, "the file's bytes changed");
    }
    if (record.edgeManaged === other.edgeManaged) continue;
    if (candidate.kind === "live") {
      report.add("review", "edge managed content", path, "Cloudflare's part of the file changed");
    } else {
      report.skip(...LIVE_EDITS);
    }
  }
  compareAssets(report, before.assets, after.assets, captures);
  comparePages(report, baseline.http.pages, candidate.http.pages, captures);
  if (candidate.kind !== "live") {
    report.skip("http to https redirect", "the zone redirects on the live domain only");
  } else if (!isDeepStrictEqual(baseline.http.httpRedirect, candidate.http.httpRedirect)) {
    const [was, is] = [baseline.http.httpRedirect, candidate.http.httpRedirect];
    report.differ("block", "http to https redirect", "http://", was, is);
  }
}

function compareBrowser(report, baseline, candidate) {
  for (const [name, check] of Object.entries(baseline.browser.checks)) {
    const other = candidate.browser.checks[name];
    if (check.liveOnly && candidate.kind !== "live") {
      report.skip(name, "it depends on the live domain");
    } else if (!other) {
      report.add("block", "browser", name, "check not run");
    } else if (!other.ok) {
      report.add("block", "browser", name, `failed: ${show(other.detail)}`);
    }
  }
}

function comparePerformance(report, baseline, candidate) {
  for (const { runs } of [baseline.performance, candidate.performance]) {
    if (runs < THRESHOLDS.performanceRuns) {
      report.add("block", "performance", "runs", `${runs} runs; medians need at least 5`);
    }
  }
  const [was, is] = [baseline.performance.medians, candidate.performance.medians];
  const grew = (metric, share) => is[metric] >= was[metric] * (1 + share) - EPSILON;
  const reached = {
    score: was.score - is.score >= THRESHOLDS.scoreDrop - EPSILON,
    lcp: grew("lcp", THRESHOLDS.lcpGrowth),
    cls: is.cls - was.cls >= THRESHOLDS.clsIncrease - EPSILON,
    ttfb: grew("ttfb", THRESHOLDS.ttfbGrowth),
    transferBytes: grew("transferBytes", THRESHOLDS.transferGrowth),
  };
  for (const [metric, regressed] of Object.entries(reached)) {
    if (regressed) report.differ("advisory", "performance", metric, was[metric], is[metric]);
  }
}

function compareScreenshots(report, baseline, visual) {
  for (const name of baseline.screenshots) {
    const result = visual.find((entry) => entry.name === name);
    if (!result) {
      report.add("block", "screenshot", name, "screenshot not captured");
    } else if (!result.sameSize) {
      report.add("review", "screenshot", name, "the page changed size");
    } else if (result.ratio > THRESHOLDS.changedPixels) {
      const percent = (result.ratio * 100).toFixed(2);
      report.add("review", "screenshot", name, `${percent}% of pixels changed`);
    }
  }
}

/**
 * Compares a candidate or rollback capture with the baseline.
 *
 * `block` findings are regressions a visitor, crawler or browser could observe; `review` findings
 * need a person to explain them; `advisory` ones never change the verdict. A check the target
 * cannot answer is listed under `skipped` with the reason, never silently passed.
 *
 * @param {object} baseline
 * @param {object} candidate
 * @param {{ visual?: Array<{ name: string, ratio: number, sameSize: boolean }> }} [options] one
 *   result per screenshot pair
 * @returns {{
 *   verdict: "pass" | "review" | "fail",
 *   findings: Finding[],
 *   skipped: Array<{ check: string, reason: string }>,
 * }}
 */
export function compareCaptures(baseline, candidate, { visual = [] } = {}) {
  const report = new Report();
  const captures = { baseline, candidate };
  if (baseline.site !== candidate.site) {
    report.differ("block", "site", candidate.site, baseline.site, candidate.site);
  }
  compareHttp(report, captures);

  if (candidate.browser) compareBrowser(report, baseline, candidate);
  else report.add("block", "capture", "browser", "no browser checks were captured");

  const comparable = isDeepStrictEqual(baseline.environment, candidate.environment);
  if (!comparable) {
    const message = `measured in ${show(candidate.environment)}, the baseline in ${show(baseline.environment)}: recapture both in one environment`;
    report.add("review", "environment", "environment", message);
  }
  if (candidate.kind === "export") {
    report.skip("performance", "a loopback server says nothing about hosted timings");
  } else if (!candidate.performance) {
    report.add("block", "capture", "performance", "no performance runs were captured");
  } else if (comparable) {
    comparePerformance(report, baseline, candidate);
  } else {
    report.skip("performance", "the environments differ");
  }
  if (comparable) compareScreenshots(report, baseline, visual);
  else report.skip("screenshots", "the environments differ");

  const has = (severity) => report.findings.some((finding) => finding.severity === severity);
  return {
    verdict: has("block") ? "fail" : has("review") ? "review" : "pass",
    findings: report.findings,
    skipped: [...report.skipped].map(([check, reason]) => ({ check, reason })),
  };
}

/**
 * Why one capture cannot serve as a baseline: a deployment that disagrees with itself, such as an
 * edge cache still holding an earlier policy, or one that is broken outright.
 */
export function findInconsistencies({ http, browser }) {
  const problems = [];
  const entries = Object.entries(http.responses);

  for (const name of SECURITY_HEADERS) {
    const groups = [];
    for (const [path, { headers }] of entries) {
      const group = groups.find(({ value }) => sameHeader(name, value, headers[name]));
      if (group) group.paths.push(path);
      else groups.push({ value: headers[name], paths: [path] });
    }
    groups.sort((left, right) => right.paths.length - left.paths.length);
    for (const { value, paths } of groups.slice(1)) {
      problems.push(`${name} differs on ${paths.join(", ")}: ${show(value)}`);
    }
  }

  for (const [path, { role, status }] of entries) {
    const expected = role === "missing" ? 404 : 200;
    if (status !== expected) problems.push(`${path} answered ${status}, not ${expected}`);
  }

  const builds = new Set(Object.values(http.pages).map(({ buildId }) => buildId));
  if (builds.size > 1) problems.push(`pages come from ${builds.size} builds`);

  for (const [name, { ok, detail }] of Object.entries(browser?.checks ?? {})) {
    if (!ok) problems.push(`browser check failed: ${name} (${show(detail)})`);
  }
  return problems;
}
