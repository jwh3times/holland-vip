// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * Runs the shell script of sync-agents.yml's push step, as written in the workflow, against a
 * scratch repository with a local bare `origin`. An in-sync PR passes that job without reaching
 * the script's commit, so CI alone does not show when the script stops working (#406).
 */
const WORKFLOW = resolve(".github/workflows/sync-agents.yml");
const STEP = "Commit and push drift";
const BRANCH = "feat/drift";
const SKILL = ".claude/skills/demo/SKILL.md";
const AGENT = ".codex/agents/demo.toml";
const TIMEOUT = 30_000;

/** The `run: |` block of the named step, with its indentation removed. */
function stepScript(name: string): string {
  const lines = readFileSync(WORKFLOW, "utf8").split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  if (start === -1) throw new Error(`no step named "${name}" in ${WORKFLOW}`);
  const run = lines.findIndex((line, i) => i > start && line.trim() === "run: |");
  const next = lines.findIndex((line, i) => i > start && line.trim().startsWith("- name:"));
  if (run === -1 || (next !== -1 && next < run)) throw new Error(`step "${name}" has no run block`);

  const indent = lines[run].search(/\S/);
  const body: string[] = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() !== "" && line.search(/\S/) <= indent) break;
    body.push(line.slice(indent + 2));
  }
  return body.join("\n");
}

/** Git for Windows' own bash: a bare `bash` there can resolve to WSL, which cannot see the repo. */
function bashPath(): string {
  if (process.platform !== "win32") return "bash";
  const execPath = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout.trim();
  return resolve(execPath, "../../../bin/bash.exe");
}

let root: string;
let work: string;
let env: NodeJS.ProcessEnv;

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(file: string, text: string): void {
  mkdirSync(dirname(join(work, file)), { recursive: true });
  writeFileSync(join(work, file), text);
}

/** Commits `files` as the PR branch's state, on both the checkout and `origin`. */
function commitBranch(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) write(file, text);
  git(work, "add", ".");
  git(work, "-c", "user.name=dev", "-c", "user.email=dev@example.com", "commit", "-qm", "branch");
  git(work, "push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`);
}

function runStep() {
  const script = join(root, "step.sh");
  writeFileSync(script, stepScript(STEP));
  // GitHub runs a `run:` block as `bash -e {0}`.
  return spawnSync(bashPath(), ["-e", script], {
    cwd: work,
    env: { ...env, HEAD_REF: BRANCH, SYNC_PAT: "canary" },
    encoding: "utf8",
  });
}

/** `[author, subject, "<status>\t<file>", ...]` of the newest commit on origin's PR branch. */
function pushedCommit(): string[] {
  const format = ["show", "--no-renames", "--name-status", "--format=%an%n%s", BRANCH];
  return git(join(root, "origin.git"), ...format)
    .split("\n")
    .filter(Boolean);
}

const SYNC_COMMIT = ["github-actions[bot]", "chore: sync generated agent artifacts"];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sync-agents-"));
  work = join(root, "work");
  const config = join(root, "gitconfig");
  writeFileSync(config, "");
  // Neither the developer's git configuration nor an enclosing hook's GIT_DIR may reach the run.
  env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  env.GIT_CONFIG_GLOBAL = config;
  env.GIT_CONFIG_NOSYSTEM = "1";
  git(root, "init", "-q", "--bare", "origin.git");
  git(root, "init", "-q", "work");
  git(work, "remote", "add", "origin", join(root, "origin.git"));
}, TIMEOUT);

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("sync-agents.yml push step", { timeout: TIMEOUT }, () => {
  it("pushes skill drift when the repository has no .codex", () => {
    commitBranch({ [SKILL]: "old\n" });
    write(SKILL, "new\n");

    const run = runStep();

    expect(run.stderr).not.toContain("did not match any files");
    expect(run.status).toBe(0);
    expect(pushedCommit()).toEqual([...SYNC_COMMIT, `M\t${SKILL}`]);
  });

  it("pushes the first file generated under .codex", () => {
    commitBranch({ [SKILL]: "same\n" });
    write(AGENT, "new\n");

    expect(runStep().status).toBe(0);
    expect(pushedCommit()).toEqual([...SYNC_COMMIT, `A\t${AGENT}`]);
  });

  it("pushes the removal of the last file under .codex", () => {
    commitBranch({ [SKILL]: "old\n", [AGENT]: "old\n" });
    write(SKILL, "new\n");
    rmSync(join(work, ".codex"), { recursive: true });

    expect(runStep().status).toBe(0);
    expect(pushedCommit()).toEqual([...SYNC_COMMIT, `M\t${SKILL}`, `D\t${AGENT}`]);
  });

  it("commits only generated files", () => {
    const others = [".claude/settings.json", "package-lock.json"];
    commitBranch({ [SKILL]: "old\n", [others[0]]: "old\n", [others[1]]: "old\n" });
    write(SKILL, "new\n");
    for (const file of others) write(file, "new\n");

    expect(runStep().status).toBe(0);
    expect(pushedCommit()).toEqual([...SYNC_COMMIT, `M\t${SKILL}`]);
  });

  it("pushes nothing when the artifacts are in sync", () => {
    commitBranch({ [SKILL]: "same\n" });

    const run = runStep();

    expect(run.status).toBe(0);
    expect(run.stdout).toContain("already in sync");
    expect(pushedCommit().slice(0, 2)).toEqual(["dev", "branch"]);
  });
});
