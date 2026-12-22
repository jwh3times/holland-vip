import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { SITES } from "./sites/index.mjs";

const USAGE = `Usage:
  node scripts/parity/mismatch-fixture.mjs create <site> <export> <new directory>
  node scripts/parity/mismatch-fixture.mjs check <comparison.json>

create  Copies an export and breaks one thing per kind of evidence.
check   Exits 1 unless a comparison of that copy reported every fault where it was made.`;

/**
 * One deliberate fault per kind of evidence, and the finding each must produce. A comparison that
 * misses any of them cannot be trusted to clear a real candidate. `needs` names the part of a
 * profile without which a site has no such evidence.
 */
const FAULTS = [
  {
    check: "content-security-policy",
    subject: "/",
    apply: (root) => edit(join(root, "_headers"), "form-action 'none'", "form-action 'self'"),
  },
  {
    check: "metadata: title",
    subject: "/",
    apply: (root) => edit(join(root, "index.html"), "<title>", "<title>Mismatched "),
  },
  {
    check: "text",
    subject: "/nested/__parity-missing__",
    apply: (root) => edit(join(root, "404.html"), "</h1>", " mismatched</h1>"),
  },
  {
    check: "content",
    subject: "/robots.txt",
    apply: (root) => edit(join(root, "robots.txt"), "Allow: /", "Disallow: /"),
  },
  {
    needs: "githubData",
    check: "github data",
    subject: "/",
    // The page's text masks this total, so only the check on the data itself can notice it.
    apply: (root) => edit(join(root, "index.html"), /(?=[\d,]+ contributions<)/, "9"),
  },
  {
    check: "status",
    subject: "/icon.svg",
    apply: (root) => rm(join(root, "icon.svg")),
  },
  {
    check: "screenshot",
    subject: "home-desktop-light",
    apply: async (root) => {
      const chunks = join(root, "_next/static/chunks");
      const sheet = (await readdir(chunks)).find((name) => name.endsWith(".css"));
      const path = join(chunks, sheet);
      await writeFile(path, `${await readFile(path, "utf8")}main{padding-top:40px}`);
    },
  },
  {
    check: "browser",
    subject: "home-desktop-light renders cleanly",
    apply: async (root) => {
      const html = await readFile(join(root, "index.html"), "utf8");
      const [chunk] = /_next\/static\/chunks\/[\w.~-]+\.js/.exec(html);
      await rm(join(root, chunk));
    },
  },
];

function faultsOf(site) {
  if (!Object.hasOwn(SITES, site)) throw new Error(`Unknown site: ${site}`);
  return FAULTS.filter(({ needs }) => !needs || SITES[site][needs]);
}

async function edit(path, before, after) {
  const text = await readFile(path, "utf8");
  const edited = text.replace(before, after);
  if (edited === text) throw new Error(`${path} does not contain ${before}`);
  await writeFile(path, edited);
}

async function create(site, exportRoot, destination) {
  const faults = faultsOf(site);
  await cp(exportRoot, destination, { recursive: true, errorOnExist: true, force: false });
  for (const { apply } of faults) await apply(destination);
}

async function check(comparisonFile) {
  const { baseline, findings } = JSON.parse(await readFile(comparisonFile, "utf8"));
  for (const fault of faultsOf(baseline.site)) {
    const reported = findings.some(
      ({ check: name, subject }) => name === fault.check && subject === fault.subject
    );
    console.log(`${reported ? "reported" : "MISSED  "} ${fault.check} on ${fault.subject}`);
    if (!reported) process.exitCode = 1;
  }
}

const [command, ...paths] = process.argv.slice(2);
if (command === "create" && paths.length === 3) {
  const [site, ...directories] = paths;
  await create(site, ...directories.map((path) => resolve(path)));
} else if (command === "check" && paths.length === 1) {
  await check(resolve(paths[0]));
} else {
  console.error(USAGE);
  process.exitCode = 1;
}
