// @vitest-environment node
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validatePreviewExport } from "@/scripts/validate-preview-export.mjs";
import { asyncMock } from "./async-mock";

const HEAD = "a".repeat(40);
const MERGE = "c".repeat(40);
const SOURCE = { pr: 12, headSha: HEAD, runId: "7012345678", runAttempt: 2 };
const MANIFEST = {
  site: "holland-vip",
  commit: MERGE,
  buildId: "0b0f5c1e-6d0e-4a52-9f6e-0d8f6f1f2a11",
  builtAt: "2026-12-26T18:00:00.000Z",
  run: { id: "7012345678", attempt: 2 },
};

describe("preview export validation", () => {
  let root: string;

  const put = async (path: string, content = "") => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  const manifest = (change: object) =>
    put("build.json", JSON.stringify({ ...MANIFEST, ...change }));

  /** GitHub's answer for the commit a pull request run checks out: main merged with the head. */
  const mergedFrom = (...parents: string[]) =>
    asyncMock((path: string) => {
      expect(path).toBe(`/commits/${MERGE}`);
      return { sha: MERGE, parents: parents.map((sha) => ({ sha })) };
    });
  const validate = (github = mergedFrom("b".repeat(40), HEAD)) =>
    validatePreviewExport({ root, source: SOURCE, github });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "preview-export-"));
    for (const path of [
      "index.html",
      "404.html",
      "index.txt",
      "_headers",
      "_redirects",
      "robots.txt",
      "sitemap.xml",
      "icon.svg",
      "favicon.ico",
      "manifest.json",
      ".well-known/security.txt",
      "og-image.png",
      "_next/static/chunks/app.js",
      "_next/static/chunks/app.css",
      "_next/static/media/geist.woff2",
    ])
      await put(path);
    await manifest({});
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("accepts a static export and returns its identity", async () => {
    expect(await validate()).toEqual(MANIFEST);
  });

  it("accepts a build of the head commit itself", async () => {
    await manifest({ commit: HEAD });
    const github = vi.fn();
    expect(await validate(github)).toMatchObject({ commit: HEAD });
    expect(github).not.toHaveBeenCalled();
  });

  it("accepts the export of an earlier attempt when only later jobs were run again", async () => {
    await manifest({ run: { ...MANIFEST.run, attempt: 1 } });
    expect(await validate()).toMatchObject({ run: { attempt: 1 } });
  });

  it.each([
    ["Worker code", "_worker.js"],
    ["an upload filter", ".assetsignore"],
    ["an environment file", ".env"],
    ["a file in a hidden directory", ".git/config.txt"],
    ["anything beside the security contact", ".well-known/other.txt"],
    ["a hidden copy of the security contact", "nested/.well-known/security.txt"],
    ["a source map", "_next/static/chunks/app.js.map"],
    ["a file without a type", "_next/id_rsa"],
    ["a nested header file", "nested/_headers"],
    ["an archive", "backup.zip"],
  ])("refuses %s", async (_, path) => {
    await put(path);
    await expect(validate()).rejects.toThrow(`must not hold ${path}`);
  });

  it("refuses a link, which could publish a file of the runner", async () => {
    const outside = await mkdtemp(join(tmpdir(), "preview-outside-"));
    await writeFile(join(outside, "secret.txt"), "secret");
    // A junction needs no privilege on Windows, and is a plain symbolic link elsewhere.
    await symlink(outside, join(root, "linked.html"), "junction");
    await expect(validate()).rejects.toThrow("must not hold linked.html");
    await rm(outside, { recursive: true, force: true });
  });

  it.each(["index.html", "404.html", "_headers", "_redirects"])(
    "refuses an export without %s",
    async (path) => {
      await rm(join(root, path));
      await expect(validate()).rejects.toThrow(`has no ${path}`);
    }
  );

  it("refuses an export without an identity", async () => {
    await rm(join(root, "build.json"));
    await expect(validate()).rejects.toThrow("has no build.json");
  });

  it.each([
    ["another site", { site: "caitlyn-holland-vip" }],
    ["another run", { run: { id: "1", attempt: 2 } }],
    ["an attempt that has not happened", { run: { id: "7012345678", attempt: 3 } }],
    ["an attempt that is not a whole number", { run: { id: "7012345678", attempt: 1.5 } }],
    ["attempt zero", { run: { id: "7012345678", attempt: 0 } }],
    ["a commit that is not a full SHA", { commit: "main" }],
    ["markup in place of a build ID", { buildId: "<img src=x>" }],
    ["markup before a commit", { commit: `<img src=x>${MERGE}` }],
    ["markup before a build ID", { buildId: `<img src=x>${MANIFEST.buildId}` }],
    ["markup before a time", { builtAt: `<img src=x>${MANIFEST.builtAt}` }],
    ["markup after a commit", { commit: `${MERGE}<img src=x>` }],
    ["markup after a build ID", { buildId: `${MANIFEST.buildId}<img src=x>` }],
    ["markup after a time", { builtAt: `${MANIFEST.builtAt}<img src=x>` }],
    ["markup in place of a time", { builtAt: "[now](https://example.com)" }],
    ["a field of its own", { note: "hello" }],
  ])("refuses an identity that claims %s", async (_, change) => {
    await manifest(change);
    await expect(validate()).rejects.toThrow("build.json");
  });

  it.each([
    ["the head is not among its parents", ["b".repeat(40), "d".repeat(40)]],
    ["the head is what was merged into", [HEAD, "b".repeat(40)]],
    ["it is not a merge", [HEAD]],
    ["it merges something else as well", ["b".repeat(40), HEAD, "d".repeat(40)]],
  ])("refuses a build of another commit: %s", async (_, parents) => {
    await expect(validate(mergedFrom(...parents))).rejects.toThrow(
      `is not ${HEAD} merged into main`
    );
  });
});
