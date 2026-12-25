import { isDeepStrictEqual } from "node:util";
import { parseCsp, SECURITY_HEADERS } from "../check-production-smoke.mjs";
import { findDataProblems, findOlderData } from "./github-data.mjs";

/** The review thresholds agreed in #349 and restated in #363. */
const THRESHOLDS = {
  changedPixels: 0.001,
  performanceRuns: 5,
  scoreDrop: 5,
  lcpGrowth: 0.1,
  clsIncrease: 0.02,
  ttfbGrowth: 0.2,
  transferGrowth: 0.05,
};

const BLOCKING_HEADERS = new Set([
  "content-security-policy",
  ...SECURITY_HEADERS.map(([name]) => name),
]);

/**
 * What each kind of target can answer.
 *
 * `liveDomain`: Cloudflare edits the HTML, sets cache lifetimes and redirects plain HTTP and other
 * host names.
 * `beacon`: Cloudflare adds the Web Analytics beacon; anywhere else there must be none.
 * `noindex`: whether X-Robots-Tag is the site's own, added by the host, or required of the target.
 * `baseline`: whether a capture of it can stand for the production site.
 */
const TRAITS = {
  live: { liveDomain: true, beacon: true, noindex: "own", baseline: true },
  rollback: { liveDomain: false, beacon: true, noindex: "host", baseline: true },
  preview: { liveDomain: false, beacon: false, noindex: "required", baseline: false },
  export: { liveDomain: false, beacon: false, noindex: "own", baseline: false },
};

/**
 * What Workers Static Assets answers differently from Pages, as the owner has accepted it for both
 * sites. An entry here counts for each of them, so a difference accepted for one belongs in that
 * site's own list below.
 */
const ACCEPTED_ON_BOTH = [
  { check: "content type", was: "application/javascript", is: "text/javascript" },
  ...["text/html", "text/css", "text/plain"].map((type) => ({
    check: "content type",
    was: `${type}; charset=utf-8`,
    is: type,
  })),
  {
    check: "cache-control",
    status: 404,
    was: "no-store",
    is: "public, max-age=0, must-revalidate",
  },
  { check: "access-control-allow-origin", was: "*", is: undefined },
];

/**
 * The header differences the owner has accepted, by site (#368, #369). Only these exact values are
 * accepted, and only on a preview: any other change to the same header still counts, and so does the
 * same change on a Pages deployment.
 */
const ACCEPTED_ON_PREVIEW = { caitlyn: ACCEPTED_ON_BOTH, "holland-vip": ACCEPTED_ON_BOTH };

/** Floating-point slack, so a change exactly on a threshold counts as reaching it. */
const EPSILON = 1e-9;

const HOST_ADDED = {
  check: "hosting behaviour",
  reason: "a locally served export has no host cache, compression or added headers",
};
const LIVE_EDITS = {
  check: "edge page edits",
  reason: "Cloudflare edits these responses on the live domain only",
};
const EDGE_CACHE = {
  check: "edge cache",
  reason: "the zone caches static files on the live domain only",
};

const extension = (path) => path.slice(path.lastIndexOf("."));
const show = (value) => (typeof value === "string" ? value : JSON.stringify(value)) ?? "nothing";

function sameHeader(name, left, right) {
  if (name !== "content-security-policy" || left === undefined || right === undefined) {
    return left === right;
  }
  return isDeepStrictEqual(parseCsp(left), parseCsp(right));
}

/** The cache lifetime a static file would have without the four hours the zone gives it. */
const withoutZoneLifetime = (value) => value?.replace("max-age=14400", "max-age=0");

/**
 * @typedef {object} Finding
 * @property {"block" | "review" | "advisory" | "accepted"} severity
 * @property {string} check
 * @property {string} subject the path, browser check, metric or screenshot it is about
 * @property {string} message
 */

/** Collects findings, and each check that could not apply, once however many paths it covers. */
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

  skip({ check, reason }) {
    this.skipped.set(check, reason);
  }
}

/** Reports a header difference, as `accepted` where the owner has accepted it on this candidate. */
function differHeader(report, severity, { check, path, status, was, is }, { site, kind }) {
  const accepted = (kind === "preview" && ACCEPTED_ON_PREVIEW[site]) || [];
  const matches = accepted.some(
    (entry) =>
      entry.check === check &&
      entry.was === was &&
      entry.is === is &&
      (entry.status === undefined || entry.status === status)
  );
  report.differ(matches ? "accepted" : severity, check, path, was, is);
}

