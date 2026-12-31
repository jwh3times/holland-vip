import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as rehearsal from "./rehearse-import.mjs";
import { fileURLToPath } from "node:url";

function fixture(t, broken = false) {
  const root = mkdtempSync(join(tmpdir(), "imp-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (repo, ...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Local",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "tag.gpgsign=false",
        ...args,
      ],
      { cwd: repo, encoding: "utf8", stdio: "pipe" }
    ).trim();
  const sources = ["holland-vip", "caitlyn-holland-vip"].map((site) => {
    const repo = join(root, site);
    git(root, "init", "-b", "main", repo);
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({ name: site, version: "1.0.0", scripts: { build: "node build.mjs" } })
    );
    writeFileSync(
      join(repo, "build.mjs"),
      broken
        ? "process.exit(0)"
        : 'import {mkdirSync,writeFileSync} from "node:fs"; mkdirSync("out"); writeFileSync("out/index.html",' +
            JSON.stringify(site) +
            ");"
    );
    writeFileSync(join(repo, "package-lock.json"), "{}");
    git(repo, "add", ".");
    git(repo, "commit", "-m", site);
    git(repo, "tag", "-a", "v1", "-m", site);
    git(repo, "branch", "next");
    git(repo, "update-ref", "refs/pull/3/head", "HEAD");
    const refs = Object.fromEntries(
      git(repo, "for-each-ref", "--format=%(refname) %(objectname)")
        .split("\n")
        .map((line) => line.split(" "))
    );
    return {
      repo,
      refs,
      head: "refs/heads/main",
      objects: git(repo, "rev-list", "--all", "--objects", "--no-object-names").split("\n"),
    };
  });
  const target = join(root, "combined.git");
  return { root, git, target, sources, prepare: () => rehearsal.prepare(sources, target) };
}

test("connects both graphs with Holland first and preserves raw tags and untouched trees", (t) => {
  const {
    git,
    target,
    sources: [h, c],
    prepare,
  } = fixture(t);
  const plan = prepare();
  const rev = (ref) => git(target, "rev-parse", ref);
  assert.equal(rev(plan.connected + "^1"), h.refs[h.head]);
  assert.equal(rev(plan.connected + "^2"), c.refs[c.head]);
  assert.equal(rev("refs/tags/v1"), h.refs["refs/tags/v1"]);
  assert.equal(rev("refs/tags/history/caitlyn-holland-vip/v1"), c.refs["refs/tags/v1"]);
  assert.equal(rev("refs/heads/history/holland-vip/next"), h.refs[h.head]);
  assert.equal(rev("HEAD:apps/caitlyn-holland-vip"), git(c.repo, "rev-parse", "HEAD^{tree}"));
  assert.equal(rev("HEAD:apps/holland-vip"), git(h.repo, "rev-parse", "HEAD^{tree}"));
  assert.equal(git(target, "remote"), "");
});

test("rejects source drift and reserved checkpoint or destination collisions before advancing main", (t) => {
  const { root, git, sources, prepare, target } = fixture(t);
  const h = sources[0];
  const tip = h.refs[h.head];
  for (const ref of [
    "refs/tags/migration/histories-connected",
    "refs/tags/Migration",
    "refs/tags/history/caitlyn-holland-vip/v1",
  ]) {
    h.refs[ref] = tip;
    assert.throws(prepare, /collision/);
    assert.ok(!existsSync(target));
    delete h.refs[ref];
  }
  git(h.repo, "branch", "late");
  assert.throws(prepare, /ref drift/);
  assert.ok(!existsSync(join(root, "combined.git", "refs", "heads", "main")));
  assert.equal(git(h.repo, "rev-parse", "HEAD"), tip);
});

test("installs one lockfile and builds both apps from a fresh clone, then reverses without rewriting", (t) => {
  const { root, git, target, sources, prepare } = fixture(t);
  const plan = prepare();
  const result = rehearsal.workspace(target, root, plan);
  const work = join(root, "verify");
  assert.equal(JSON.parse(readFileSync(join(work, "package.json"), "utf8")).private, true);
  assert.ok(existsSync(join(work, "package-lock.json")));
  for (const site of ["holland-vip", "caitlyn-holland-vip"]) {
    const app = join(work, "apps", site);
    assert.ok(!existsSync(join(app, "package-lock.json")));
    assert.equal(readFileSync(join(app, "out", "index.html"), "utf8"), site);
    assert.equal(
      JSON.parse(readFileSync(join(app, "package.json"), "utf8")).name,
      "@holland/" + site
    );
  }
  const fresh = join(root, "fresh.git");
  assert.equal(git(fresh, "rev-parse", "HEAD^"), result.workspace);
  assert.equal(git(fresh, "rev-parse", "HEAD^{tree}"), plan.trees[0]);
  assert.equal(
    git(fresh, "rev-parse", "refs/tags/migration/workspaces-established"),
    result.workspace
  );
  assert.equal(git(target, "rev-parse", "HEAD"), result.workspace);
  assert.equal(git(sources[0].repo, "rev-parse", "HEAD"), plan.tips[0]);
});

test("independent verification rejects lost objects, changed checkpoints and different moved trees", (t) => {
  const { root, git, target, sources, prepare } = fixture(t);
  const plan = prepare();
  const copy = join(root, "audit.git");
  git(root, "clone", "--mirror", "--no-local", target, copy);
  const verify = () => rehearsal.verify(copy, plan);
  verify();
  assert.throws(
    () => rehearsal.verify(copy, { ...plan, tips: [...plan.tips].reverse() }),
    /ancestry/
  );
  const missing = "a".repeat(40);
  assert.throws(() => rehearsal.verify(copy, { ...plan, objects: [missing] }), /missing object/);
  assert.throws(
    () => rehearsal.verify(copy, { ...plan, trees: [plan.trees[1], plan.trees[0]] }),
    /tree mismatch/
  );
  git(copy, "update-ref", "refs/tags/migration/histories-connected", plan.tips[1]);
  assert.throws(verify, /ref drift/);
  assert.equal(git(sources[1].repo, "rev-parse", "HEAD"), plan.tips[1]);
});

test("checkpoint drift prevents advancing the workspace branch and tag", (t) => {
  const { root, git, target, prepare } = fixture(t);
  const plan = prepare();
  git(target, "update-ref", "refs/tags/migration/histories-connected", plan.tips[1]);
  assert.throws(() => rehearsal.workspace(target, root, plan), /ref drift|update-ref/);
  assert.equal(git(target, "rev-parse", "HEAD"), plan.moved);
  assert.equal(git(target, "tag", "-l", "migration/workspaces-established"), "");
});

test("refuses a temporary directory inside a checkout before reading captures", () => {
  const here = process.cwd();
  const cli = fileURLToPath(new URL("./rehearse-import.mjs", import.meta.url));
  assert.throws(
    () =>
      execFileSync(process.execPath, [cli, "a", "b", "c", "d"], {
        stdio: "pipe",
        env: { ...process.env, PATH: "", TEMP: here, TMP: here, TMPDIR: here },
      }),
    /outside Git checkouts/
  );
});

test("aborts on missing exports without a corrective commit or a publication remote", (t) => {
  const { root, git, target, prepare } = fixture(t, true);
  const plan = prepare();
  assert.throws(
    () => rehearsal.workspace(target, root, plan),
    /holland-vip: Missing export[\s\S]*caitlyn-holland-vip: Missing export/
  );
  const fresh = join(root, "fresh.git");
  assert.equal(git(fresh, "remote"), "");
  assert.equal(git(fresh, "rev-parse", "HEAD"), git(target, "rev-parse", "HEAD"));
});
