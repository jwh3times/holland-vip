import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { destinations, restore, comparePublic, sites, outgoing } from "./history-recovery.mjs";

const main = "refs/heads/main";
const checkpoint = (name) => "refs/tags/migration/" + name;

function git(cwd, args, input) {
  return execFileSync(
    "git",
    [
      "--no-replace-objects",
      "-c",
      "user.name=Import rehearsal",
      "-c",
      "user.email=rehearsal@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, input, encoding: "utf8", stdio: "pipe", maxBuffer: 64 * 1024 * 1024 }
  ).trim();
}

function refs(repo, prefix = "refs/") {
  const rows = git(repo, ["for-each-ref", "--format=%(refname) %(objectname)", prefix]);
  return Object.fromEntries(
    rows
      .split("\n")
      .filter(Boolean)
      .map((row) => row.replace(prefix, "refs/").split(" "))
  );
}

function commit(repo, tree, parents, message) {
  return git(repo, [
    "commit-tree",
    tree,
    ...parents.flatMap((parent) => ["-p", parent]),
    "-m",
    message,
  ]);
}

function create(repo, entries) {
  git(
    repo,
    ["update-ref", "--stdin"],
    Object.entries(entries)
      .map(([ref, id]) => "create " + ref + " " + id + "\n")
      .join("")
  );
}

function tree(repo, entries) {
  return git(
    repo,
    ["mktree"],
    entries.map(([name, id]) => "040000 tree " + id + "\t" + name + "\n").join("")
  );
}

export function prepare(sources, target) {
  const tips = sources.map((s) => s.refs[main]);
  const reserved = [
    ...sites.map((site) => site + "/pre-import"),
    "histories-connected",
    "workspaces-established",
    "automation-consolidated",
  ].map(checkpoint);
  const holland = { ...sources[0].refs };
  for (const name of reserved) {
    if (Object.hasOwn(holland, name)) throw Error("Checkpoint collision");
    holland[name] = null;
  }
  const { planned, overlaps } = destinations(holland, sources[1].refs);
  for (const name of reserved) delete planned[name];
  mkdirSync(target, { mode: 0o700 });
  git(target, ["init", "--bare", "-b", "main"]);
  for (const [i, source] of sources.entries()) {
    if (source.head !== main || !tips[i] || git(source.repo, ["symbolic-ref", "HEAD"]) !== main)
      throw Error("Default branch drift");
    const prefix = "refs/archive/" + sites[i] + "/";
    git(target, ["fetch", "--no-tags", source.repo, "refs/*:" + prefix + "*"]);
    if (!isDeepStrictEqual(refs(target, prefix), source.refs)) throw Error("Source ref drift");
    planned[checkpoint(sites[i] + "/pre-import")] = tips[i];
  }
  const trees = tips.map((tip) => git(target, ["rev-parse", tip + "^{tree}"]));
  const connected = commit(target, trees[0], tips, "Connect source histories");
  const apps = tree(
    target,
    sites.map((site, i) => [site, trees[i]])
  );
  const moved = commit(
    target,
    tree(target, [["apps", apps]]),
    [connected],
    "Move unchanged application trees"
  );
  planned[checkpoint("histories-connected")] = connected;
  create(target, { ...planned, [main]: moved });
  const objects = sources.flatMap((source) => source.objects);
  const expected = { ...planned, [main]: moved };
  for (const [i, source] of sources.entries()) {
    for (const [ref, oid] of Object.entries(source.refs)) {
      expected["refs/archive/" + sites[i] + "/" + ref.slice(5)] = oid;
    }
  }
  const plan = { tips, connected, moved, trees, expected, objects, overlaps };
  verify(target, plan);
  return plan;
}

export function verify(repo, plan) {
  git(repo, ["fsck", "--full", "--strict", "--no-dangling"]);
  if (!isDeepStrictEqual(refs(repo), plan.expected)) throw Error("Checkpoint ref drift");
  const found = new Set(
    git(repo, ["rev-list", "--objects", "--all", "--no-object-names"]).split("\n")
  );
  if (plan.objects.some((oid) => !found.has(oid))) throw Error("Inventory missing object");
  const rev = (ref) => git(repo, ["rev-parse", ref]);
  const lineage = git(repo, ["rev-list", "--first-parent", "HEAD"]).split("\n");
  if (
    !lineage.includes(plan.connected) ||
    rev(plan.connected + "^1") !== plan.tips[0] ||
    rev(plan.connected + "^2") !== plan.tips[1]
  )
    throw Error("Connection ancestry mismatch");
  for (const [i, site] of sites.entries()) {
    git(repo, ["merge-base", "--is-ancestor", plan.tips[i], "HEAD"]);
    if (
      rev(plan.moved + ":apps/" + site) !== plan.trees[i] ||
      rev(plan.tips[i] + "^{tree}") !== plan.trees[i]
    )
      throw Error("Source tree mismatch");
  }
}

function npm(dir, args) {
  const win = process.platform === "win32";
  const cli = join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(PATH|HOME|USERPROFILE|SYSTEMROOT|COMSPEC|PATHEXT|APPDATA|LOCALAPPDATA|TMP|TEMP|TMPDIR|CI)$/i.test(
        key
      )
    )
  );
  execFileSync(
    win ? process.execPath : "npm",
    [
      ...(win ? [cli] : []),
      ...args,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      ...(args[0] === "ci" ? ["--prefer-offline"] : []),
    ],
    { cwd: dir, env, stdio: "pipe", timeout: 300000 }
  );
}

