import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { sites } from "./history-recovery.mjs";
import { prepare } from "./rehearse-import.mjs";
import { computeNextVersion } from "./next-version.mjs";
import { currentChangelog } from "./check-changelog.mjs";

const [holland, caitlyn] = sites;
const settings = "docs/agents/releases.md";
const versions = ["1.6.9", "2.3.4"];
const file = (site, name) => `apps/${site}/${name}`;
const fragment = (site, name) => file(site, `changelog.d/${name}.md`);

function write(repo, path, text) {
  const target = join(repo, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function run(cwd, command, ...args) {
  return execFileSync(command, args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}
const git = (cwd, ...args) => run(cwd, "git", ...args);
const head = (repo) => git(repo, "rev-parse", "HEAD");
const tags = (repo) => git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/tags");

function commit(repo, title, files) {
  for (const [path, body] of Object.entries(files)) write(repo, path, body);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", title);
  return head(repo);
}

function merge(repo, number, title, files) {
  const branch = `pr-${number}`;
  git(repo, "switch", "-qc", branch);
  commit(repo, title, files);
  git(repo, "switch", "-q", "main");
  git(
    repo,
    "merge",
    "--no-ff",
    branch,
    "-m",
    `Merge pull request #${number} from fixture/${branch}`,
    "-m",
    title
  );
  return head(repo);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // This test runs in its own Node process. Even the stamper's built-in fetch stays local.
  const previous = process.env;
  process.env = Object.fromEntries(
    Object.entries(previous).filter(([key]) => !key.startsWith("GIT_"))
  );
  t.after(() => {
    process.env = previous;
  });
  Object.assign(process.env, {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  });
  const sources = sites.map((site, i) => {
    const repo = join(root, site);
    git(root, "init", "-b", "main", repo);
    const version = versions[i];
    const tip = commit(repo, "Last standalone release", {
      [settings]: "## Scheme\n\nstamp-on-tag\n",
      "package.json": JSON.stringify({ name: site, version }),
      "CHANGELOG.md": `# Changelog\n\n## [Unreleased]\n\n## Before migration\n\n## [${version}] - 2026-01-01\n\n- Original.\n`,
      "changelog.d/history.md": "### Added\n\n- Never replay this import.\n",
    });
    git(repo, "tag", "-a", `v${version}`, "-m", site);
    return {
      repo,
      head: "refs/heads/main",
      refs: {
        "refs/heads/main": tip,
        [`refs/tags/v${version}`]: git(repo, "rev-parse", `v${version}`),
      },
      objects: [tip],
    };
  });
  const remote = join(root, "combined.git");
  const plan = prepare(sources, remote);
  function clone(name) {
    const repo = join(root, name);
    git(root, "clone", "--no-local", remote, repo);
    return repo;
  }
  const repo = clone("author");
  // --baseline bounds history. Until the first scoped tag, the declared patch is
  // the next release, so advance the floor from the last verified standalone tag.
  for (const [i, site] of sites.entries()) {
    const tag = (i === 0 ? "" : `history/${site}/`) + "v" + versions[i];
    assert.equal(git(repo, "rev-parse", tag + "^{}"), plan.tips[i]);
    const path = file(site, "package.json");
    const pkg = JSON.parse(readFileSync(join(repo, path), "utf8"));
    pkg.version = computeNextVersion(pkg.version, ["v" + versions[i]]);
    write(repo, path, JSON.stringify(pkg));
  }
  for (const name of ["check-changelog", "next-version", "stamp-changelog"]) {
    mkdirSync(join(repo, "scripts"), { recursive: true });
    copyFileSync(new URL(`./${name}.mjs`, import.meta.url), join(repo, "scripts", name + ".mjs"));
  }
  const base = commit(repo, "Establish application workspaces", {
    [settings]: `## Scheme\n\nstamp-on-tag products: ${sites.join(", ")}\n\n## Product directory\n\napps\n`,
    "CHANGELOG.md": "# Repository\n\n## 2026-02-01\n\n- Import the sites.\n",
  });
  git(repo, "push", "origin", "main");
  const stamp = (work, approved = {}) =>
    run(
      work,
      process.execPath,
      "scripts/stamp-changelog.mjs",
      "--notes-dir",
      work + "-notes",
      ...sites.flatMap((site) => [
        "--product",
        site,
        "--baseline",
        base,
        ...(approved[site] ?? []).flatMap((sha) => ["--dependency-merge", sha]),
      ])
    );
  return { repo, remote, clone, stamp, base, plan };
}

function pushBatch(repo, rows) {
  const refs = rows.split("\n").map((line) => "refs/tags/" + line.split(" ")[0]);
  git(repo, "push", "--atomic", "origin", "HEAD:main", ...refs);
}

// Rebuild the release requests from durable state, including on a runner with no notes files.
function reconcile(repo, releases, create) {
  const missing = [];
  for (const site of sites) {
    const path = file(site, "CHANGELOG.md");
    const sections = currentChangelog(readFileSync(join(repo, path), "utf8"), file(site, "")).split(
      /^## /m
    );
    for (const tag of git(repo, "tag", "--list", site + "/v*")
      .split("\n")
      .filter(Boolean)) {
      const version = tag.slice(site.length + 2);
      const matches = sections.filter((section) => section.startsWith(`[${version}] - `));
      assert.equal(matches.length, 1, tag);
      const notes = matches[0].slice(matches[0].indexOf("\n")).trim();
      const sha = git(repo, "rev-parse", tag + "^{}");
      const release = {
        title: tag,
        body: `${notes}\n\n[Source](https://github.com/jwh3times/holland-vip/commit/${sha})`,
      };
      if (releases.has(tag))
        assert.deepEqual(releases.get(tag), release, `Conflicting release ${tag}`);
      else missing.push([tag, release]);
    }
  }
  for (const [tag, release] of missing) create(tag, release);
}

function assertReleases(releases, expected) {
  assert.deepEqual(
    releases,
    new Map(
      expected.map(([tag, sha, notes]) => [
        tag,
        {
          title: tag,
          body: notes + "\n[Source](https://github.com/jwh3times/holland-vip/commit/" + sha + ")",
        },
      ])
    )
  );
}

async function rehearseDeployments(repo, expected, { portfolioMerge, galleryMerge, shared, prod }) {
  // The fixture exports just a page and the shared policy. The dependency update
  // is release-worthy even though it changes neither file.
  const build = (site, commit) => ({
    site,
    commit,
    id: commit,
    output: git(
      repo,
      "ls-tree",
      "-r",
      commit,
      "--",
      file(site, "app"),
      "packages/security-headers"
    ),
  });
  const live = new Map([
    [holland, build(holland, portfolioMerge)],
    [caitlyn, build(caitlyn, galleryMerge)],
  ]);
  async function deploy(candidate, unavailable = false) {
    const prior = live.get(candidate.site);
    if (candidate.output === prior.output) return { candidate, live: prior };
    if (unavailable) throw new Error(`${candidate.site} unavailable`);
    live.set(candidate.site, candidate);
    return { candidate, live: candidate };
  }
  const releases = new Map();
  const record = () =>
    reconcile(repo, releases, (tag, release) => {
      assert.ok(!releases.has(tag), `Duplicate ${tag}`);
      releases.set(tag, release);
      if (releases.size === 1) throw new Error("Lost response");
    });
  // Only merges schedule recording. A rejected job must not cancel its siblings.
  const dispatch = (event, jobs) => {
    if (event === "merge") jobs.push(Promise.resolve().then(record));
    return Promise.allSettled(jobs);
  };
  const [portfolio, gallery, recording] = await dispatch("merge", [
    deploy(build(holland, shared)),
    deploy(build(caitlyn, shared), true),
  ]);
  assert.equal(portfolio.status, "fulfilled");
  assert.equal(gallery.status, "rejected");
  assert.match(gallery.reason.message, /caitlyn-holland-vip unavailable/);
  assert.equal(recording.status, "rejected");
  assert.match(recording.reason.message, /Lost response/);
  assert.equal(live.get(caitlyn).id, galleryMerge);
  assert.equal(releases.size, 1);

  // A late conflict must stop the retry before any missing record is created.
  const conflict = "caitlyn-holland-vip/v2.3.6";
  releases.set(conflict, { title: "Unrelated release" });
  assert.throws(record, /Conflicting release/);
  assert.equal(releases.size, 2);
  releases.delete(conflict);

  assert.equal(releases.has("holland-vip/v1.6.12"), false);
  const [unchanged, repair] = await dispatch("merge", [deploy(build(holland, prod))]);
  assert.equal(unchanged.status, "fulfilled");
  assert.equal(unchanged.value.candidate.id, prod);
  assert.equal(unchanged.value.live.id, shared);
  assertReleases(releases, expected);
  assert.equal(repair.status, "fulfilled");
  record();

  const previous = live.get(holland);
  const refreshed = await dispatch("refresh", [
    deploy({
      ...previous,
      id: "scheduled-refresh",
      output: previous.output + "new contribution data",
    }),
  ]);
  assert.deepEqual(
    refreshed.map((job) => job.status),
    ["fulfilled"]
  );
  assert.equal(live.get(holland).id, "scheduled-refresh");
  const rolledBack = await dispatch("rollback", [deploy(previous)]);
  assert.deepEqual(
    rolledBack.map((job) => job.status),
    ["fulfilled"]
  );
  assert.equal(live.get(holland).id, shared);
  assert.equal(live.get(caitlyn).id, galleryMerge);
  assertReleases(releases, expected);
}

test("resumes both histories and publishes only eligible workspace merges", async (t) => {
  const { repo, remote, clone, stamp, base, plan } = fixture(t);
  const original = tags(remote);
  assert.equal(git(repo, "rev-parse", base + "^"), plan.moved);
  assert.throws(
    () =>
      run(
        repo,
        process.execPath,
        "scripts/stamp-changelog.mjs",
        "--product",
        caitlyn,
        "--baseline",
        plan.tips[1]
      ),
    /first-parent/
  );
  assert.equal(stamp(repo), "");
  const first = merge(repo, 1, "Portfolio", {
    [fragment(holland, "portfolio")]: "### Fixed\n\n- Portfolio links.\n",
    [file(holland, "app/page.tsx")]: "Portfolio",
  });
  git(repo, "push", "origin", "main");
  const stale = clone("stale");
  const pending = stamp(stale);
  assert.equal(pending, `holland-vip/v1.6.10 ${first}`);
  // A second merge reaches main between preparing the stamp and pushing its refs.
  const second = merge(repo, 2, "Caitlyn", {
    [fragment(caitlyn, "gallery")]: "### Added\n\n- Gallery.\n",
    [file(caitlyn, "app/page.tsx")]: "Gallery",
  });
  git(repo, "push", "origin", "main");
  assert.throws(() => pushBatch(stale, pending), /rejected|failed to push/);
  assert.equal(head(remote), second);
  assert.equal(tags(remote), original);

  const shared = merge(repo, 3, "Shared policy", {
    "packages/security-headers/policy.json": "{}",
    [fragment(holland, "headers")]: "### Changed\n\n- Portfolio policy.\n",
    [fragment(caitlyn, "headers")]: "### Changed\n\n- Gallery policy.\n",
  });
  const lock = (packages) => JSON.stringify({ lockfileVersion: 3, packages });
  const dev = { "node_modules/linter": { version: "1.0.0", dev: true } };
  const tools = merge(repo, 4, "Development dependencies", { "package-lock.json": lock(dev) });
  const prod = merge(repo, 5, "Production dependency", {
    "package-lock.json": lock({ ...dev, "node_modules/runtime": { version: "2.0.0" } }),
  });
  const notes =
    "# Repository\n\n## 2026-03-01\n\n- Maintain CI.\n\n## 2026-02-01\n\n- Import the sites.\n";
  const docs = merge(repo, 6, "Repository maintenance", {
    "CHANGELOG.md": notes,
    "docs/guide.md": "Guide",
    "AGENTS.md": "Instructions",
  });
  run(repo, process.execPath, "scripts/check-changelog.mjs", "--repository-notes");
  git(repo, "push", "origin", "main");
  // The trusted dependency classifier supplies the consumers of each root lockfile change.
  const approved = { [holland]: [tools, prod], [caitlyn]: [tools] };
  const expected = [
    ["holland-vip/v1.6.10", first, "### Fixed\n\n- Portfolio links.\n"],
    ["holland-vip/v1.6.11", shared, "### Changed\n\n- Portfolio policy.\n"],
    ["holland-vip/v1.6.12", prod, "### Changed\n\n- Production dependency (#5)\n"],
    ["caitlyn-holland-vip/v2.3.5", second, "### Added\n\n- Gallery.\n"],
    ["caitlyn-holland-vip/v2.3.6", shared, "### Changed\n\n- Gallery policy.\n"],
  ];
  const publisher = clone("publisher");
  const batch = stamp(publisher, approved);
  assert.equal(batch, expected.map(([tag, sha]) => `${tag} ${sha}`).join("\n"));
  assert.equal(git(publisher, "rev-parse", "HEAD^"), docs);
  assert.equal(readFileSync(join(publisher, "CHANGELOG.md"), "utf8"), notes);
  assert.deepEqual(
    git(publisher, "diff", "--diff-filter=D", "--name-only", docs, "HEAD").split("\n"),
    [
      fragment(caitlyn, "gallery"),
      fragment(caitlyn, "headers"),
      fragment(holland, "headers"),
      fragment(holland, "portfolio"),
    ]
  );
  pushBatch(publisher, batch);
  assert.equal(head(remote), head(publisher));
  for (const [tag, sha, body] of expected) {
    assert.equal(git(remote, "rev-parse", tag + "^{}"), sha);
    assert.equal(git(remote, "cat-file", "-t", tag), "tag");
    assert.equal(readFileSync(join(publisher + "-notes", tag + ".md"), "utf8"), body);
  }
  const published = tags(remote);
  const originals = original.split("\n");
  const rows = published.split("\n");
  assert.deepEqual(
    rows.filter((row) => originals.includes(row)),
    originals
  );
  const added = rows.filter((row) => !originals.includes(row));
  assert.deepEqual(
    added.map((row) => row.split(" ")[0]),
    expected.map(([tag]) => "refs/tags/" + tag).sort()
  );
  const retry = clone("retry");
  await rehearseDeployments(retry, expected, {
    portfolioMerge: first,
    galleryMerge: second,
    shared,
    prod,
  });
  assert.equal(stamp(retry, approved), "");
  assert.equal(tags(retry), published);
  assert.equal(head(retry), head(remote));
});
