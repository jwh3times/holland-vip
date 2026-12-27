import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { githubApi, readPages } from "./preview-apis.mjs";

/**
 * @typedef {import("./preview-apis.mjs").Api} Api
 * @typedef {import("./preview-source.mjs").PreviewSource} PreviewSource
 * @typedef {import("./verify-preview.mjs").PublishedPreview & { verified: boolean }} PreviewRecord
 */

/** Finds the comment again. Only the workflow's own account counts, since anyone can copy it. */
const MARKER = "<!-- worker-preview -->";
const AUTHOR = "github-actions[bot]";

const HEADING = "### Worker preview";
const TABLE_START = "| | |";

const table = (rows) =>
  [TABLE_START, "| --- | --- |", ...rows.map(([name, value]) => `| ${name} | ${value} |`)].join(
    "\n"
  );

/**
 * What the pull request says about its preview.
 * @param {{
 *   source: PreviewSource,
 *   record: PreviewRecord | null,
 *   runUrl: string,
 *   previous?: string,
 * }} options `record` is null when the run stopped before publishing anything. The report then keeps
 *   the table of `previous`, the comment it replaces, since that preview is still up.
 */
export function previewReport({ source, record, runUrl, previous = "" }) {
  const log = `[workflow run](${runUrl})`;
  if (!record) {
    const start = previous.indexOf(TABLE_START);
    return [
      MARKER,
      HEADING,
      `❌ Not published: ${source.headSha}, see the ${log}.`,
      ...(start < 0 ? [] : ["Last published preview:", previous.slice(start)]),
    ].join("\n\n");
  }
  const { build, preview, verified } = record;
  const commit =
    build.commit === source.headSha
      ? source.headSha
      : `${source.headSha}, merged into main as ${build.commit}`;
  return [
    MARKER,
    HEADING,
    table([
      ["Status", verified ? `✅ Verified (${log})` : `❌ Verification failed, see the ${log}`],
      ["Latest preview", preview.stableUrls.join(" ")],
      ["This build only", preview.fixedUrls.join(" ")],
      ["Tested commit", commit],
    ]),
  ].join("\n\n");
}

/** What replaces the report, and its dead links, once the preview is gone. */
export const removedReport = () => [MARKER, HEADING, "The preview was removed."].join("\n\n");

/**
 * Updates the pull request's one preview comment.
 * @param {{
 *   github: Api,
 *   pr: number,
 *   report: (previous: string) => string,
 *   create?: boolean,
 * }} options `report` is given the comment as it stands, or nothing. `create` writes the comment
 *   when there is none yet.
 * @returns {Promise<void>}
 */
export async function writeComment({ github, pr, report, create = true }) {
  const comments = await readPages((paging) => github(`/issues/${pr}/comments?${paging}`));
  const own = comments.find(
    (comment) => comment.user?.login === AUTHOR && comment.body?.startsWith(MARKER)
  );
  const body = report(own?.body ?? "");
  if (own) await github(`/issues/comments/${own.id}`, { method: "PATCH", body: { body } });
  else if (create) await github(`/issues/${pr}/comments`, { method: "POST", body: { body } });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { GITHUB_REPOSITORY: repository, GH_TOKEN: token, SOURCE = "", RUN_URL } = process.env;
    const [recordFile] = process.argv.slice(2);
    assert(recordFile && RUN_URL, "Usage: RUN_URL=<url> preview-comment.mjs <record>");
    const source = JSON.parse(SOURCE);
    const record = await readFile(recordFile, "utf8").then(JSON.parse, (error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    await writeComment({
      github: githubApi({ repository, token }),
      pr: source.pr,
      report: (previous) => previewReport({ source, record, runUrl: RUN_URL, previous }),
    });
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