function configure(dir) {
  const root = {
    name: "@holland/workspace",
    private: true,
    workspaces: sites.map((s) => "apps/" + s),
    overrides: {},
  };
  const repairs = [];
  const files = ["package.json", "package-lock.json"];
  function patch(file, from, to) {
    const path = join(dir, file);
    if (!existsSync(path)) return;
    const old = readFileSync(path, "utf8");
    if (!old.includes(from)) return;
    writeFileSync(path, old.replace(from, to));
    repairs.push(file);
    files.push(file);
  }
  for (const site of sites) {
    const base = "apps/" + site + "/";
    const file = base + "package.json";
    const manifest = JSON.parse(readFileSync(join(dir, file), "utf8"));
    manifest.name = "@holland/" + site;
    manifest.private = true;
    Object.assign(root.overrides, manifest.overrides);
    delete manifest.overrides;
    writeFileSync(join(dir, file), JSON.stringify(manifest, null, 2) + "\n");
    unlinkSync(join(dir, base + "package-lock.json"));
    files.push(file, base + "package-lock.json");
    patch(
      base + "next.config.ts",
      "root: path.resolve(__dirname)",
      'root: path.resolve(__dirname, "../..")'
    );
  }
  patch("apps/holland-vip/app/fonts.ts", "../node_modules/geist/", "../../../node_modules/geist/");
  writeFileSync(join(dir, "package.json"), JSON.stringify(root, null, 2) + "\n");
  npm(dir, ["install", "--package-lock-only"]);
  git(dir, ["add", "-f", "--", ...files]);
  return repairs;
}

// Git checks every existing ref in the same transaction that advances the disposable branch.
function advance(repo, expected, next, tag) {
  const commands = Object.entries(expected).map(([ref, oid]) =>
    ref === main ? "update " + main + " " + next + " " + oid : "verify " + ref + " " + oid
  );
  if (tag) commands.push("create " + tag + " " + next);
  git(repo, ["update-ref", "--stdin"], commands.join("\n") + "\n");
}

export function workspace(target, root, plan) {
  const stage = join(root, "stage");
  git(target, ["worktree", "add", "--detach", stage, plan.moved]);
  const repairs = configure(stage);
  const workspace = commit(
    target,
    git(stage, ["write-tree"]),
    [plan.moved],
    "Rehearse root workspace installation"
  );
  const tag = checkpoint("workspaces-established");
  advance(target, plan.expected, workspace, tag);
  const fresh = join(root, "fresh.git");
  git(root, ["clone", "--mirror", "--no-local", target, fresh]);
  git(fresh, ["config", "--remove-section", "remote.origin"]);
  const expected = { ...plan.expected, [tag]: workspace, [main]: workspace };
  verify(fresh, { ...plan, expected });
  const checkout = join(root, "verify");
  git(fresh, ["worktree", "add", "--detach", checkout, workspace]);
  npm(checkout, ["ci"]);
  const failed = [];
  for (const site of sites) {
    try {
      npm(checkout, ["run", "build", "--workspace=@holland/" + site]);
      if (!existsSync(join(checkout, "apps", site, "out/index.html")))
        throw Error("Missing export");
    } catch (error) {
      failed.push(site + ": " + (error.stderr?.toString() || error.message).slice(-3000));
    }
  }
  if (failed.length) throw Error(failed.join("\n"));
  const corrective = commit(
    fresh,
    plan.trees[0],
    [workspace],
    "Restore Holland content while retaining connected history"
  );
  advance(fresh, expected, corrective, undefined);
  verify(fresh, { ...plan, expected: { ...expected, [main]: corrective } });
  if (git(fresh, ["rev-parse", "HEAD^{tree}"]) !== plan.trees[0])
    throw Error("Correction tree mismatch");
  return { workspace, corrective, repairs };
}

function run(args) {
  if (args.length !== 4) throw Error("Expected HOLLAND RECEIPT CAITLYN RECEIPT");
  const root = mkdtempSync(outgoing(join(tmpdir(), "rehearse-")));
  const target = join(root, "combined.git");
  try {
    const inputs = sites.map((site, i) => ({
      site,
      dir: resolve(args[2 * i]),
      receipt: args[2 * i + 1],
    }));
    const sources = inputs.map(({ site, dir, receipt }) => {
      const info = comparePublic(site, dir, receipt);
      if (info.lfs.length || info.gitlinks.length)
        throw Error("External objects require separate recovery");
      const out = join(root, site);
      restore(dir, receipt, "bundle", out);
      return { ...info, repo: join(out, "history.git") };
    });
    const plan = prepare(sources, target);
    const { repairs } = workspace(target, root, plan);
    for (const { site, dir, receipt } of inputs) comparePublic(site, dir, receipt);
    return { rehearsal: "passed", builds: sites, repairs, correctiveCommitVerified: true };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(run(process.argv.slice(2))));
  } catch (error) {
    console.error(JSON.stringify({ rehearsal: "aborted", reason: error.message }));
    process.exitCode = 1;
  }
}
