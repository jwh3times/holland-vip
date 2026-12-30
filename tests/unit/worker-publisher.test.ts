// @vitest-environment node
import { expect, it } from "vitest";

const run = {
  id: 41,
  run_number: 12,
  run_attempt: 2,
  created_at: "2026-12-25T00:00:00Z",
  head_sha: "a".repeat(40),
  head_branch: "main",
  head_repository: { id: 9 },
  repository: { id: 9 },
  event: "push",
  path: ".github/workflows/ci.yml",
  conclusion: "success",
};
const build = {
  site: "holland-vip",
  commit: run.head_sha,
  run: { id: "41", attempt: 1 },
  buildId: "4d74c2ab-9868-4a40-bc2a-4eb30eca88bc",
  builtAt: "2026-12-25T00:00:00Z",
  fingerprint: "c".repeat(64),
};
const candidate = {
  purpose: "routine" as const,
  runId: "41",
  runNumber: 12,
  commit: run.head_sha,
  attempt: 2,
};
const respond = (answer: (path: string) => unknown) => (path: string) =>
  Promise.resolve(answer(path));

function api({ selected = run, newest = run, paused = false, label = true, closed = "" } = {}) {
  return respond((path) => {
    if (path === "/actions/runs/41") return selected;
    if (path === "/labels/publishing-paused") return label ? {} : null;
    if (path.startsWith("/issues?labels=publishing-paused&state=closed"))
      return closed ? [{ number: 4, closed_at: closed }] : [];
    if (path.startsWith("/issues?labels=publishing-paused&state=open"))
      return paused ? [{ number: 4 }] : [];
    if (path.startsWith("/actions/workflows/ci.yml/runs?branch=main&event="))
      return {
        workflow_runs: path.includes("event=" + newest.event + "&status=success") ? [newest] : [],
      };
    throw Error(path);
  });
}

it("selects only successful same-repository CI builds of main", async () => {
  const { chooseCandidate } = await import("@/scripts/publish-gate.mjs");
  const choose = (changes: Partial<typeof run>) =>
    chooseCandidate({
      github: api({ selected: { ...run, ...changes } }),
      purpose: "routine",
      runId: "41",
    });
  expect(await choose({})).toEqual(candidate);
  for (const changes of [
    { event: "pull_request" },
    { head_repository: { id: 10 } },
    { path: ".github/workflows/other.yml" },
    { head_branch: "topic" },
    { conclusion: "failure" },
  ]) {
    await expect(choose(changes)).rejects.toThrow("passed CI");
  }
  expect(await chooseCandidate({ github: api(), purpose: "redeploy", runId: "" })).toEqual({
    ...candidate,
    purpose: "redeploy",
  });
});

it("rechecks eligibility and pause even for an already selected build", async () => {
  const { decidePublication } = await import("@/scripts/publish-gate.mjs");
  const decide = (
    github: ReturnType<typeof api>,
    purpose: "routine" | "redeploy" | "recover" | "refresh" = "routine",
    live: typeof build | null = null
  ) => decidePublication({ github, candidate: { ...candidate, purpose }, build, live });
  await expect(decide(api({ label: false }))).rejects.toThrow("label is missing");
  expect(await decide(api({ paused: true }))).toMatchObject({
    publish: false,
    reason: "publishing is paused by #4",
  });
  await expect(decide(api({ paused: true }), "redeploy")).rejects.toThrow("paused");
  await expect(decide(api(), "recover")).rejects.toThrow("publishing-paused");
  expect((await decide(api({ paused: true }), "recover", build)).publish).toBe(true);
  const newest = { ...run, id: 42, run_number: 13, event: "workflow_dispatch" };
  expect((await decide(api({ newest }))).publish).toBe(false);
  await expect(decide(api({ selected: { ...run, conclusion: "cancelled" } }))).rejects.toThrow(
    "passed CI"
  );
  await expect(decide(api({ selected: { ...run, run_attempt: 3 } }))).rejects.toThrow("changed");
  expect((await decide(api(), "routine", build)).publish).toBe(false);
  expect((await decide(api(), "routine", { ...build, fingerprint: "d".repeat(64) })).publish).toBe(
    true
  );
  expect((await decide(api(), "redeploy", build)).publish).toBe(true);
  expect(
    (await decide(api({ selected: { ...run, event: "workflow_dispatch" } }), "refresh", build))
      .publish
  ).toBe(true);
});

it("holds queued refreshes through recovery until a new build starts", async () => {
  const { decidePublication } = await import("@/scripts/publish-gate.mjs");
  const selected = { ...run, event: "workflow_dispatch" };
  const decide = (closed: string, paused = false) =>
    decidePublication({
      github: api({ selected, closed, paused }),
      candidate: { ...candidate, purpose: "refresh" },
      build,
      live: build,
    });
  await expect(decide("", true)).rejects.toThrow("paused");
  await expect(decide("2026-12-25T00:01:00Z")).rejects.toThrow("pause");
  await expect(decide(run.created_at)).rejects.toThrow("pause");
  await expect(decide("2026-12-24T23:59:59Z")).resolves.toEqual({ publish: true });
});

