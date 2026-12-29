import { fingerprintExport } from "./export-fingerprint.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Where a deployment publishes its manifest, and the file's name in the export. */
export const MANIFEST_FILE = "build.json";
/** The site a manifest from this repository names. */
export const SITE = "holland-vip";

/**
 * @typedef {object} BuildManifest
 * @property {string} site
 * @property {string} commit the commit that was checked out, whatever triggered the run
 * @property {string} buildId unique to this build, so two builds of one commit differ
 * @property {string} [fingerprint] meaningful output of a main build
 * @property {string} [digest] exact export and hosting settings, excluding this manifest
 * @property {string} builtAt
 * @property {{ id: string, attempt: number }} run the GitHub Actions run
 */

/**
 * Gives a finished export its public identity. The Worker version and deployment are not in it:
 * they exist only once the export is uploaded, so scripts/verify-worker.mjs records those, and
 * scripts/verify-preview.mjs a preview's.
 * @param {string} exportRoot
 * @param {Record<string, string | undefined>} env
 * @param {string} [configFile] hosting settings for a publishable build
 * @returns {Promise<BuildManifest>}
 */
export async function writeBuildManifest(exportRoot, env, configFile) {
  const { GITHUB_RUN_ID: id = "", GITHUB_RUN_ATTEMPT: attempt = "" } = env;
  assert(/^\d+$/.test(id), "GITHUB_RUN_ID must name the Actions run");
  assert(/^[1-9]\d*$/.test(attempt), "GITHUB_RUN_ATTEMPT must number the attempt");
  await access(join(exportRoot, "index.html"));
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: exportRoot, encoding: "utf8" });
  const manifest = {
    site: SITE,
    ...(configFile ? await fingerprintExport(exportRoot, configFile) : {}),
    commit: commit.trim(),
    buildId: randomUUID(),
    builtAt: new Date().toISOString(),
    run: { id, attempt: Number(attempt) },
  };
  // wx: an export keeps the identity it was first given.
  await writeFile(join(exportRoot, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, {
    flag: "wx",
  });
  return manifest;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    console.log(
      JSON.stringify(
        await writeBuildManifest(resolve("out"), process.env, process.argv[2]),
        null,
        2
      )
    );
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
