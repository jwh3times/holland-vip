// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBuildManifest } from "@/scripts/build-manifest.mjs";

const RUN = { GITHUB_RUN_ID: "7012345678", GITHUB_RUN_ATTEMPT: "2" };

describe("build manifest", () => {
  let checkout: string;
  let out: string;
  let head: string;

  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: checkout,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  const readManifest = async () =>
    JSON.parse(await readFile(join(out, "build.json"), "utf8")) as { builtAt: string };

  beforeEach(async () => {
    checkout = await mkdtemp(join(tmpdir(), "build-manifest-"));
    out = join(checkout, "out");
    git("init");
    git("commit", "--allow-empty", "--no-gpg-sign", "-m", "first");
    head = git("rev-parse", "HEAD");
    await mkdir(out);
    await writeFile(join(out, "index.html"), "<h1>Home</h1>");
  });
  afterEach(() => rm(checkout, { recursive: true, force: true }));

  it("publishes the site, the checked-out commit, the build and the run beside the pages", async () => {
    // Actions names the commit that triggered the run, which need not be the one checked out.
    await writeBuildManifest(out, { ...RUN, GITHUB_SHA: "f".repeat(40) });

    const manifest = await readManifest();
    expect(manifest).toEqual({
      site: "holland-vip",
      commit: head,
      buildId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      builtAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) as string,
      run: { id: "7012345678", attempt: 2 },
    });
    expect(Math.abs(Date.now() - Date.parse(manifest.builtAt))).toBeLessThan(60_000);
  });

  it("tells two builds of one commit apart", async () => {
    const first = await writeBuildManifest(out, RUN);
    await rm(join(out, "build.json"));
    const second = await writeBuildManifest(out, RUN);

    expect(second.commit).toBe(first.commit);
    expect(second.buildId).not.toBe(first.buildId);
  });

  it("never gives an export a second identity", async () => {
    const first = await writeBuildManifest(out, RUN);

    await expect(writeBuildManifest(out, RUN)).rejects.toThrow("EEXIST");
    expect(await readManifest()).toEqual(first);
  });

  it.each([
    ["no run", {}],
    ["no attempt", { GITHUB_RUN_ID: "7012345678" }],
    ["a run that only starts with a number", { ...RUN, GITHUB_RUN_ID: "123abc" }],
    ["a run that only ends with a number", { ...RUN, GITHUB_RUN_ID: "abc123" }],
    ["an attempt before the first", { ...RUN, GITHUB_RUN_ATTEMPT: "0" }],
    ["an attempt that only starts with a number", { ...RUN, GITHUB_RUN_ATTEMPT: "2abc" }],
  ])("refuses a build with %s", async (_, env) => {
    await expect(writeBuildManifest(out, env)).rejects.toThrow("GITHUB_RUN_");
    await expect(readManifest()).rejects.toThrow("ENOENT");
  });

  it("refuses an export that was never built", async () => {
    await rm(join(out, "index.html"));

    await expect(writeBuildManifest(out, RUN)).rejects.toThrow("ENOENT");
    await expect(readManifest()).rejects.toThrow("ENOENT");
  });
});
