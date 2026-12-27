import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MANIFEST_FILE } from "./build-manifest.mjs";
import { githubApi } from "./preview-apis.mjs";

/**
 * @typedef {import("./build-manifest.mjs").BuildManifest} BuildManifest
 * @typedef {import("./preview-source.mjs").PreviewSource} PreviewSource
 */

const REQUIRED = ["index.html", "404.html", "_headers", "_redirects", MANIFEST_FILE];
/** What a static export is made of. A new type is added here before a page may use it. */
const ASSET_TYPES = new Set(
  ".avif .css .html .ico .jpeg .jpg .js .json .png .svg .txt .webp .woff2 .xml".split(" ")
);

/** The one hidden file: RFC 9116 fixes its address. */
const SECURITY_CONTACT = ".well-known/security.txt";

/** Whether Workers Static Assets serves the file as it is, or reads it as hosting rules. */
function isInert(path) {
  if (["_headers", "_redirects", SECURITY_CONTACT].includes(path)) return true;
  if (path === "_worker.js" || path.split("/").some((part) => part.startsWith("."))) return false;
  return ASSET_TYPES.has(extname(path));
}

/** Lists the files, refusing anything that is not a plain asset. */
async function listAssets(root) {
  const files = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = relative(root, join(entry.parentPath, entry.name)).replaceAll("\\", "/");
    assert(entry.isFile() && isInert(path), `The export must not hold ${path}`);
    files.push(path);
  }
  return files;
}

/** Checks each field's form as well as its value: they end up in a pull request comment. */
function checkIdentity(manifest, source) {
  const { site, commit, buildId, builtAt, run, ...rest } = manifest;
  const valid =
    site === "holland-vip" &&
    /^[0-9a-f]{40}$/.test(commit) &&
    /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(buildId) &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(builtAt) &&
    run?.id === source.runId &&
    Number.isInteger(run.attempt) &&
    run.attempt >= 1 &&
    // Running only the failed jobs again keeps the export of the attempt that built it.
    run.attempt <= source.runAttempt &&
    Object.keys(rest).length === 0;
  assert(valid, `${MANIFEST_FILE} does not identify a build of CI run ${source.runId}`);
}

/**
 * Checks that an export built by untrusted code is nothing but static files, and that it says it
 * was built from the commit under review. A fork controls its own CI run, so this proves the
 * export safe to host, not that the fork's checks were honest: that is for the maintainer's review.
 *
 * It does not look for confidential data, because CI has none to put there: it builds without
 * secrets, from a commit that is already public.
 *
 * @param {{ root: string, source: PreviewSource, github: import("./preview-apis.mjs").Api }} options
 * @returns {Promise<BuildManifest>}
 */
export async function validatePreviewExport({ root, source, github }) {
  const files = await listAssets(root);
  for (const path of REQUIRED) assert(files.includes(path), `The export has no ${path}`);
  const manifest = JSON.parse(await readFile(join(root, MANIFEST_FILE), "utf8"));
  checkIdentity(manifest, source);
  if (manifest.commit !== source.headSha) {
    // CI checks out the pull request merged into main, not its head.
    const { parents } = await github(`/commits/${manifest.commit}`);
    assert(
      parents.length === 2 && parents[1].sha === source.headSha,
      `${manifest.commit} is not ${source.headSha} merged into main`
    );
  }
  return manifest;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { GITHUB_REPOSITORY: repository, GH_TOKEN: token, SOURCE = "" } = process.env;
    const root = process.argv[2];
    assert(root, "Usage: validate-preview-export.mjs <directory>");
    const manifest = await validatePreviewExport({
      root: resolve(root),
      source: JSON.parse(SOURCE),
      github: githubApi({ repository, token }),
    });
    console.log(`The export is static. ${JSON.stringify(manifest, null, 2)}`);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