function compareHeaders(report, path, before, after, { baseline, candidate }) {
  const crossesLive = TRAITS[baseline.kind].liveDomain !== TRAITS[candidate.kind].liveDomain;
  const names = new Set([...Object.keys(before.headers), ...Object.keys(after.headers)]);
  for (const name of names) {
    const [was, is] = [before.headers[name], after.headers[name]];
    if (name === "x-robots-tag" || sameHeader(name, was, is)) continue;
    if (BLOCKING_HEADERS.has(name)) {
      report.differ("block", name, path, was, is);
    } else if (candidate.kind === "export" && is === undefined) {
      report.skip(HOST_ADDED);
    } else if (
      crossesLive &&
      /^(file|asset)$/.test(before.role) &&
      (name === "accept-ranges" ||
        (name === "cache-control" && withoutZoneLifetime(was) === withoutZoneLifetime(is)))
    ) {
      report.skip(EDGE_CACHE);
    } else {
      const difference = { check: name, path, status: after.status, was, is };
      differHeader(report, "review", difference, candidate);
    }
  }
}

function compareIndexing(report, path, before, after, { baseline, candidate }) {
  const is = after.headers["x-robots-tag"];
  // A noindex the baseline's host added is not the site's, so the site is expected to have none.
  const was = TRAITS[baseline.kind].noindex === "own" ? before.headers["x-robots-tag"] : undefined;
  const { noindex } = TRAITS[candidate.kind];
  if (noindex === "required") {
    if (after.status === 200 && !/noindex/i.test(is ?? "")) {
      report.differ("block", "indexing", path, "noindex on a preview", is);
    }
  } else if (was !== is) {
    if (noindex === "own") report.differ("block", "indexing", path, was, is);
    else
      report.skip({ check: "indexing", reason: "pages.dev adds noindex to a pinned deployment" });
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
  const [was, is] = [before.contentType, after.contentType];
  if (was !== is) {
    const difference = { check: "content type", path, status: after.status, was, is };
    differHeader(report, "block", difference, captures.candidate);
  }
  compareHeaders(report, path, before, after, captures);
  compareIndexing(report, path, before, after, captures);
  if (captures.candidate.kind === "export") {
    report.skip(HOST_ADDED);
    return;
  }
  for (const [name, check] of [
    ["compressed", "compression"],
    ["revalidates", "revalidation"],
  ]) {
    if (!before[name] || after[name]) continue;
    // The zone drops the ETag of whatever it rewrites, which a baseline from elsewhere still has.
    const { baseline, candidate } = captures;
    const rewritten = after.edgeManaged !== null || after.contentType?.includes("html");
    if (
      name === "revalidates" &&
      rewritten &&
      TRAITS[candidate.kind].liveDomain &&
      !TRAITS[baseline.kind].liveDomain
    ) {
      report.skip(LIVE_EDITS);
    } else {
      report.differ("review", check, path, true, false);
    }
  }
}

/** The zone sends plain HTTP to HTTPS, which only a live capture can show. */
function compareHttpRedirect(report, baseline, candidate) {
  const check = "http to https redirect";
  if (!TRAITS[candidate.kind].liveDomain) {
    report.skip({ check, reason: "the zone redirects on the live domain only" });
    return;
  }
  const [was, is] = [baseline.http.httpRedirect, candidate.http.httpRedirect];
  if (TRAITS[baseline.kind].liveDomain) {
    if (!isDeepStrictEqual(was, is)) report.differ("block", check, "http://", was, is);
  } else if (!is?.location.startsWith("https://")) {
    report.differ("block", check, "http://", "a redirect to https://", is);
  }
}

/** Why another address of the site does not lead to the same path on it, or undefined. */
function aliasProblem(alias, record) {
  if (!record) return "not captured";
  const { pathname, search } = new URL(alias);
  const { status, destination } = record;
  return status === 200 && destination === `${pathname}${search}`
    ? undefined
    : `leads to ${destination} with ${status}, not to ${pathname}${search} with 200`;
}

/** The zone also redirects the site's other host names, such as `www`. */
function compareAliases(report, baseline, candidate) {
  const check = "alias";
  const [before, after] = [baseline.http.aliases ?? {}, candidate.http.aliases ?? {}];
  const aliases = new Set([...Object.keys(before), ...Object.keys(after)]);
  if (aliases.size > 0 && !TRAITS[candidate.kind].liveDomain) {
    report.skip({ check, reason: "the zone redirects other host names to the live domain only" });
    return;
  }
  for (const alias of aliases) {
    const problem = aliasProblem(alias, after[alias]);
    if (problem) {
      report.add("block", check, alias, problem);
    } else if (before[alias] && !isDeepStrictEqual(before[alias], after[alias])) {
      report.differ("block", check, alias, before[alias], after[alias]);
    }
  }
}

/** GitHub data changes with every build, so its text is masked and it is judged on its own. */
function compareGithubData(report, { githubData: before }, { githubData: after }) {
  if (!before) return;
  const [check, subject] = ["github data", "/"];
  if (!after) {
    report.add("block", check, subject, "no GitHub data was captured");
    return;
  }
  const gone = Object.keys(before.repositories).filter((name) => !(name in after.repositories));
  const problems = [...findDataProblems(after), ...gone.map((name) => `${name} is not shown`)];
  for (const problem of problems) report.add("block", check, subject, problem);
  if (problems.length > 0) return;
  for (const change of findOlderData(before, after)) report.add("review", check, subject, change);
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

function comparePages(report, before, after, { baseline, candidate }) {
  const bothLive = TRAITS[baseline.kind].liveDomain && TRAITS[candidate.kind].liveDomain;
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
    const beacons = TRAITS[candidate.kind].beacon ? page.edge.analyticsBeacons : 0;
    if (other.edge.analyticsBeacons !== beacons) {
      report.differ("block", "analytics", path, beacons, other.edge.analyticsBeacons);
    }
    if (!bothLive) {
      report.skip(LIVE_EDITS);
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
  const bothLive = TRAITS[baseline.kind].liveDomain && TRAITS[candidate.kind].liveDomain;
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
    // HTML is compared by content and payloads name the build, so only files keep their bytes.
    if (record.role === "file" && record.sha256 !== other.sha256) {
      report.add("block", "content", path, "the file's bytes changed");
    }
    if (record.edgeManaged === other.edgeManaged) continue;
    if (bothLive) {
      report.add("review", "edge managed content", path, "Cloudflare's part of the file changed");
    } else {
      report.skip(LIVE_EDITS);
    }
  }
  compareAssets(report, before.assets, after.assets, captures);
  comparePages(report, baseline.http.pages, candidate.http.pages, captures);
  compareHttpRedirect(report, baseline, candidate);
  compareAliases(report, baseline, candidate);
  compareGithubData(report, baseline.http, candidate.http);
}

function compareBrowser(report, baseline, candidate) {
  const [before, after] = [baseline.browser.checks, candidate.browser.checks];
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [check, other] = [before[name], after[name]];
    if (check?.liveOnly && !TRAITS[candidate.kind].liveDomain) {
      report.skip({ check: name, reason: "it depends on the live domain" });
    } else if (!other) {
      report.add("block", "browser", name, "check not run");
    } else if (!other.ok) {
      report.add("block", "browser", name, `failed: ${show(other.detail)}`);
    } else if (check?.ok && !isDeepStrictEqual(check.detail, other.detail)) {
      report.differ("block", "browser", name, check.detail, other.detail);
    }
  }
}

function comparePerformance(report, baseline, candidate) {
  const versions = [baseline.performance.lighthouse, candidate.performance.lighthouse];
  if (versions[0] !== versions[1]) {
    report.differ("review", "environment", "lighthouse", ...versions);
    report.skip({ check: "performance", reason: "the Lighthouse versions differ" });
    return;
  }
  for (const { runs } of [baseline.performance, candidate.performance]) {
    if (runs < THRESHOLDS.performanceRuns) {
      report.add(
        "block",
        "performance",
        "runs",
        `${runs} runs; medians need at least ${THRESHOLDS.performanceRuns}`
      );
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
 * need a person to explain them; `advisory` ones never change the verdict, nor do the `accepted`
 * differences of a Worker. A check the target cannot answer is listed under `skipped` with the
 * reason, never silently passed.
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
  if (!TRAITS[baseline.kind].baseline) {
    const message = "a baseline must be the live site or its pinned Pages deployment";
    report.add("block", "baseline", baseline.kind, message);
  }
  for (const problem of findInconsistencies(baseline)) {
    report.add("block", "baseline", baseline.kind, problem);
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
    const reason = "a loopback server says nothing about hosted timings";
    report.skip({ check: "performance", reason });
  } else if (!candidate.performance || !baseline.performance) {
    report.add("block", "capture", "performance", "no performance runs were captured");
  } else if (comparable) {
    comparePerformance(report, baseline, candidate);
  } else {
    report.skip({ check: "performance", reason: "the environments differ" });
  }
  if (comparable) compareScreenshots(report, baseline, visual);
  else report.skip({ check: "screenshots", reason: "the environments differ" });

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
export function findInconsistencies({ kind, http, browser }) {
  const problems = [];
  const entries = Object.entries(http.responses);

  for (const name of BLOCKING_HEADERS) {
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

  if (TRAITS[kind].beacon) {
    for (const [path, { edge }] of Object.entries(http.pages)) {
      if (http.responses[path]?.status !== 200 || edge.analyticsBeacons === 1) continue;
      problems.push(`${path} loads ${edge.analyticsBeacons} analytics beacons, not exactly 1`);
    }
  }

  for (const [alias, record] of Object.entries(http.aliases ?? {})) {
    const problem = aliasProblem(alias, record);
    if (problem) problems.push(`${alias} ${problem}`);
  }

  if (http.githubData) {
    problems.push(...findDataProblems(http.githubData));
    if (TRAITS[kind].baseline && http.githubData.source === "fallback") {
      problems.push("the page was built from fallback GitHub data");
    }
  }

  const builds = new Set(Object.values(http.pages).map(({ buildId }) => buildId));
  if (builds.size > 1) problems.push(`pages come from ${builds.size} builds`);

  for (const [name, { ok, detail }] of Object.entries(browser?.checks ?? {})) {
    if (!ok) problems.push(`browser check failed: ${name} (${show(detail)})`);
  }
  return problems;
}
