import assert from "node:assert/strict";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { MANIFEST_FILE } from "./build-manifest.mjs";
import {
  cloudflareApi,
  PreviewApiError,
  PREVIEW_WORKER,
  previewName,
  PRODUCTION_WORKERS,
  workerPath,
} from "./preview-apis.mjs";
import { plainRequest } from "./plain-request.mjs";
import { isWorkersDev, readWranglerOutput, verifyHosting } from "./verify-worker.mjs";

/**
 * @typedef {import("./preview-apis.mjs").Api} Api
 * @typedef {import("./verify-worker.mjs").FetchRequest} FetchRequest
 * @typedef {import("./verify-worker.mjs").Sleep} Sleep
 * @typedef {object} PublishedPreview
 * @property {import("./preview-source.mjs").PreviewSource} source
 * @property {import("./build-manifest.mjs").BuildManifest} build
 * @property {{
 *   worker: string,
 *   name: string,
 *   previewId: string,
 *   deploymentId: string,
 *   stableUrls: string[],
 *   fixedUrls: string[],
 * }} preview the stable address follows the pull request, the fixed one keeps this build
 */

/** The script Cloudflare reports for a deployment that has none of its own. */
const NO_SCRIPT = "no-op-worker.js";

/**
 * Proves that the credentials publishing previews cannot publish production: neither its Workers nor
 * Cloudflare Pages, which serves the live site until the cutover. Every Cloudflare role that may
 * deploy may also read, so a refused read is a refused deploy, and asking changes nothing.
 * @param {Api} cloudflare
 */
export async function checkAuthority(cloudflare) {
  // Credentials that reach nothing would be refused by production too.
  await cloudflare(workerPath(PREVIEW_WORKER));
  for (const worker of PRODUCTION_WORKERS) {
    const production = await cloudflare(workerPath(worker), { allow: [403, 404] });
    assert(production === null, `The preview credentials must not reach ${worker}`);
  }
  // The list, not one project: a renamed project would look like a refusal.
  const pages = await cloudflare("/pages/projects", { allow: [403] });
  assert(!pages?.result.length, "The preview credentials must not reach Cloudflare Pages");
}

/**
 * Ties the build and its pull request to the preview they became. It checks nothing about them, so
 * that a preview that fails verification is on record too.
 *
 * @param {{
 *   output: string,
 *   manifest: import("./build-manifest.mjs").BuildManifest,
 *   source: import("./preview-source.mjs").PreviewSource,
 * }} options `output` is the file Wrangler writes to WRANGLER_OUTPUT_FILE_PATH.
 * @returns {PublishedPreview}
 */
export function readPreview({ output, manifest, source }) {
  const published = readWranglerOutput(output, "preview");
  assert(published?.deployment_id, "Wrangler recorded no preview");
  return {
    source,
    build: manifest,
    preview: {
      worker: published.worker_name,
      name: published.preview_name,
      previewId: published.preview_id,
      deploymentId: published.deployment_id,
      stableUrls: published.preview_urls ?? [],
      fixedUrls: published.deployment_urls ?? [],
    },
  };
}

/**
 * Verifies that a published preview holds only static files, without bindings, and that both of its
 * addresses serve the tested build the way verifyHosting requires.
 *
 * It asks the way a browser opens a page. Cloudflare runs a placeholder script in every preview, and
 * gives any other request for a missing page to it, not to the site's 404 page.
 *
 * @param {{
 *   preview: PublishedPreview,
 *   cloudflare: Api,
 *   fetchImpl?: FetchRequest,
 *   sleep?: Sleep,
 *   attempts?: number,
 *   logger?: (line: string) => void,
 * }} options
 */
export async function verifyPreview({
  preview: { source, build, preview },
  cloudflare,
  fetchImpl = plainRequest,
  sleep = delay,
  attempts = 36,
  logger = console.log,
}) {
  const { worker, name, previewId, deploymentId, stableUrls, fixedUrls } = preview;
  assert(
    worker === PREVIEW_WORKER && name === previewName(source.pr),
    `The preview must be ${previewName(source.pr)} on ${PREVIEW_WORKER}, not ${name} on ${worker}`
  );
  const urls = [...stableUrls, ...fixedUrls];
  assert(
    stableUrls.length === 1 &&
      fixedUrls.length === 1 &&
      urls.every(isWorkersDev) &&
      urls[0] !== urls[1],
    `The preview must have one stable and one fixed workers.dev address, not: ${urls.join(", ")}`
  );

  // Wrangler can finish before the new record is visible. Only this exact GET may wait on 404.
  const path = `${workerPath(PREVIEW_WORKER)}/previews/${previewId}/deployments/${deploymentId}`;
  const waits = [1_000, 2_000, 4_000, 8_000];
  let deployment;
  for (;;) {
    try {
      deployment = await cloudflare(path);
      break;
    } catch (error) {
      const wait = waits.shift();
      if (!(error instanceof PreviewApiError) || error.status !== 404 || !wait) throw error;
      await sleep(wait);
    }
  }
  assert(deployment?.result, `GET ${path} returned missing deployment data`);
  const { result } = deployment;
  const bindings = [
    ...Object.keys(result.env ?? {}),
    ...(result.bindings ?? []).map((binding) => binding.name),
  ];
  assert(bindings.length === 0, `The preview must have no bindings: ${bindings.join(", ")}`);
  assert(
    result.main_module === NO_SCRIPT,
    `The preview must hold only static files, not run ${result.main_module}`
  );

  const navigate = (url, options) =>
    fetchImpl(url, {
      signal: AbortSignal.timeout(15_000),
      ...options,
      headers: { "Sec-Fetch-Mode": "navigate" },
    });
  for (const url of urls)
    await verifyHosting({ url, build, fetchImpl: navigate, sleep, attempts, logger });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const cloudflare = cloudflareApi({
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      token: process.env.CLOUDFLARE_API_TOKEN,
    });
    if (process.argv.includes("--check-authority")) {
      await checkAuthority(cloudflare);
      console.log(
        `These credentials reach ${PREVIEW_WORKER}, not ${PRODUCTION_WORKERS.join(", ")} or Pages.`
      );
    } else {
      const [outputFile, recordFile] = process.argv.slice(2);
      assert(recordFile, "Usage: verify-preview.mjs <wrangler output> <record>");
      const preview = readPreview({
        output: await readFile(outputFile, "utf8"),
        manifest: JSON.parse(await readFile(join("out", MANIFEST_FILE), "utf8")),
        source: JSON.parse(process.env.SOURCE ?? ""),
      });
      const record = async (verified) => {
        const text = JSON.stringify({ ...preview, verified }, null, 2);
        await writeFile(recordFile, `${text}\n`);
        return text;
      };
      console.log(await record(false));
      await verifyPreview({ preview, cloudflare });
      const text = await record(true);
      const [url] = preview.preview.stableUrls;
      console.log(`Verified ${url}`);
      if (process.env.GITHUB_STEP_SUMMARY) {
        await appendFile(
          process.env.GITHUB_STEP_SUMMARY,
          `### Verified preview of #${preview.source.pr}\n\n${url}\n\n\`\`\`json\n${text}\n\`\`\`\n`
        );
      }
    }
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
