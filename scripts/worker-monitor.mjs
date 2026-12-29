import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { githubApi, readPages } from "./preview-apis.mjs";
import { addSummary, setOutputs } from "./step-output.mjs";
import { isRouted, verifyWorker } from "./verify-worker.mjs";

/**
 * What deploy-worker.yml keeps of a publication, also of one that failed verification. One whose
 * deployment could not even be read has none, so the monitor then fails against the one before.
 */
const RECORD = "worker-deployment-record";

/**
 * Finds the record of the last publication. Any run may name an artifact like it, so only main's
 * count: a fork may call its branch main too.
 * @param {import("./preview-apis.mjs").Api} github
 * @returns {Promise<{ artifactId: number, runId: number }>}
 */
export async function findRecord(github) {
  const artifacts = await readPages(
    async (paging) => (await github(`/actions/artifacts?name=${RECORD}&${paging}`)).artifacts
  );
  const records = artifacts
    .filter(
      ({ expired, workflow_run: run }) =>
        !expired && run.head_branch === "main" && run.head_repository_id === run.repository_id
    )
    .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));
  for (const record of records) {
    const runId = record.workflow_run.id;
    const run = await github(`/actions/runs/${runId}`);
    if (
      run.path === ".github/workflows/deploy-worker.yml" &&
      run.head_branch === "main" &&
      ["workflow_dispatch", "workflow_run"].includes(run.event)
    )
      return { artifactId: record.id, runId };
  }
  assert.fail("No record of a publication is left. Redeploy the Worker to make one");
}

/**
 * @param {string} text
 * @returns {import("./verify-worker.mjs").Deployment}
 */
export function readRecord(text) {
  const record = JSON.parse(text);
  assert(
    record.build?.site === "holland-vip" && /^[0-9a-f]{40}$/.test(record.build.commit),
    "The record does not name a build of this site"
  );
  return record;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { env } = process;
  try {
    const [command, file] = process.argv.slice(2);
    if (command === "find") {
      const github = githubApi({ repository: env.GITHUB_REPOSITORY, token: env.GH_TOKEN });
      const { artifactId, runId } = await findRecord(github);
      console.log(`The last publication is on record in run ${runId}`);
      await setOutputs({ "artifact-id": artifactId, "run-id": runId });
    } else {
      assert(command === "verify" && file, "Usage: worker-monitor.mjs find | verify <record>");
      const deployment = readRecord(await readFile(file, "utf8"));
      const { commit, buildId } = deployment.build;

      const url = await verifyWorker({ deployment, workerUrl: env.WORKER_URL, attempts: 6 });
      const result = `${url} still serves build ${buildId} of ${commit}, as published`;
      console.log(result);
      await addSummary(`### Holland.VIP Worker\n\n${result}.\n`);
      await setOutputs({ routed: isRouted(deployment) });
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
