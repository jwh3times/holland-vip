import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";

const RUNS = 5;
const LHCI = createRequire(import.meta.url).resolve("@lhci/cli/src/cli.js");
// The same Puppeteer-managed path CI uses; see the note in that file.
const PUPPETEER_SCRIPT = resolve(import.meta.dirname, "../lighthouse-puppeteer.cjs");

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
}

function readRun(report) {
  const value = (audit) => report.audits[audit].numericValue;
  return {
    score: Math.round(report.categories.performance.score * 100),
    lcp: Math.round(value("largest-contentful-paint")),
    cls: Number(value("cumulative-layout-shift").toFixed(4)),
    ttfb: Math.round(value("server-response-time")),
    transferBytes: value("total-byte-weight"),
  };
}

/** Five sequential Lighthouse runs with its default mobile settings, and the median of each metric. */
export async function capturePerformance({ url, chromePath }) {
  const directory = await mkdtemp(join(tmpdir(), "parity-lighthouse-"));
  try {
    await promisify(execFile)(
      process.execPath,
      [
        LHCI,
        "collect",
        `--url=${url}`,
        `--numberOfRuns=${RUNS}`,
        `--chromePath=${chromePath}`,
        // Lighthouse CI joins this to its working directory, even when it is absolute.
        `--puppeteerScript=${relative(directory, PUPPETEER_SCRIPT)}`,
        "--settings.onlyCategories=performance",
      ],
      { cwd: directory, maxBuffer: 64 * 1024 * 1024 }
    );
    const output = join(directory, ".lighthouseci");
    const files = (await readdir(output)).filter((name) => /^lhr-.*\.json$/.test(name)).sort();
    const reports = await Promise.all(
      files.map(async (name) => JSON.parse(await readFile(join(output, name), "utf8")))
    );
    const samples = reports.map(readRun);
    const metrics = Object.keys(samples[0]);
    return {
      lighthouse: reports[0].lighthouseVersion,
      runs: samples.length,
      medians: Object.fromEntries(
        metrics.map((metric) => [metric, median(samples.map((sample) => sample[metric]))])
      ),
      samples,
    };
  } finally {
    // Windows can hold the folder for a moment after Chromium exits.
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
