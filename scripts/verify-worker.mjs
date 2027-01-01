import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { addSummary, setOutputs } from "./step-output.mjs";
import { hasLiveData, MANIFEST_FILE, SITE } from "./build-manifest.mjs";
import {
  ANALYTICS_SCRIPT_URL,
  MISSING_PAGE,
  PRODUCTION_SITE_URL,
  fetchWithRetry,
  runProductionSmoke,
} from "./check-production-smoke.mjs";

/**
 * @typedef {import("./build-manifest.mjs").BuildManifest} BuildManifest
 * @typedef {(url: URL | string, init?: RequestInit) => Promise<Response>} FetchRequest
 * @typedef {(milliseconds: number) => Promise<unknown>} Sleep
 */

const POLL_MS = 5000;
/** Right answers in a row before the deployment counts as settled across Cloudflare's network. */
const SETTLED = 3;
const REQUEST_ATTEMPTS = 3;

/**
 * @typedef {object} Deployment
 * @property {BuildManifest} build
 * @property {{
 *   name: string,
 *   versionId: string,
 *   deploymentId: string,
 *   traffic: Array<{ versionId: string, percentage: number }>,
 *   targets: string[],
 * }} worker
 */

/**
 * Picks one entry from the file Wrangler writes to WRANGLER_OUTPUT_FILE_PATH.
 * @param {string} output
 * @param {string} wanted the entry's type
 */
export const readWranglerOutput = (output, wanted) =>
  output
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line))
    .find(({ type }) => type === wanted);

/**
 * Ties the build to the Worker version and deployment it became. It checks only that Wrangler
 * recorded a version, so that a deployment that fails verification is on record too.
 *
 * @param {{ output: string, status: string, manifest: BuildManifest }} options `output` is the
 *   file Wrangler writes to WRANGLER_OUTPUT_FILE_PATH, `status` what
 *   `wrangler deployments status --json` printed after it. The status names who deployed, so only
 *   the fields picked here may be published.
 * @returns {Deployment}
 */
export function readDeployment({ output, status, manifest }) {
  return { build: manifest, worker: readWorker(output, status) };
}

/**
 * @param {string} output
 * @param {string} status
 * @returns {Deployment["worker"]}
 */
function readWorker(output, status) {
  const deploy = readWranglerOutput(output, "deploy");
  assert(deploy?.version_id, "Wrangler recorded no deployment");
  const { id: deploymentId, versions } = JSON.parse(status);
  assert(deploymentId, "Wrangler recorded no deployment ID");
  return {
    name: deploy.worker_name,
    versionId: deploy.version_id,
    deploymentId,
    traffic: versions.map(({ version_id: versionId, percentage }) => ({ versionId, percentage })),
    targets: deploy.targets,
  };
}

/** @param {Deployment["worker"]} worker */
function hasAllTraffic({ versionId, traffic }) {
  return (
    traffic.length === 1 && traffic[0].versionId === versionId && traffic[0].percentage === 100
  );
}

/**
 * The status API can still report the previous deployment just after a publish.
 * Hand the final snapshot to verification even on timeout so it records the mismatch.
 * @param {string} output
 * @param {() => string} readStatus
 * @param {Sleep} [sleep]
 */
export async function pollDeploymentStatus(output, readStatus, sleep = delay) {
  let status = readStatus();
  for (let attempt = 1; attempt < 6; attempt += 1) {
    if (hasAllTraffic(readWorker(output, status))) break;
    await sleep(POLL_MS);
    status = readStatus();
  }
  return status;
}

/** Whether a manifest response is this exact build's. */
function isBuild(status, body, manifest) {
  if (status !== 200) return false;
  try {
    return isDeepStrictEqual(JSON.parse(body), manifest);
  } catch {
    return false;
  }
}

/** Polls until the deployment keeps serving this exact build. */
async function waitForBuild({ url, manifest, fetchImpl, sleep, attempts }) {
  let seen;
  let settled = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(new URL(MANIFEST_FILE, url), {
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      });
      const body = await response.text();
      const current = isBuild(response.status, body, manifest);
      settled = current ? settled + 1 : 0;
      if (settled === SETTLED) return;
      if (!current) seen = `HTTP ${response.status} ${body.slice(0, 300)}`;
    } catch (error) {
      // A new workers.dev host takes a moment to resolve.
      settled = 0;
      seen = error instanceof Error ? error.message : String(error);
    }
    if (attempt < attempts) await sleep(POLL_MS);
  }
  throw new Error(`${url} does not serve build ${manifest.buildId}; last wrong answer: ${seen}`);
}

/** Whether a target is one workers.dev address and nothing else. */
export const isWorkersDev = (target) => /^https:\/\/[\w-]+\.[\w-]+\.workers\.dev$/.test(target);

/**
 * Verifies that an address keeps serving this exact build, hidden from search and without
 * production analytics, that it passes the production smoke check, and that the live site does not
 * serve the build until routed.
 *
 * @param {{
 *   routed?: boolean,
 *   url: string,
 *   build: BuildManifest,
 *   fetchImpl: FetchRequest,
 *   sleep: Sleep,
 *   attempts: number,
 *   logger: (line: string) => void,
 * }} options
 */
