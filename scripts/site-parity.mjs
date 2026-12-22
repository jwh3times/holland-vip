import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { captureBrowser } from "./parity/browser-capture.mjs";
import { compareCaptures, findInconsistencies } from "./parity/compare.mjs";
import { captureAliases, captureHttp, captureHttpRedirect } from "./parity/http-capture.mjs";
import { identifyDeployment } from "./parity/identify.mjs";
import { capturePerformance } from "./parity/performance-capture.mjs";
import { compareScreenshotFiles } from "./parity/pixels.mjs";
import { serveExport } from "./parity/serve-export.mjs";
import { caitlyn } from "./parity/sites/caitlyn.mjs";
import { hollandVip } from "./parity/sites/holland-vip.mjs";

const SITES = { caitlyn, "holland-vip": hollandVip };
const KINDS = ["live", "preview", "rollback", "export"];
const EXIT_CODES = { pass: 0, fail: 1, review: 2 };
const USAGE = `Usage:
  node scripts/site-parity.mjs capture --site <${Object.keys(SITES).join("|")}> --kind <${KINDS.join("|")}> --out <directory> [--url <url>] [--export <directory>]
  node scripts/site-parity.mjs compare --baseline <directory> --candidate <directory>

capture  live needs no --url; export needs --export, a static export to serve; the others need --url.
         Exits 1 when the target disagrees with itself and cannot be a baseline.
compare  Exits 0 on a pass, 1 on a regression, 2 when a difference needs a person's review, and
         writes the result to comparison.json beside the candidate's capture.`;

class UsageError extends Error {}

const captureFile = (directory) => join(directory, "capture.json");
const comparisonFile = (directory) => join(directory, "comparison.json");
const screenshotDirectory = (directory) => join(directory, "screenshots");

async function capture({ site, kind, url, export: exportRoot, out }) {
  const profile = Object.hasOwn(SITES, site ?? "") ? SITES[site] : undefined;
  if (!profile || !KINDS.includes(kind) || !out) throw new UsageError();
  if ((kind === "export") !== Boolean(exportRoot)) throw new UsageError();
  if (kind !== "live" && kind !== "export" && !url) throw new UsageError();

  const server = kind === "export" ? await serveExport(resolve(exportRoot)) : undefined;
  const target = new URL(server?.url ?? url ?? profile.liveUrl).origin;
  const browserServer = await chromium.launchServer();
  const browser = await chromium.connect(browserServer.wsEndpoint());
  try {
    await mkdir(out, { recursive: true });
    // If this capture fails, nothing of an earlier one may pass for its result.
    for (const stale of [captureFile(out), comparisonFile(out)]) await rm(stale, { force: true });
    const [http, browserResult] = await Promise.all([
      captureHttp({ url: target, profile }),
      captureBrowser({
        browser,
        url: target,
        kind,
        profile,
        directory: screenshotDirectory(out),
      }),
    ]);
    const buildId = http.pages["/"]?.buildId ?? null;
    const deployment =
      kind === "live" ? await identifyDeployment({ ...profile, buildId }) : undefined;
    // Alone and last: anything else running at the same time would distort the timings.
    const performance =
      kind === "export"
        ? undefined
        : await capturePerformance({
            url: target,
            chromePath: browserServer.process().spawnfile,
          });

    const { screenshots, checks } = browserResult;
    const result = {
      site,
      kind,
      capturedAt: new Date().toISOString(),
      source: {
        repository: profile.repository,
        commit: deployment?.commit ?? null,
        deployedAt: deployment?.deployedAt ?? null,
        buildId,
      },
      environment: {
        platform: process.platform,
        cpu: cpus()[0].model.trim(),
        chromium: browser.version(),
      },
      masks: { screenshots: profile.masks, text: profile.dynamicText },
      http: {
        ...http,
        httpRedirect: kind === "live" ? await captureHttpRedirect(target) : null,
        ...(kind === "live" &&
          profile.aliases && { aliases: await captureAliases(target, profile.aliases) }),
      },
      browser: { checks },
      performance,
      screenshots,
    };
    await writeFile(captureFile(out), `${JSON.stringify(result, null, 2)}\n`);
    console.log(`Captured build ${buildId} (${kind}) in ${captureFile(out)}`);
    if (deployment) {
      console.log(`Pinned deployment, for the private record only: ${deployment.url}`);
    }
    const problems = findInconsistencies(result);
    for (const problem of problems) console.error(`NOT A BASELINE: ${problem}`);
    return problems.length > 0 ? 1 : 0;
  } finally {
    await browser.close();
    await browserServer.close();
    await server?.close();
  }
}

async function compare({ baseline, candidate }) {
  if (!baseline || !candidate) throw new UsageError();
  const [before, after] = await Promise.all(
    [baseline, candidate].map(async (directory) =>
      JSON.parse(await readFile(captureFile(directory), "utf8"))
    )
  );
  const browser = await chromium.launch();
  let visual;
  try {
    visual = await compareScreenshotFiles(
      browser,
      before.screenshots,
      screenshotDirectory(baseline),
      screenshotDirectory(candidate)
    );
  } finally {
    await browser.close();
  }
  const { verdict, findings, skipped } = compareCaptures(before, after, { visual });
  const identity = ({ site, kind, capturedAt, source, environment }) => ({
    site,
    kind,
    capturedAt,
    source,
    environment,
  });
  const record = {
    comparedAt: new Date().toISOString(),
    baseline: identity(before),
    candidate: identity(after),
    verdict,
    findings,
    skipped,
    screenshots: visual,
  };
  await writeFile(comparisonFile(candidate), `${JSON.stringify(record, null, 2)}\n`);
  // One difference often covers every path, so say it once with the paths it covers.
  const lines = new Map();
  for (const { severity, check, subject, message } of findings) {
    const line = `${severity.toUpperCase()} ${check}: ${message}`;
    lines.set(line, [...(lines.get(line) ?? []), subject]);
  }
  for (const [line, subjects] of lines) console.log(`${line}\n    on ${subjects.join(", ")}`);
  for (const { check, reason } of skipped) console.log(`SKIPPED ${check}: ${reason}`);
  console.log(`Build ${after.source.buildId} against ${before.source.buildId}: ${verdict}`);
  return EXIT_CODES[verdict];
}

async function main(args) {
  const [command, ...rest] = args;
  const stringOptions = (names) =>
    Object.fromEntries(names.map((name) => [name, { type: "string" }]));
  const commands = {
    capture: [capture, stringOptions(["site", "kind", "url", "export", "out"])],
    compare: [compare, stringOptions(["baseline", "candidate"])],
  };
  try {
    if (!Object.hasOwn(commands, command ?? "")) throw new UsageError();
    const [run, options] = commands[command];
    return await run(parseArgs({ args: rest, options }).values);
  } catch (error) {
    const misused = error instanceof UsageError || String(error.code).startsWith("ERR_PARSE_ARGS");
    console.error(misused ? USAGE : `site-parity failed: ${error.stack}`);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
