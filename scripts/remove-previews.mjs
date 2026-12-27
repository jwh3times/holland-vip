import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  cloudflareApi,
  githubApi,
  PREVIEW_WORKER,
  previewName,
  readPages,
  workerPath,
} from "./preview-apis.mjs";
import { removedReport, writeComment } from "./preview-comment.mjs";

/** @typedef {import("./preview-apis.mjs").Api} Api */

const PREVIEWS = `${workerPath(PREVIEW_WORKER)}/previews`;

/** Deletes one preview, which may be gone already. */
const deletePreview = (cloudflare, name) =>
  cloudflare(`${PREVIEWS}/${encodeURIComponent(name)}`, { method: "DELETE", allow: [404] });

/** Takes a deleted preview's links out of its pull request's comment. */
async function clearComment(github, name) {
  const pr = Number(/^pr-([1-9]\d*)$/.exec(name)?.[1]);
  if (!pr) return;
  try {
    await writeComment({ github, pr, report: removedReport, create: false });
  } catch (error) {
    // No later run finds this preview, so its links stay until someone edits the comment.
    throw new Error(`its comment still links to the removed preview: ${error.message}`);
  }
}

/**
 * Removes the preview of a pull request that closed.
 * @param {{ cloudflare: Api, github: Api, pr: number }} options
 */
export async function removeClosedPreview({ cloudflare, github, pr }) {
  const { state } = await github(`/pulls/${pr}`);
  if (state !== "closed") return;
  await deletePreview(cloudflare, previewName(pr));
  await clearComment(github, previewName(pr));
}

/**
 * Removes every preview that belongs to no open pull request. The Worker holds nothing else, so a
 * preview under any other name is an orphan too.
 * @param {{ cloudflare: Api, github: Api }} options
 * @returns {Promise<{ removed: string[], failed: string[] }>}
 */
export async function removeOrphans({ cloudflare, github }) {
  // Previews first: a pull request opened and previewed after this is then not in the list.
  const previews = await readPages(async (paging) => {
    const { result } = await cloudflare(`${PREVIEWS}?order_by=name&order=asc&${paging}`);
    return result;
  });
  const open = await readPages((paging) => github(`/pulls?state=open&${paging}`));
  const wanted = new Set(open.map(({ number }) => previewName(number)));

  const removed = [];
  const failed = [];
  for (const { name } of previews) {
    if (wanted.has(name)) continue;
    try {
      await deletePreview(cloudflare, name);
      removed.push(name);
      await clearComment(github, name);
    } catch (error) {
      failed.push(`${name}: ${error.message}`);
    }
  }
  return { removed, failed };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { env } = process;
    const apis = {
      cloudflare: cloudflareApi({
        accountId: env.CLOUDFLARE_ACCOUNT_ID,
        token: env.CLOUDFLARE_API_TOKEN,
      }),
      github: githubApi({ repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN }),
    };
    if (env.PR) {
      assert(/^[1-9]\d*$/.test(env.PR), "PR must be a pull request's number");
      await removeClosedPreview({ ...apis, pr: Number(env.PR) });
      console.log(`Pull request #${env.PR} has no preview unless it is open again.`);
    } else {
      const { removed, failed } = await removeOrphans(apis);
      const summary = [
        `Orphaned previews removed: ${removed.join(", ") || "none"}.`,
        ...failed.map((failure) => `Failed: ${failure}`),
      ].join("\n\n");
      console.log(summary);
      if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
      assert(failed.length === 0, "The cleanup did not finish");
    }
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
