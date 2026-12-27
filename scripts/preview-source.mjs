import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { githubApi } from "./preview-apis.mjs";

const CI_WORKFLOW = "ci.yml";

/**
 * @typedef {object} PreviewSource
 * @property {number} pr
 * @property {string} headSha the pull request commit CI tested
 * @property {string} runId the CI run that built and tested the export
 * @property {number} runAttempt
 */

/** Why a pull request cannot be previewed now, if it cannot. */
function ineligible(pull, sha) {
  if (pull.state !== "open") return `#${pull.number} is not open`;
  if (pull.base.ref !== "main") return `#${pull.number} does not target main`;
  if (pull.head.sha !== sha) return `#${pull.number} has a newer commit than ${sha}`;
  return null;
}

const toSource = (pull, run) => ({
  pr: pull.number,
  headSha: run.head_sha,
  runId: String(run.id),
  runAttempt: run.run_attempt,
});

async function fromFinishedRun({ github, repository, runId }) {
  assert(/^\d+$/.test(runId), "The CI run must be given by its ID");
  const run = await github(`/actions/runs/${runId}`);
  assert(
    run.path === `.github/workflows/${CI_WORKFLOW}` &&
      run.event === "pull_request" &&
      run.conclusion === "success",
    `Run ${runId} is not a successful CI run of a pull request`
  );
  let reason = `No open pull request belongs to run ${runId}`;
  // GitHub names no pull request on a fork's run.
  for (const { number } of run.pull_requests) {
    const pull = await github(`/pulls/${number}`);
    const problem = ineligible(pull, run.head_sha);
    if (problem) reason = problem;
    else if (pull.head.repo?.full_name !== repository || pull.user.login === "dependabot[bot]")
      reason = `#${number} is from a fork or Dependabot: a maintainer publishes its preview by hand`;
    else return toSource(pull, run);
  }
  return { skip: reason };
}

async function fromRequest({ github, pr, sha }) {
  assert(
    /^[1-9]\d*$/.test(pr) && /^[0-9a-f]{40}$/.test(sha),
    "Give the pull request's number and the full commit SHA you reviewed"
  );
  const pull = await github(`/pulls/${pr}`);
  const problem = ineligible(pull, sha);
  assert(!problem, problem ?? "");
  const query = new URLSearchParams({
    head_sha: sha,
    event: "pull_request",
    status: "success",
    per_page: "100",
  });
  const { workflow_runs: runs } = await github(`/actions/workflows/${CI_WORKFLOW}/runs?${query}`);
  const [run] = runs
    .filter((candidate) => candidate.head_repository?.full_name === pull.head.repo?.full_name)
    .sort((left, right) => right.id - left.id);
  assert(run, `#${pr} has no successful CI run for ${sha}`);
  return toSource(pull, run);
}

/**
 * Picks the pull request commit to preview and the CI run whose export shows it.
 *
 * A finished CI run previews this repository's own pull requests. A fork's or Dependabot's waits
 * for a maintainer, who names the commit they reviewed: a push after the review is refused.
 *
 * @param {{ github: import("./preview-apis.mjs").Api, repository: string } &
 *   ({ runId: string } | { pr: string, sha: string })} options
 * @returns {Promise<PreviewSource | { skip: string }>}
 */
export const choosePreviewSource = async (options) =>
  "runId" in options ? fromFinishedRun(options) : fromRequest(options);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const { GITHUB_REPOSITORY: repository, GH_TOKEN: token, RUN_ID, PR, HEAD_SHA } = process.env;
    const source = await choosePreviewSource({
      github: githubApi({ repository, token }),
      repository,
      ...(RUN_ID ? { runId: RUN_ID } : { pr: PR ?? "", sha: HEAD_SHA ?? "" }),
    });
    console.log(source.skip ?? JSON.stringify(source, null, 2));
    if (source.skip) {
      if (process.env.GITHUB_STEP_SUMMARY)
        await appendFile(process.env.GITHUB_STEP_SUMMARY, `No preview: ${source.skip}.\n`);
    } else if (process.env.GITHUB_OUTPUT) {
      const outputs = `source=${JSON.stringify(source)}\npr=${source.pr}\nrun-id=${source.runId}\n`;
      await appendFile(process.env.GITHUB_OUTPUT, outputs);
    }
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
