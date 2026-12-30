import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import * as recovery from "./history-recovery.mjs";

const bytes = Buffer.from([0, 255, 1]);
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "history-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "source");
  const backup = join(root, "backup");
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.org",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "tag.gpgsign=false",
        ...args,
      ],
      { cwd: root, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }
    ).trim();
  git("init", "-q", "-b", "main", "source");
  const run = (...args) => git("-C", source, ...args);
  writeFileSync(join(source, "file"), "base\n");
  run("add", "file");
  run("commit", "-qm", "base");
  run("tag", "-a", "v1", "-m", "annotation");
  const tip = run("rev-parse", "HEAD");
  run("update-ref", "refs/notes/test", tip);
  run("update-ref", "refs/archive/test", tip);
  run("update-index", "--add", "--cacheinfo", "160000", tip, "module");
  writeFileSync(
    join(source, "file"),
    "version https://git-lfs.github.com/spec/v1\noid sha256:" + "a".repeat(64) + "\nsize 4\n"
  );
  run("add", "file");
  run("commit", "-qm", "pull only");
  const pull = run("rev-parse", "HEAD");
  run("update-ref", "refs/pull/2/head", pull);
  run("update-ref", "refs/heads/main", tip);
  const records = {
    issues: [{ number: 1 }],
    pulls: [{ number: 2, head: { sha: pull } }],
    releases: [{ id: 3, assets: [{ id: 42, name: "../unsafe", size: 3 }] }],
  };
  const save = () => recovery.capture(source, backup, records, () => bytes);
  return { root, source, backup, git, run, save, tip, pull, records };
}

test("capture inventories raw annotated tags, PR-only commits, special refs, LFS, gitlinks and assets", (t) => {
  const { save, backup, run, pull, tip } = fixture(t);
  const digest = save();
  assert.match(digest, /^[0-9a-f]{64}$/);
  const info = JSON.parse(readFileSync(join(backup, "inventory.json"), "utf8"));
  assert.equal(info.refs["refs/tags/v1"], run("rev-parse", "v1"));
  assert.equal(info.refs["refs/heads/main"], tip);
  assert.deepEqual(info.pullOnly, [pull]);
  assert.deepEqual(info.notes, ["refs/notes/test"]);
  assert.deepEqual(info.unusual, ["refs/archive/test"]);
  assert.equal(info.lfs.length, 1);
  assert.deepEqual(info.gitlinks, [tip]);
  assert.ok(info.objects.includes(run("rev-parse", "v1")));
  assert.deepEqual(readFileSync(join(backup, "asset-42")), bytes);
  assert.throws(save, /EEXIST/);
});

test("restore uses either backup offline and rejects missing objects, altered exports and wrong receipts", (t) => {
  const { save, root, backup, source, git, tip } = fixture(t);
  const receipt = save();
  renameSync(source, join(root, "offline"));
  const restore = (kind, name) => recovery.restore(backup, receipt, kind, join(root, name));
  const bundle = join(backup, "history.bundle");
  const mirror = join(backup, "mirror.git");
  renameSync(bundle, join(root, "absent"));
  restore("mirror", "one");
  renameSync(join(root, "absent"), bundle);
  renameSync(mirror, join(root, "missing"));
  restore("bundle", "two");
  for (const name of ["one", "two"]) {
    assert.equal(git("-C", name + "/history.git", "rev-parse", "HEAD"), tip);
    assert.deepEqual(readFileSync(join(root, name, "asset-42")), bytes);
    assert.equal(
      JSON.parse(readFileSync(join(root, name, "records.json"), "utf8")).issues[0].number,
      1
    );
  }
  renameSync(join(root, "missing"), mirror);
  git("-C", mirror, "update-ref", "-d", "refs/tags/v1");
  assert.throws(() => restore("mirror", "lost-tag"), /differs/);
  const pack = join(mirror, "objects", "pack");
  renameSync(pack, join(root, "lost"));
  assert.throws(() => restore("mirror", "bad"), /git/i);
  assert.throws(
    () => recovery.restore(backup, "0".repeat(64), "bundle", join(root, "invalid")),
    /receipt/
  );
  for (const file of ["records.json", "asset-42", "history.bundle"]) {
    const path = join(backup, file);
    const original = readFileSync(path);
    writeFileSync(path, "corrupt");
    assert.throws(() => restore("bundle", "broken-" + file), /checksum/);
    writeFileSync(path, original);
  }
});

test("compare separates source tags, blocks destination collisions and detects changed live tips", (t) => {
  const { save, backup, run, pull, root, source, records } = fixture(t);
  const receipt = save();
  const live = { records, download: () => bytes };
  const check = () => recovery.compare(backup, receipt, source, live);
  const info = check();
  assert.equal(
    recovery.destinations(info.refs, info.refs).planned["refs/heads/history/holland-vip/main"],
    info.refs["refs/heads/main"]
  );
  assert.throws(
    () =>
      recovery.compare(backup, receipt, source, { ...live, records: { ...records, issues: [] } }),
    /record drift/
  );
  assert.throws(
    () => recovery.compare(backup, receipt, source, { records, download: () => Buffer.alloc(3) }),
    /asset drift/
  );
  assert.equal(
    recovery.destinations(info.refs, info.refs).planned["refs/tags/history/caitlyn-holland-vip/v1"],
    info.refs["refs/tags/v1"]
  );
  assert.throws(
    () => recovery.destinations({ ...info.refs, "refs/heads/history": pull }, info.refs),
    /collision/
  );
  assert.deepEqual(recovery.destinations(info.refs, info.refs).overlaps, ["refs/tags/v1"]);
  assert.throws(
    () =>
      recovery.destinations(
        { ...info.refs, "refs/tags/history/caitlyn-holland-vip/v1": pull },
        info.refs
      ),
    /collision/
  );
  assert.throws(
    () => recovery.destinations({ ...info.refs, "refs/tags/History": pull }, info.refs),
    /collision/
  );
  assert.throws(() => recovery.compare(backup, receipt, root), /source/);
  run("update-ref", "refs/heads/main", pull);
  assert.throws(check, /drift/);
  assert.throws(
    () => recovery.capture(source, join(root, "stale"), records, live.download, info),
    /Capture ref drift/
  );
  assert.throws(
    () =>
      recovery.capture(source, join(root, "moving"), records, () => {
        run("update-ref", "refs/heads/main", info.refs["refs/heads/main"]);
        return bytes;
      }),
    /drift/
  );
});

test("capture rejects missing pull history and bad asset checksums before issuing a receipt", (t) => {
  const { root, source } = fixture(t);
  const records = { pulls: [{ head: { sha: "0".repeat(40) } }], releases: [] };
  assert.throws(() => recovery.capture(source, join(root, "missing"), records), /pull history/);
  assert.throws(
    () =>
      recovery.capture(
        source,
        join(root, "bad"),
        { pulls: [], releases: [{ assets: [{ id: 42, size: 3, digest: "sha256:bad" }] }] },
        () => bytes
      ),
    /Asset integrity/
  );
});
