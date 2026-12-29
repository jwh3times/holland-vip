import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

/** The build's own identity, which scripts/build-manifest.mjs writes with the fingerprint in it. */
export const MANIFEST_FILE = "build.json";
const NEXT_MANIFEST = /^_next\/static\/[^/]+\/_buildManifest\.js$/;

/**
 * Identifies what an export shows and how it is hosted. Two builds of the same site get the same
 * fingerprint, though `next build` gives each a random ID, in file names and inside files, and the
 * sitemap the time it was built.
 *
 * @param {string} exportRoot
 * @param {string} configFile the wrangler.jsonc it is published with
 * @returns {Promise<{fingerprint: string, digest: string}>}
 */
export async function fingerprintExport(exportRoot, configFile) {
  const files = (await readdir(exportRoot, { recursive: true, withFileTypes: true }))
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(exportRoot, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .filter((path) => path !== MANIFEST_FILE);
  const buildIds = files
    .filter((path) => NEXT_MANIFEST.test(path))
    .map((path) => basename(dirname(path)));
  assert(
    buildIds.length === 1,
    `The export must have one Next.js build ID, not ${buildIds.length}`
  );
  const [buildId] = buildIds;

  const exact = [];
  const contents = await Promise.all(
    files.map(async (path) => {
      // latin1 keeps every byte of an image apart, which utf8 would not.
      const bytes = await readFile(join(exportRoot, path), "latin1");
      exact.push(`${path} ${sha256(bytes)}`);
      let body = bytes.replaceAll(buildId, "");
      // Next can flush the font adjustment tag in different positions in the head.
      if (path.endsWith(".html")) {
        const tag = '<meta name="next-size-adjust" content=""/>';
        body = body.replace(/<head>[\s\S]*?<\/head>/, (head) => {
          const parts = head.split(tag);
          return tag.repeat(parts.length - 1) + parts.join("");
        });
      }
      if (path === "sitemap.xml") body = body.replace(/<lastmod>[^<]*<\/lastmod>/g, "");
      return `${path.replaceAll(buildId, "")} ${sha256(body)}`;
    })
  );
  const config = sha256(await readFile(configFile, "latin1"));
  return {
    fingerprint: sha256([...contents.sort(), config].join("\n")),
    digest: sha256([...exact.sort(), config].join("\n")),
  };
}

/** @param {string} text latin1 */
const sha256 = (text) => createHash("sha256").update(text, "latin1").digest("hex");
