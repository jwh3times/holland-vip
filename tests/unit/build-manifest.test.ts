// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBuildManifest } from "@/scripts/build-manifest.mjs";
import { checkBuild } from "@/scripts/publish-gate.mjs";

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

  async function prepareExport() {
    const config = join(checkout, "wrangler.jsonc");
    await writeFile(config, "settings");
    const dir = join(out, "_next/static/buildA");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "_buildManifest.js"), "buildA");
    return config;
  }

  it("blocks fallback refreshes before upload but allows ordinary fallback builds", async () => {
    const config = await prepareExport();
    const home = join(out, "index.html");
    const refresh = { ...RUN, GITHUB_EVENT_NAME: "workflow_dispatch" };
    await writeFile(home, '<main data-github-data-source="fallback"></main>');
    await expect(writeBuildManifest(out, refresh, config)).rejects.toThrow(
      "Worker was left unchanged"
    );
    const ordinary = await writeBuildManifest(out, { ...RUN, GITHUB_EVENT_NAME: "push" }, config);
    expect(ordinary).not.toHaveProperty("refresh");
    await rm(join(out, "build.json"));
    await writeFile(home, '<main data-github-data-source="live"></main>');
    const requested = "2026-12-21T08:00:00Z";
    await expect(
      writeBuildManifest(out, { ...refresh, REFRESH_REQUESTED_AT: "invalid" }, config)
    ).rejects.toThrow("Invalid refresh request time");
    const fresh = await writeBuildManifest(
      out,
      { ...refresh, REFRESH_REQUESTED_AT: requested },
      config
    );
    expect(fresh).toMatchObject({
      refresh: true,
      refreshRequestedAt: requested,
      commit: ordinary.commit,
    });
    expect(fresh.buildId).not.toBe(ordinary.buildId);
  });

  function preflight(configFile: string, purpose: "routine" | "refresh") {
    return checkBuild({
      exportRoot: out,
      configFile,
      candidate: { purpose, runId: RUN.GITHUB_RUN_ID, runNumber: 42, attempt: 2, commit: head },
    });
  }

  it("rejects an ordinary export offered as a refresh even with live data", async () => {
    const config = await prepareExport();
    await writeFile(join(out, "index.html"), '<main data-github-data-source="live"></main>');
    const build = await writeBuildManifest(out, { ...RUN, GITHUB_EVENT_NAME: "push" }, config);
    await expect(preflight(config, "routine")).resolves.toEqual(build);
    await expect(preflight(config, "refresh")).rejects.toThrow("requires a refresh manifest");
    await writeFile(join(out, "build.json"), JSON.stringify({ ...build, refresh: "true" }));
    await expect(preflight(config, "refresh")).rejects.toThrow("requires a refresh manifest");
  });

  it("refuses fallback HTML at publication despite a matching digest and refresh flag", async () => {
    const config = await prepareExport();
    await writeFile(join(out, "index.html"), '<main data-github-data-source="fallback"></main>');
    const build = await writeBuildManifest(out, { ...RUN, GITHUB_EVENT_NAME: "push" }, config);
    await expect(preflight(config, "routine")).resolves.toEqual(build);
    // The export digest deliberately excludes build.json.
    await writeFile(join(out, "build.json"), JSON.stringify({ ...build, refresh: true }));
    await expect(preflight(config, "refresh")).rejects.toThrow("requires live GitHub data");
  });

  it("alerts Actions and leaves no publishable manifest on a failed refresh", async () => {
    await prepareExport();
    await writeFile(join(out, "index.html"), '<main data-github-data-source="fallback"></main>');
    const result = spawnSync(
      process.execPath,
      [resolve("scripts/build-manifest.mjs"), "wrangler.jsonc"],
      {
        cwd: checkout,
        encoding: "utf8",
        env: {
          ...process.env,
          ...RUN,
          GITHUB_EVENT_NAME: "workflow_dispatch",
          REFRESH_REQUESTED_AT: "",
        },
      }
    );
    expect(result.stderr).toContain(
      "::error::GitHub data was unavailable. The Worker was left unchanged."
    );
    expect(result.status).toBe(1);
    await expect(readManifest()).rejects.toThrow("ENOENT");
  });

  it("accepts distinct manual and scheduled refreshes of identical output on one commit", async () => {
    const configFile = await prepareExport();
    await writeFile(join(out, "index.html"), '<main data-github-data-source="live"></main>');
    const refresh = async (runId: string, requested: string) => {
      await writeBuildManifest(
        out,
        {
          GITHUB_RUN_ID: runId,
          GITHUB_RUN_ATTEMPT: "1",
          GITHUB_EVENT_NAME: "workflow_dispatch",
          REFRESH_REQUESTED_AT: requested,
        },
        configFile
      );
      return checkBuild({
        exportRoot: out,
        configFile,
        candidate: {
          purpose: "refresh",
          runId,
          runNumber: Number(runId),
          attempt: 1,
          commit: head,
        },
      });
    };
    const scheduled = await refresh("41", "2026-12-21T08:00:00Z");
    await rm(join(out, "build.json"));
    const manual = await refresh("42", "2026-12-21T08:15:00Z");
    expect(scheduled).toMatchObject({
      site: "holland-vip",
      refresh: true,
      refreshRequestedAt: "2026-12-21T08:00:00Z",
    });
    expect(manual).toMatchObject({
      site: "holland-vip",
      refresh: true,
      refreshRequestedAt: "2026-12-21T08:15:00Z",
      commit: scheduled.commit,
      fingerprint: scheduled.fingerprint,
    });
    expect(manual.buildId).not.toBe(scheduled.buildId);
  });

  it("tells two builds of one commit apart", async () => {
    const first = await writeBuildManifest(out, RUN);
    await rm(join(out, "build.json"));
    const second = await writeBuildManifest(out, RUN);

    expect(second.commit).toBe(first.commit);
    expect(second.buildId).not.toBe(first.buildId);
  });

  it("distinguishes changed data and settings from build noise while retaining an exact digest", async () => {
    const config = join(checkout, "wrangler.jsonc");
    await writeFile(config, "settings");
    const meta = '<meta name="next-size-adjust" content=""/>';
    async function build(id: string, data: string, after = false) {
      const dir = join(out, "_next", "static", id);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "_buildManifest.js"), id);
      await writeFile(
        join(out, "sitemap.xml"),
        `<lastmod>2026-12-${after ? "26" : "25"}</lastmod>`
      );
      await writeFile(
        join(out, "index.html"),
        `<head>${after ? "" : meta}<title>Portfolio</title>${after ? meta : ""}</head>${data}`
      );
      const result = await writeBuildManifest(out, RUN, config);
      await rm(join(out, "build.json"));
      await rm(dir, { recursive: true });
      return result;
    }
    const first = await build("NextOne", "12 commits");
    const repeat = await build("NextTwo", "12 commits", true);
    expect(first.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(repeat.fingerprint).toBe(first.fingerprint);
    expect(repeat.digest).not.toBe(first.digest);
    expect((await build("NextTwo", "13 commits")).fingerprint).not.toBe(first.fingerprint);
    await writeFile(config, "new settings");
    expect((await build("NextOne", "12 commits")).fingerprint).not.toBe(first.fingerprint);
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
