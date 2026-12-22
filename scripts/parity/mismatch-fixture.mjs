import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One deliberate fault per kind of evidence, and the finding each must produce. A comparison that
 * misses any of them cannot be trusted to clear a real candidate.
 */
export const FAULTS = [
  {
    finding: "content-security-policy",
    apply: (root) => edit(join(root, "_headers"), "form-action 'none'", "form-action 'self'"),
  },
  {
    finding: "metadata: title",
    apply: (root) => edit(join(root, "index.html"), "<title>", "<title>Mismatched "),
  },
  {
    finding: "content",
    apply: (root) => edit(join(root, "robots.txt"), "Allow: /", "Disallow: /"),
  },
  { finding: "status", apply: (root) => rm(join(root, "icon.svg")) },
  {
    finding: "screenshot",
    apply: async (root) => {
      const chunks = join(root, "_next/static/chunks");
      const sheet = (await readdir(chunks)).find((name) => name.endsWith(".css"));
      const path = join(chunks, sheet);
      await writeFile(path, `${await readFile(path, "utf8")}main{padding-top:40px}`);
    },
  },
  {
    finding: "browser",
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

/** Copies an export to a new directory and applies every fault to the copy. */
export async function createMismatchFixture(exportRoot, destination) {
  await cp(exportRoot, destination, { recursive: true, errorOnExist: true, force: false });
  for (const { apply } of FAULTS) await apply(destination);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [exportRoot, destination] = process.argv.slice(2);
  if (!exportRoot || !destination) {
    console.error("Usage: node scripts/parity/mismatch-fixture.mjs <export> <new directory>");
    process.exitCode = 1;
  } else {
    await createMismatchFixture(resolve(exportRoot), resolve(destination));
    console.log(`Faults that must be reported: ${FAULTS.map(({ finding }) => finding).join(", ")}`);
  }
}