export async function verifyHosting({
  url,
  build,
  fetchImpl,
  sleep,
  attempts,
  logger,
  routed = false,
}) {
  const retryDelay = () => sleep(POLL_MS);
  const request = (path, origin) =>
    fetchWithRetry(
      fetchImpl,
      new URL(path, origin),
      { redirect: "manual" },
      REQUEST_ATTEMPTS,
      retryDelay
    );

  await waitForBuild({ url, manifest: build, fetchImpl, sleep, attempts });
  const checkHome = (origin, status, html) => {
    if (!build.refresh) return;
    const host = new URL(origin).origin;
    assert.equal(status, 200, `${host} refresh homepage returned HTTP ${status}`);
    assert(hasLiveData(html), `${host} did not report live GitHub data`);
  };
  if (routed) {
    await waitForBuild({ url: PRODUCTION_SITE_URL, manifest: build, fetchImpl, sleep, attempts });
    await runProductionSmoke({ fetchImpl, logger, maxAttempts: REQUEST_ATTEMPTS, retryDelay });
    const home = await request("/", PRODUCTION_SITE_URL);
    checkHome(PRODUCTION_SITE_URL, home.status, await home.text());
    assert(
      !/\bnoindex\b/i.test(home.headers.get("x-robots-tag") ?? ""),
      "The routed site must allow indexing"
    );
  }
  await runProductionSmoke({
    siteUrl: url,
    wwwUrl: null,
    fetchImpl,
    logger,
    maxAttempts: REQUEST_ATTEMPTS,
    retryDelay,
  });
  for (const path of ["/", MISSING_PAGE]) {
    const response = await request(path, url);
    // Cloudflare adds its own to a preview, beside the one from public/_headers.
    const robots = (response.headers.get("x-robots-tag") ?? "").split(",");
    assert(
      robots.some((value) => value.trim() === "noindex"),
      `${path} must answer noindex`
    );
    const html = await response.text();
    if (path === "/") checkHome(url, response.status, html);
    assert(!html.includes(ANALYTICS_SCRIPT_URL), `${path} must not load production analytics`);
  }
  if (routed) return;
  const live = await request(MANIFEST_FILE, PRODUCTION_SITE_URL);
  assert(
    !isBuild(live.status, await live.text(), build),
    `${new URL(PRODUCTION_SITE_URL).origin} must not serve this build`
  );
}

/** @param {Deployment} deployment */
export const isRouted = ({ worker }) => worker.targets.includes("holland.vip (custom domain)");

/**
 * Verifies that a finished deploy serves the build that was tested, hidden from search and without
 * production analytics, passes the production smoke check, and matches the configured targets.
 *
 * @param {{
 *   deployment: Deployment,
 *   workerUrl: string | undefined,
 *   fetchImpl?: FetchRequest,
 *   sleep?: Sleep,
 *   attempts?: number,
 *   logger?: (line: string) => void,
 * }} options
 * @returns {Promise<string>} the deployment's address
 */
export async function verifyWorker({
  deployment,
  workerUrl,
  fetchImpl = fetch,
  sleep = delay,
  attempts = 36,
  logger = console.log,
}) {
  const { build, worker } = deployment;
  const routed = isRouted(deployment);
  const { versionId, deploymentId, targets } = worker;
  // These are the targets wrangler.jsonc asked for. A domain attached in the dashboard is not among
  // them, which is why the live site is asked as well.
  assert(
    targets.length === (routed ? 2 : 1) && targets.some(isWorkersDev),
    `The Worker must be published only on workers.dev and optionally holland.vip. Received ${targets.join(", ") || "nothing"}`
  );
  assert(
    hasAllTraffic(worker),
    `Deployment ${deploymentId} does not send all traffic to version ${versionId}`
  );

  const url = targets.find(isWorkersDev);
  assert(
    worker.name === SITE && url === workerUrl,
    "The deployment must match the Holland.VIP Worker and WORKER_URL"
  );
  await verifyHosting({ routed, url, build, fetchImpl, sleep, attempts, logger });
  return url;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const [outputFile, statusFile, recordFile] = process.argv.slice(2);
    assert(recordFile, "Usage: verify-worker.mjs <wrangler output> <deployment status> <record>");
    const [output, status, manifest] = await Promise.all(
      [outputFile, statusFile, join("out", MANIFEST_FILE)].map((file) => readFile(file, "utf8"))
    );
    const deployment = readDeployment({ output, status, manifest: JSON.parse(manifest) });
    const record = async (verified) => {
      const text = JSON.stringify({ ...deployment, verified }, null, 2);
      await writeFile(recordFile, `${text}\n`);
      return text;
    };
    console.log(await record(false));
    const url = await verifyWorker({ deployment, workerUrl: process.env.WORKER_URL });
    const text = await record(true);
    console.log(`Verified ${url}`);
    await addSummary(`### Verified Worker deployment\n\n${url}\n\n\`\`\`json\n${text}\n\`\`\`\n`);
    await setOutputs({ url, routed: isRouted(deployment) });
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
