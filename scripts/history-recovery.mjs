import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { dirname, join, resolve } from "node:path";

const digest = (data) => createHash("sha256").update(data).digest("hex");
const lines = (text) => text.split(/\r?\n/).filter(Boolean);
function git(cwd, args, input) {
  return execFileSync("git", ["--no-replace-objects", ...args], {
    cwd,
    input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function references(source) {
  const rows = lines(git(process.cwd(), ["ls-remote", "--refs", source]));
  return Object.fromEntries(
    rows.map((row) => row.split("\t").reverse()).sort(([a], [b]) => a.localeCompare(b))
  );
}

function inspect(repo) {
  const run = (...args) => git(repo, args);
  run("fsck", "--full", "--strict", "--no-dangling");
  const refs = references(repo);
  const names = Object.keys(refs);
  const objects = lines(run("rev-list", "--objects", "--all", "--no-object-names")).sort();
  // Inspect small reachable blobs, including pointers removed from the current tree.
  const sizes = lines(git(repo, ["cat-file", "--batch-check"], objects.join("\n") + "\n"));
  const small = sizes
    .filter((row) => / blob \d+$/.test(row) && Number(row.split(" ")[2]) <= 1024)
    .map((row) => row.split(" ")[0]);
  const data = execFileSync("git", ["--no-replace-objects", "cat-file", "--batch"], {
    cwd: repo,
    input: small.join("\n"),
    maxBuffer: 128 * 1024 * 1024,
  });
  let offset = 0;
  const lfs = [];
  for (const oid of small) {
    const end = data.indexOf(10, offset);
    const size = Number(data.toString("ascii", offset, end).split(" ")[2]);
    offset = end + 1;
    const body = data.toString("utf8", offset, offset + size);
    if (body.startsWith("version https://git-lfs.github.com/spec/v1"))
      lfs.push({ oid, pointer: body });
    offset += size + 1;
  }
  const changes = run(
    "log",
    "--all",
    "--root",
    "-m",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    "--format="
  );
  const gitlinks = [
    ...new Set(Array.from(changes.matchAll(/^:\d+ 160000 \w+ (\w+) /gm), (m) => m[1])),
  ].sort();
  const pullOnly = lines(
    run("rev-list", "--glob=refs/pull/*", "--not", "--exclude=refs/pull/*", "--all")
  ).sort();
  return {
    head: run("symbolic-ref", "HEAD").trim(),
    refs,
    objects,
    pullOnly,
    gitlinks,
    lfs,
    notes: names.filter((n) => n.startsWith("refs/notes/")),
    unusual: names.filter((n) => !/^refs\/(heads|tags|pull|notes)\//.test(n)),
  };
}

function checkRefs(source, info) {
  if (
    !isDeepStrictEqual(info.refs, references(source)) ||
    !git(process.cwd(), ["ls-remote", "--symref", source, "HEAD"]).startsWith(
      "ref: " + info.head + "\tHEAD"
    )
  )
    throw Error("Live ref drift");
}

export function capture(source, dir, records, download, before) {
  mkdirSync(dir, { mode: 0o700 });
  const mirror = join(dir, "mirror.git");
  git(dir, ["clone", "--mirror", "--no-local", source, mirror]);
  const history = inspect(mirror);
  const reachable = new Set(history.objects);
  if (records.pulls.some((pr) => !reachable.has(pr.head.sha))) throw Error("Missing pull history");
  if (before && (!isDeepStrictEqual(history.refs, before.refs) || history.head !== before.head))
    throw Error("Capture ref drift");
  git(mirror, ["bundle", "create", join(dir, "history.bundle"), "--all"]);
  const files = {};
  function save(name, data) {
    writeFileSync(join(dir, name), data, { flag: "wx" });
    files[name] = digest(data);
  }
  save("records.json", JSON.stringify(records));
  for (const release of records.releases) {
    for (const asset of release.assets) {
      if (!Number.isSafeInteger(asset.id)) throw Error("Invalid asset ID");
      const data = download(asset.id);
      if (data.length !== asset.size || (asset.digest && asset.digest !== "sha256:" + digest(data)))
        throw Error("Asset integrity failure");
      save("asset-" + asset.id, data);
    }
  }
  const bundle = digest(readFileSync(join(dir, "history.bundle")));
  checkRefs(source, history);
  const manifest = JSON.stringify({ source, ...history, files, bundle }, null, 2);
  writeFileSync(join(dir, "inventory.json"), manifest, { flag: "wx" });
  return digest(manifest);
}

function inventory(dir, receipt) {
  const bytes = readFileSync(join(dir, "inventory.json"));
  if (digest(bytes) !== receipt) throw Error("Invalid inventory receipt");
  return JSON.parse(bytes.toString());
}

export function restore(dir, receipt, kind, out) {
  const { source, files, bundle, ...expected } = inventory(dir, receipt);
  mkdirSync(out, { mode: 0o700 });
  for (const [file, hash] of Object.entries(files)) {
    if (!/^(records\.json|asset-\d+)$/.test(file)) throw Error("Invalid export name");
    const data = readFileSync(join(dir, file));
    if (digest(data) !== hash) throw Error("Export checksum mismatch");
    writeFileSync(join(out, file), data, { flag: "wx" });
  }
  const repo = join(out, "history.git");
  if (kind === "bundle") {
    const path = join(dir, "history.bundle");
    if (digest(readFileSync(path)) !== bundle) throw Error("Bundle checksum mismatch");
    git(out, ["init", "--bare", repo]);
    git(repo, ["bundle", "verify", path]);
    git(repo, ["fetch", path, "refs/*:refs/*"]);
    git(repo, ["symbolic-ref", "HEAD", expected.head]);
  } else if (kind === "mirror") {
    git(out, ["clone", "--mirror", "--no-local", join(dir, "mirror.git"), repo]);
  } else throw Error("Unknown restore format");
  if (!isDeepStrictEqual(inspect(repo), expected))
    throw Error("Restored history differs from inventory");
  return source;
}

// Exclude incidental counters and the large, mutable repo summaries nested inside PRs.
function stableRecords(records) {
  const copy = structuredClone(records);
  if (copy.repository) {
    const { id, full_name, default_branch, visibility } = copy.repository;
    copy.repository = { id, full_name, default_branch, visibility };
  }
  for (const pr of copy.pulls) {
    for (const branch of [pr.head, pr.base]) {
      if (branch?.repo) branch.repo = branch.repo.id;
    }
  }
  for (const release of copy.releases) {
    for (const asset of release.assets) delete asset.download_count;
  }
  return copy;
}

export function compare(dir, receipt, source, live) {
  const info = inventory(dir, receipt);
  if (info.source !== source) throw Error("Unexpected source");
  const saved = readFileSync(join(dir, "records.json"));
  if (
    digest(saved) !== info.files["records.json"] ||
    !isDeepStrictEqual(stableRecords(JSON.parse(saved.toString())), stableRecords(live.records))
  )
    throw Error("GitHub record drift");
  for (const release of live.records.releases) {
    for (const asset of release.assets) {
      if (digest(live.download(asset.id)) !== info.files["asset-" + asset.id])
        throw Error("Release asset drift");
    }
  }
  checkRefs(source, info);
  return info;
}

const refKey = (ref) => ref.normalize().toLowerCase();
// This plan only checks destination names.
export function destinations(holland, caitlyn) {
  const planned = {};
  const overlaps = [];
  const names = new Set(
    Object.keys(holland)
      .filter((ref) => ref.startsWith("refs/heads/"))
      .map(refKey)
  );
  for (const [site, refs] of [
    ["holland", holland],
    ["caitlyn", caitlyn],
  ]) {
    for (const [ref, oid] of Object.entries(refs)) {
      let target;
      if (ref.startsWith("refs/tags/")) {
        target =
          site === "holland" ? ref : "refs/tags/history/caitlyn-holland-vip/" + ref.slice(10);
        if (site === "caitlyn" && Object.hasOwn(holland, ref)) overlaps.push(ref);
      } else if (ref.startsWith("refs/heads/")) {
        target =
          "refs/heads/history/" +
          (site === "holland" ? "holland-vip" : "caitlyn-holland-vip") +
          "/" +
          ref.slice(11);
      } else continue;
      const key = refKey(target);
      if (names.has(key)) throw Error("Destination collision");
      names.add(key);
      planned[target] = oid;
    }
  }
  for (const name of names) {
    const parts = name.split("/");
    while (parts.length > 1) {
      parts.pop();
      if (names.has(parts.join("/"))) throw Error("Destination prefix collision");
    }
  }
  return { planned, overlaps };
}

export const sites = Object.freeze(["holland-vip", "caitlyn-holland-vip"]);
const url = (site) => "https://github.com/jwh3times/" + site + ".git";

export function outgoing(path) {
  const out = resolve(path);
  let parent = realpathSync(dirname(out));
  for (;;) {
    if (existsSync(join(parent, ".git"))) throw Error("Choose a location outside Git checkouts");
    if (dirname(parent) === parent) return out;
    parent = dirname(parent);
  }
}

// Page the outer connection in bulk. Fall back to REST pagination for long review threads.
function readReviews(site, pages) {
  const query = `query($site:String!, $endCursor:String){
    repository(owner:"jwh3times",name:$site){
      pullRequests(first:50,after:$endCursor){
        pageInfo{hasNextPage endCursor}
        nodes{number reviews(first:20){
          pageInfo{hasNextPage}
          nodes{id url state author{login} body submittedAt commit{oid}}
        }}
      }
    }
  }`;
  const response = execFileSync(
    "gh",
    [
      "api",
      "--hostname",
      "github.com",
      "graphql",
      "--paginate",
      "--slurp",
      "-f",
      "query=" + query,
      "-f",
      "site=" + site,
    ],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }
  );
  return JSON.parse(response).flatMap((page) =>
    page.data.repository.pullRequests.nodes.map((pr) => ({
      number: pr.number,
      reviews: pr.reviews.pageInfo.hasNextPage
        ? pages("pulls/" + pr.number + "/reviews")
        : pr.reviews.nodes,
    }))
  );
}

function readPublic(site) {
  if (!sites.includes(site)) throw Error("Unknown site");
  const prefix = "repos/jwh3times/" + site;
  const api = (suffix, ...args) =>
    execFileSync("gh", ["api", "--hostname", "github.com", prefix + suffix, ...args], {
      maxBuffer: 256 * 1024 * 1024,
    });
  const repository = JSON.parse(api("").toString());
  if (
    repository.visibility !== "public" ||
    repository.full_name !== "jwh3times/" + site ||
    repository.has_discussions
  )
    throw Error("Unexpected repository scope or discussions enabled");
  function pages(path) {
    const query = path.includes("?") ? "&" : "?";
    const rows = JSON.parse(
      api("/" + path + query + "per_page=100", "--paginate", "--slurp").toString()
    );
    if (!Array.isArray(rows) || !rows.length || !rows.every(Array.isArray))
      throw Error("Incomplete GitHub response");
    const items = rows.flat();
    if (new Set(items.map((item) => item.id)).size !== items.length)
      throw Error("Duplicate GitHub records");
    return items;
  }
  const before = { refs: references(url(site)), head: "refs/heads/" + repository.default_branch };
  const records = {
    repository,
    issues: pages("issues?state=all"),
    pulls: pages("pulls?state=all"),
    reviews: readReviews(site, pages),
    comments: pages("issues/comments"),
    reviewComments: pages("pulls/comments"),
    commitComments: pages("comments"),
    labels: pages("labels"),
    milestones: pages("milestones?state=all"),
    releases: pages("releases"),
  };
  const prs = records.issues
    .filter((issue) => issue.pull_request)
    .map((issue) => issue.number)
    .sort();
  if (!isDeepStrictEqual(prs, records.pulls.map((pr) => pr.number).sort()))
    throw Error("Pull request inventory drift");
  if (!isDeepStrictEqual(prs, records.reviews.map((pr) => pr.number).sort()))
    throw Error("Review inventory drift");
  for (const release of records.releases) {
    if (release.assets.length) release.assets = pages("releases/" + release.id + "/assets");
  }
  return {
    records,
    before,
    download: (id) => api("/releases/assets/" + id, "-H", "Accept: application/octet-stream"),
  };
}

export function comparePublic(site, dir, receipt) {
  return compare(dir, receipt, url(site), readPublic(site));
}

function main(args) {
  const [action, ...params] = args;
  if (action === "capture" && params.length === 2) {
    const [site, dir] = params;
    const out = outgoing(dir);
    const { records, download, before } = readPublic(site);
    return capture(url(site), out, records, download, before);
  }
  if (action === "restore" && params.length === 4) {
    const [dir, receipt, format, out] = params;
    return restore(resolve(dir), receipt, format, outgoing(out));
  }
  if (action === "compare" && params.length === 4) {
    const [holland, hReceipt, caitlyn, cReceipt] = params;
    const [hLive, cLive] = sites.map(readPublic);
    const first = compare(resolve(holland), hReceipt, url(sites[0]), hLive);
    const second = compare(resolve(caitlyn), cReceipt, url(sites[1]), cLive);
    const plan = destinations(first.refs, second.refs);
    if ([first, second].some((info) => info.lfs.length || info.gitlinks.length))
      throw Error("External LFS or submodule recovery required");
    return { destinations: Object.keys(plan.planned).length, overlaps: plan.overlaps.length };
  }
  throw Error(
    "Expected capture SITE DIR, restore DIR RECEIPT mirror|bundle OUT or compare HOLLAND RECEIPT CAITLYN RECEIPT"
  );
}

if (import.meta.main) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (error) {
    console.error(
      error.status !== undefined
        ? "Git or GitHub command failed. Check access and source integrity."
        : error.message
    );
    process.exitCode = 1;
  }
}
