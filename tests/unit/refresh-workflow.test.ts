// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const workflow = (name: string) =>
  readFileSync(`.github/workflows/${name}.yml`, "utf8").replaceAll("\r\n", "\n");

function job(source: string, name: string) {
  const body = source.split(`\n  ${name}:\n`)[1]?.split(/\n {2}\S/)[0];
  if (!body) throw new Error(`Missing job ${name}`);
  const condition = body.match(/^ {4}if: (.*(?:\n {6}.+)*)/m)?.[1];
  return { body, condition: condition?.replace(/^>-\n/, "").trim().replace(/\s+/g, " ") };
}

it("dispatches only this site's CI for Monday and manual Worker refreshes", () => {
  const refresh = workflow("refresh");
  expect(refresh).toMatch(/^ {2}schedule:\n(?: {4}#.*\n)* {4}- cron: "00 8 \* \* 1"$/m);
  expect(refresh).toContain("\n  workflow_dispatch:\n");
  const worker = job(refresh, "worker");
  expect(worker.condition).toBe("github.ref == 'refs/heads/main' && vars.REFRESH_HOST == 'worker'");
  expect(job(refresh, "refresh").condition).toBe(
    "github.ref == 'refs/heads/main' && (vars.REFRESH_HOST == '' || vars.REFRESH_HOST == 'pages')"
  );
  const script = worker.body.split("        run: |\n")[1];
  if (!script) throw new Error("Missing Worker dispatch step");

  // Omit credentials and clear PATH so gh resolves to the local stand-in.
  const bash =
    process.platform === "win32"
      ? resolve(
          execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(),
          "../../../bin/bash.exe"
        )
      : "bash";
  const dispatch = (event: string, requested: string) =>
    spawnSync(bash, ["--noprofile", "--norc", "-e"], {
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        SystemRoot: process.env.SystemRoot,
        GITHUB_REPOSITORY: "owner/holland-vip",
        GITHUB_RUN_ID: "123",
        GITHUB_EVENT_NAME: event,
        CREATED_AT: requested,
      },
      input: `PATH=
gh() {
  if [[ "$*" == "api repos/owner/holland-vip/actions/runs/123 --jq .created_at" ]]; then
    echo "$CREATED_AT"
  else
    printf '%s\\n' "$@"
  fi
}
${script}`,
    });
  for (const [event, requested] of [
    ["schedule", "2026-12-21T08:00:00Z"],
    ["workflow_dispatch", "2026-12-21T08:15:00Z"],
  ]) {
    const result = dispatch(event, requested);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/)).toEqual([
      "workflow",
      "run",
      "ci.yml",
      "--repo",
      "owner/holland-vip",
      "--ref",
      "main",
      "-f",
      `requested=${requested}`,
    ]);
  }
  // Losing the request time could let a queued refresh outlive a recovery pause.
  for (const missing of ["", "null"]) {
    const result = dispatch("schedule", missing);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
  }
});

it("requires successful refresh CI before Worker publication and leaves versioning on push", () => {
  const ci = job(workflow("ci"), "build").body;
  expect(ci).toContain("REFRESH_REQUESTED_AT: ${{ inputs.requested }}");
  expect(ci).toMatch(
    /run: node scripts\/build-manifest\.mjs .*'wrangler\.jsonc'.*\n\s*- name: .*\n\s*uses: actions\/upload-artifact@/
  );
  const publisher = job(workflow("deploy-worker"), "choose");
  expect(publisher.condition).toBe(
    "github.ref == 'refs/heads/main' && (github.event_name == 'workflow_dispatch' || " +
      "((github.event.workflow_run.event == 'push' || github.event.workflow_run.event == 'workflow_dispatch') && " +
      "github.event.workflow_run.head_repository.full_name == github.repository && " +
      "github.event.workflow_run.conclusion == 'success'))"
  );
  expect(publisher.body).toContain(
    "github.event.workflow_run.event == 'workflow_dispatch' && 'refresh'"
  );
  const triggers = workflow("version").split("\non:\n")[1]?.split(/\n\S/)[0];
  expect(triggers?.trim()).toBe("push:\n    branches: [main]");
});