it("holds a refresh requested before recovery even if CI started after it", async () => {
  const { decidePublication } = await import("@/scripts/publish-gate.mjs");
  const selected = { ...run, event: "workflow_dispatch" };
  const decide = (refreshRequestedAt: string, closed = "2026-12-24T23:59:58Z") =>
    decidePublication({
      github: api({ selected, closed }),
      candidate: { ...candidate, purpose: "refresh" },
      build: { ...build, refresh: true, refreshRequestedAt },
      live: build,
    });
  await expect(decide("2026-12-24T23:59:57Z")).rejects.toThrow("pause");
  await expect(decide("2026-12-24T23:59:58Z")).rejects.toThrow("pause");
  await expect(decide("2026-12-25T00:00:01Z", run.created_at)).rejects.toThrow("pause");
  await expect(decide("2026-12-24T23:59:59Z")).resolves.toEqual({ publish: true });
});

it("rejects byte drift even when the meaningful output is unchanged", async () => {
  const { checkBuild } = await import("@/scripts/publish-gate.mjs");
  const { fingerprintExport } = await import("@/scripts/export-fingerprint.mjs");
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const exportRoot = await mkdtemp(join(tmpdir(), "publish-"));
  const configFile = "wrangler.jsonc";
  try {
    const dir = join(exportRoot, "_next/static/buildA");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "_buildManifest.js"), "buildA");
    const sitemap = join(exportRoot, "sitemap.xml");
    await writeFile(sitemap, "<lastmod>today</lastmod>");
    const manifest = { ...build, ...(await fingerprintExport(exportRoot, configFile)) };
    await writeFile(join(exportRoot, "build.json"), JSON.stringify(manifest));
    const check = () => checkBuild({ exportRoot, configFile, candidate });
    expect(await check()).toEqual(manifest);
    await expect(
      checkBuild({ exportRoot, configFile, candidate, expectedManifest: "0".repeat(64) })
    ).rejects.toThrow("manifest changed");
    await expect(
      checkBuild({ exportRoot, configFile, candidate: { ...candidate, runId: "78" } })
    ).rejects.toThrow("CI run");
    await writeFile(sitemap, "<lastmod>yesterday</lastmod>");
    await expect(check()).rejects.toThrow("changed");
  } finally {
    await rm(exportRoot, { recursive: true, force: true });
  }
});

it("reports candidate and live identities and separates preflight, timeout and monitor failures", async () => {
  const { decisionReport, failureReport } = await import("@/scripts/publish-report.mjs");
  const live = { ...build, commit: "d".repeat(40), run: { id: "52", attempt: 1 } };
  const result = decisionReport({
    decision: { publish: false, reason: "unchanged" },
    candidate,
    build,
    live,
  });
  expect(result).toContain(build.commit);
  expect(result).toContain(live.commit);
  expect(result).toContain("unchanged");
  const failed = { outcome: "failure" };
  expect(failureReport({ steps: { runtime: failed } }).text).toContain("Nothing was published");
  expect(failureReport({ steps: { deploy: failed } }).text).toContain("Worker Monitor");
  const mismatch = failureReport({ steps: { deploy: { outcome: "success" }, verify: failed } });
  expect(mismatch.title).toContain("verifying");
  expect(mismatch.text).toContain("publishing-paused");
  expect(
    failureReport({ steps: { record: { outcome: "success" }, monitor: failed } }).text
  ).toContain("Worker Monitor");
});

it("monitors only retained records from the main publisher including failed verification", async () => {
  const { findRecord, readRecord } = await import("@/scripts/worker-monitor.mjs");
  const artifact = (id: number) => ({
    id,
    created_at: `2026-12-2${id}T00:00:00Z`,
    expired: false,
    workflow_run: { id, head_branch: "main", head_repository_id: 9, repository_id: 9 },
  });
  const github = respond((path) => {
    if (path.includes("/actions/artifacts?name=worker-deployment-record"))
      return {
        artifacts: [
          artifact(1),
          artifact(2),
          artifact(3),
          { ...artifact(4), expired: true },
          { ...artifact(5), workflow_run: { ...artifact(5).workflow_run, head_repository_id: 8 } },
        ],
      };
    if (path === "/actions/runs/3") return run;
    if (path === "/actions/runs/2")
      return {
        ...run,
        path: ".github/workflows/deploy-worker.yml",
        event: "workflow_run",
        conclusion: "failure",
      };
    throw Error(path);
  });
  expect(await findRecord(github)).toEqual({ artifactId: 2, runId: 2 });
  expect(readRecord(JSON.stringify({ build, verified: false })).build).toEqual(build);
  expect(() => readRecord(JSON.stringify({ build: { ...build, site: "other" } }))).toThrow(
    "this site"
  );
  await expect(findRecord(() => Promise.resolve({ artifacts: [] }))).rejects.toThrow("Redeploy");
});
