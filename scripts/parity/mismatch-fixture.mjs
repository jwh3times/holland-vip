import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const USAGE = `Usage:
  node scripts/parity/mismatch-fixture.mjs create <export> <new directory>
  node scripts/parity/mismatch-fixture.mjs check <comparison.json>

create  Copies an export and breaks one thing per kind of evidence.
check   Exits 1 unless a comparison of that copy reported every fault where it was made.`;

/**
 * One deliberate fault per kind of evidence, and the finding each must produce. A comparison that
 * misses any of them cannot be trusted to clear a real candidate.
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

async function edit(path, before, after) {
  const text = await readFile(path, "utf8");
  if (!text.includes(before)) throw new Error(`${path} does not contain ${before}`);
  await writeFile(path, text.replace(before, after));
}

async function create(exportRoot, destination) {
  await cp(exportRoot, destination, { recursive: true, errorOnExist: true, force: false });
  for (const { apply } of FAULTS) await apply(destination);
}

async function check(comparisonFile) {
  const { findings } = JSON.parse(await readFile(comparisonFile, "utf8"));
  for (const fault of FAULTS) {
    const reported = findings.some(
      ({ check: name, subject }) => name === fault.check && subject === fault.subject
    );
    console.log(`${reported ? "reported" : "MISSED  "} ${fault.check} on ${fault.subject}`);
    if (!reported) process.exitCode = 1;
  }
}

const [command, ...paths] = process.argv.slice(2);
if (command === "create" && paths.length === 2) {
  await create(...paths.map((path) => resolve(path)));
} else if (command === "check" && paths.length === 1) {
  await check(resolve(paths[0]));
} else {
  console.error(USAGE);
  process.exitCode = 1;
}
