import { pathToFileURL } from "node:url";
import { addSummary } from "./step-output.mjs";

/**
 * What each step does, in the order the steps run, by its ID in deploy-worker.yml or
 * worker-monitor.yml.
 */
const OPERATIONS = Object.entries({
  candidate: "choosing the build",
  download: "downloading the export",
  export: "checking the export",
  runtime: "testing the export in the Workers runtime",
  decision: "deciding whether to publish",
  deploy: "publishing",
  status: "reading the deployment",
  verify: "verifying the deployment",
  "hosted-tests": "the hosted browser tests",
  record: "finding the last published build",
  "domain-tests": "the production browser tests",
  monitor: "the daily identity and HTTP check",
  "monitor-tests": "the daily browser tests",
});

/** An open issue with this label holds every publication but a recovery until it is closed. */
export const PAUSE_LABEL = "publishing-paused";

const PAUSE = `open an issue labelled \`${PAUSE_LABEL}\`, so that no routine run undoes the next step`;
const KEEP_PAUSED = `Leave the \`${PAUSE_LABEL}\` issue open`;
const REDEPLOY =
  "start **Deploy Worker** on `main` with the purpose **redeploy**, which publishes main's newest passed build";
// Not the build that was replaced, which may have failed as well.
const RECOVER =
  "Start **Deploy Worker** on `main` with the purpose **recover** and the CI run of an earlier build that passed and was successfully published";
const RESUME = `Once a fixed build is on \`main\`, close the issue and ${REDEPLOY}. Closing it publishes nothing by itself`;

/** The row of an identity. An address could answer anything, so only what has its form is shown. */
function row(name, build) {
  const show = (value, form) => (form.test(value ?? "") ? value : "unknown");
  const cells = [
    show(build?.commit, /^[0-9a-f]{40}$/),
    show(build?.buildId, /^[0-9a-f-]{36}$/),
    show(build?.run?.id, /^\d+$/),
  ];
  return `| ${name} | ${cells.join(" | ")} |`;
}

/**
 * Says what was decided, with the identity of both builds.
 * @param {{
 *   decision: import("./publish-gate.mjs").Decision,
 *   candidate: import("./publish-gate.mjs").Candidate,
 *   build: import("./build-manifest.mjs").BuildManifest,
 *   live: import("./build-manifest.mjs").BuildManifest | null,
 * }} options
 */
export function decisionReport({ decision, candidate, build, live }) {
  const outcome =
    "reason" in decision
      ? `Skipped because ${decision.reason}.`
      : `Cleared to publish (${candidate.purpose}).`;
  return `### Holland.VIP Worker

${outcome}

| | Commit | Build | CI run |
| --- | --- | --- | --- |
${row("Candidate", build)}
${row("Live on the Worker", live)}
`;
}

/**
 * Says which operation of a job failed, what the Worker serves now, and what to do.
 * @param {{
 *   steps: Record<string, { outcome?: string }>,
 *   purpose?: string,
 * }} options the job's `steps` context, which has only the steps with an ID, and what
 *   deploy-worker.yml was started for. Only the monitor has a `record`.
 */
export function failureReport({ steps, purpose }) {
  const failed = OPERATIONS.find(([id]) => steps[id]?.outcome === "failure");
  const published = steps.deploy?.outcome;
  const operation =
    failed?.[1] ?? (published === "success" ? "keeping the record" : "preparing the job");
  const recovering = purpose === "recover";
  // The CI run it was given may be the wrong one, or have no export left.
  const build = ["candidate", "download"].includes(failed?.[0])
    ? "the ID of a CI run that passed on `main`"
    : "the same CI run";
  const again = recovering
    ? `start **Deploy Worker** on \`main\` with the purpose **recover** and ${build}`
    : REDEPLOY;

  let state;
  let actions;
  if (steps.record) {
    state = "The Worker is not what was last published and verified, or could not be checked.";
    actions = [
      "Run **Worker Monitor** again, in case the failure was a passing one",
      `If only a check is at fault, fix it on \`main\` and ${REDEPLOY}`,
      `If the site is at fault, ${PAUSE}`,
      RECOVER,
      RESUME,
    ];
  } else if (published === "success") {
    state = "The new build is live on the Worker, and has not passed every check.";
    actions = [
      `Read the failed step. If only a check is at fault, fix it on \`main\``,
      recovering ? KEEP_PAUSED : `If the build is at fault, ${PAUSE}`,
      RECOVER,
      RESUME,
    ];
  } else if (published === "failure") {
    state = "The Worker may or may not serve the new build.";
    actions = [
      "Run **Worker Monitor** to see whether the Worker still serves the build published before",
      ...(recovering ? [KEEP_PAUSED] : []),
      `Once the cause is fixed, ${again}`,
    ];
  } else {
    state = "Nothing was published. The Worker serves what it served before.";
    actions = [
      ...(failed?.[0] === "download"
        ? [
            recovering
              ? "If the export is no longer kept, choose another build in step 3"
              : "If the export is no longer kept, run **CI** on `main` to build one",
          ]
        : []),
      recovering
        ? `Read the failed step. ${KEEP_PAUSED}`
        : "Read the failed step and fix the cause on `main`, whose next passed build is published",
      `To try again, ${again}`,
    ];
  }
  const list = actions.map((action, index) => `${index + 1}. ${action}.`).join("\n");
  return {
    title: `Holland.VIP Worker — ${operation} failed`,
    text: `${state}\n\n${list}\n`,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { title, text } = failureReport({
    steps: JSON.parse(process.env.STEPS || "{}"),
    purpose: process.env.PURPOSE,
  });
  console.log(`::error title=${title}::${text.trim().replaceAll("\n", "%0A")}`);
  await addSummary(`### ${title}\n\n${text}`);
}
