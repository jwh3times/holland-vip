// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { pollDeploymentStatus, readDeployment, verifyWorker } from "@/scripts/verify-worker.mjs";
import { declaredHeaders, NOT_FOUND, PAGES, type Page } from "./deployed-pages";

const URL_ = "https://holland-vip.example.workers.dev";
const LIVE = "https://holland.vip";
const MISSING = "/__production-smoke-not-found__";
const VERSION = "095f00a7-23a7-43b7-a227-e4c97cab5f22";
const DEPLOYMENT = "1a88955c-2fbd-4a72-9d9b-3ba1e59842f2";
const MANIFEST = {
  site: "holland-vip",
  commit: "a".repeat(40),
  buildId: "0b0f5c1e-6d0e-4a52-9f6e-0d8f6f1f2a11",
  builtAt: "2026-12-24T18:00:00.000Z",
  run: { id: "7012345678", attempt: 1 },
};

/** The lines `wrangler deploy` writes to WRANGLER_OUTPUT_FILE_PATH. */
const output = (deploy: object = {}) =>
  [
    { type: "wrangler-session", version: 1, command_line_args: ["deploy"] },
    {
      type: "deploy",
      version: 1,
      worker_name: "holland-vip",
      version_id: VERSION,
      targets: [URL_],
      ...deploy,
    },
  ]
    .map((line) => `${JSON.stringify(line)}\n`)
    .join("");

/** What `wrangler deployments status --json` prints. */
const status = (versions = [{ version_id: VERSION, percentage: 100 }], more: object = {}) =>
  JSON.stringify({ id: DEPLOYMENT, source: "wrangler", strategy: "percentage", versions, ...more });

/**
 * A deployed site; `pages` replaces what it answers on a path. The live site has no manifest while
 * Pages serves it; `live` replaces that answer.
 */
function site(pages: Record<string, Page | (() => Page)> = {}, live: Page = NOT_FOUND) {
  const answer = (input: URL | string) => {
    const { origin, pathname } = new URL(input);
    if (origin === LIVE && pathname === "/build.json") {
      return new Response(live.body, { status: live.status ?? 200 });
    }
    expect(origin).toBe(URL_);
    const usual =
      pathname === "/build.json"
        ? { body: JSON.stringify(MANIFEST) }
        : (PAGES[pathname] ?? NOT_FOUND);
    const change = pages[pathname];
    const changed = typeof change === "function" ? change() : change;
    const page = { ...usual, ...changed };
    const headers = new Headers(declaredHeaders);
    for (const [name, value] of Object.entries({ ...usual.headers, ...changed?.headers })) {
      if (value === null) headers.delete(name);
      else headers.set(name, value);
    }
    return new Response(page.body, { status: page.status ?? 200, headers });
  };
  // An error thrown while answering rejects the request, as a network failure does.
  const fetchImpl = vi.fn(
    (input: URL | string) => new Promise<Response>((resolve) => resolve(answer(input)))
  );
  return { fetchImpl, sleep: vi.fn(() => Promise.resolve()) };
}

async function routedResponse(deployed: ReturnType<typeof site>, url: URL) {
  if (url.hostname === "www.holland.vip")
    return new Response(null, { status: 301, headers: { location: LIVE + "/" } });
  const response = await deployed.fetchImpl(url.href.replace(LIVE, URL_));
  if (url.origin === LIVE) response.headers.delete("x-robots-tag");
  return response;
}

const read = (input: { output?: string; status?: string } = {}) =>
  readDeployment({ output: output(), status: status(), manifest: MANIFEST, ...input });

const verify = (deployed = site(), input: { output?: string; status?: string } = {}) =>
  verifyWorker({
    workerUrl: URL_,
    deployment: read(input),
    attempts: 6,
    logger: () => {},
    ...deployed,
  });

const previous = { body: JSON.stringify({ ...MANIFEST, buildId: "previous" }) };
const networkFailure = (): Page => {
  throw new TypeError("fetch failed");
};

describe("readDeployment", () => {
  it("ties the build to the Worker version and deployment, before anything is checked", () => {
    const targets = ["holland.vip (custom domain)"];

    expect(read({ output: output({ targets }) })).toEqual({
      build: MANIFEST,
      worker: {
        name: "holland-vip",
        versionId: VERSION,
        deploymentId: DEPLOYMENT,
        traffic: [{ versionId: VERSION, percentage: 100 }],
        targets,
      },
    });
  });

  it("records nothing about the person who deployed", () => {
    const authored = status(undefined, { author_email: "a@example.com" });

    expect(JSON.stringify(read({ status: authored }))).not.toContain("a@example.com");
  });

  it.each([
    ["no deployment", output().split("\n")[0]],
    ["a deployment without a version", output({ version_id: null })],
  ])("fails when Wrangler recorded %s", (_, recorded) => {
    expect(() => read({ output: recorded })).toThrow("recorded no deployment");
  });
});

describe("pollDeploymentStatus", () => {
  const stale = status([{ version_id: "previous", percentage: 100 }], { id: "old" });
  const split = status([
    { version_id: VERSION, percentage: 90 },
    { version_id: "previous", percentage: 10 },
  ]);

  it("waits for exclusive traffic and stops on the first matching deployment", async () => {
    const sleep = vi.fn(async () => {});
    const readStatus = vi
      .fn()
      .mockReturnValueOnce(stale)
      .mockReturnValueOnce(split)
      .mockReturnValueOnce(status([{ version_id: VERSION, percentage: 50 }]))
      .mockReturnValueOnce(
        status([
          { version_id: VERSION, percentage: 100 },
          { version_id: "old", percentage: 0 },
        ])
      )
      .mockReturnValue(status());
    const observed = await pollDeploymentStatus(output(), readStatus, sleep);
    expect(readStatus).toHaveBeenCalledTimes(5);
    expect(sleep.mock.calls).toEqual([[5000], [5000], [5000], [5000]]);
    await expect(verify(site(), { status: observed })).resolves.toBe(URL_);
  });

  it("rejects a missing deployment ID without retrying malformed status", async () => {
    const sleep = vi.fn(async () => {});
    const readStatus = vi.fn().mockReturnValue(status(undefined, { id: null }));
    await expect(pollDeploymentStatus(output(), readStatus, sleep)).rejects.toThrow(
      "Wrangler recorded no deployment ID"
    );
    expect(sleep).not.toHaveBeenCalled();
  });

  it("keeps the final wrong deployment for the failure record without probing HTTP", async () => {
    const sleep = vi.fn(async () => {});
    const readStatus = vi.fn().mockReturnValueOnce(split).mockReturnValue(stale);
    const observed = await pollDeploymentStatus(output(), readStatus, sleep);
    expect(readStatus).toHaveBeenCalledTimes(6);
    expect(sleep).toHaveBeenCalledTimes(5);
    expect(read({ status: observed }).worker.deploymentId).toBe("old");
    const deployed = site();
    await expect(verify(deployed, { status: observed })).rejects.toThrow(
      "does not send all traffic"
    );
    expect(deployed.fetchImpl).not.toHaveBeenCalled();
  });
});

describe("verifyWorker", () => {
  it("accepts a build that settles on the last attempt", async () => {
    let polls = 0;
    const settling = site({ "/build.json": () => (++polls <= 3 ? previous : {}) });

    expect(await verify(settling)).toBe(URL_);
    expect(polls).toBe(6);
  });

  it("returns the address of a verified deployment", async () => {
    expect(await verify()).toBe(URL_);
  });

  it("waits while nothing yet, or the previous build, answers", async () => {
    const answers = [networkFailure, () => previous];
    const deployed = site({ "/build.json": () => answers.shift()?.() ?? {} });

    await expect(verify(deployed)).resolves.toBe(URL_);
    expect(deployed.sleep).toHaveBeenCalledTimes(4);
  });

  it.each([
    ["the previous build answers", () => previous],
    ["a request fails", networkFailure],
  ])("starts counting again when %s between right answers", async (_, interruption) => {
    const right = () => ({});
    const answers = [right, right, interruption, right, right];

    await expect(
      verify(site({ "/build.json": () => answers.shift()?.() ?? previous }))
    ).rejects.toThrow("does not serve build");
  });

  it.each([
    ["commit", { ...MANIFEST, commit: "b".repeat(40) }],
    ["build of the same commit", { ...MANIFEST, buildId: "another" }],
    ["run attempt", { ...MANIFEST, run: { ...MANIFEST.run, attempt: 2 } }],
    ["site", { ...MANIFEST, site: "caitlyn-holland-vip" }],
  ])("fails when another %s keeps answering", async (_, served) => {
    await expect(verify(site({ "/build.json": { body: JSON.stringify(served) } }))).rejects.toThrow(
      `${URL_} does not serve build ${MANIFEST.buildId}`
    );
  });

  it.each([
    ["is missing", { status: 404 }],
    ["is not a manifest", { body: "<h1>Page Not Found</h1>" }],
  ])("fails when the served manifest %s", async (_, page) => {
    await expect(verify(site({ "/build.json": page }))).rejects.toThrow("does not serve build");
  });

  it("fails when the manifest is only reached through a redirect", async () => {
    const { fetchImpl, sleep } = site();
    const redirecting = (input: URL | string, init?: RequestInit) =>
      new URL(input).pathname === "/build.json" && init?.redirect === "manual"
        ? Promise.resolve(new Response(null, { status: 302, headers: { location: "/other.json" } }))
        : fetchImpl(input);

    await expect(verify({ fetchImpl: vi.fn(redirecting), sleep })).rejects.toThrow(
      "does not serve build"
    );
  });

  it("fails when the live site serves the build too", async () => {
    // Wrangler reports the targets its own config names, never a domain attached in the dashboard.
    await expect(verify(site({}, { body: JSON.stringify(MANIFEST) }))).rejects.toThrow(
      `${LIVE} must not serve this build`
    );
  });

  it("requires the configured Worker address before making requests", async () => {
    const deployed = site();
    await expect(
      verify(deployed, { output: output({ targets: ["https://holland-vip.other.workers.dev"] }) })
    ).rejects.toThrow("WORKER_URL");
    expect(deployed.fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects a failed Worker refresh response carrying live data before cutover", async () => {
    const manifest = { ...MANIFEST, refresh: true };
    const deployment = readDeployment({ output: output(), status: status(), manifest });
    const check = (status: number, source = "live") => {
      const body = PAGES["/"].body + `<main data-github-data-source="${source}"></main>`;
      // Smoke succeeds, then the freshness request and its retries see the new status.
      let requests = 0;
      const deployed = site({
        "/build.json": { body: JSON.stringify(manifest) },
        "/": () => ({ body, status: ++requests === 1 ? 200 : status }),
      });
      return verifyWorker({ deployment, workerUrl: URL_, ...deployed, logger: () => {} });
    };
    await expect(check(200)).resolves.toBe(URL_);
    await expect(check(200, "fallback")).rejects.toThrow("did not report live GitHub data");
    await expect(check(503)).rejects.toThrow(`${URL_} refresh homepage returned HTTP 503`);
  });

  it("requires live data on both refresh hosts even with matching manifests", async () => {
    const manifest = { ...MANIFEST, refresh: true };
    const deployment = readDeployment({
      output: output({ targets: [URL_, "holland.vip (custom domain)"] }),
      status: status(),
      manifest,
    });
    const deployed = site({ "/build.json": { body: JSON.stringify(manifest) } });
    const check = (stale?: string) =>
      verifyWorker({
        deployment,
        workerUrl: URL_,
        logger: () => {},
        sleep: deployed.sleep,
        fetchImpl: async (input) => {
          const url = new URL(input);
          const response = await routedResponse(deployed, url);
          if (!response.ok || url.pathname !== "/") return response;
          const source = url.origin === stale ? "fallback" : "live";
          return new Response(
            `${await response.text()}<main data-github-data-source="${source}"></main>`,
            { headers: response.headers }
          );
        },
      });
    await expect(check()).resolves.toBe(URL_);
    for (const origin of [URL_, LIVE])
      await expect(check(origin)).rejects.toThrow(`${origin} did not report live GitHub data`);
  });

  it("checks both identities before smoke and verifies the routed domain", async () => {
    const input = { output: output({ targets: [URL_, "holland.vip (custom domain)"] }) };
    const wrong = site({}, previous);
    await expect(verify(wrong, input)).rejects.toThrow("does not serve build");
    expect(
      wrong.fetchImpl.mock.calls.every(([url]) => new URL(url).pathname === "/build.json")
    ).toBe(true);
    const deployed = site();
    const routed = vi.fn((input: URL | string) => routedResponse(deployed, new URL(input)));
    await expect(verify({ ...deployed, fetchImpl: routed }, input)).resolves.toBe(URL_);
    expect(routed.mock.calls.some(([url]) => new URL(url).href === LIVE + "/robots.txt")).toBe(
      true
    );
  });

  it("passes when the live site has a build of its own", async () => {
    await expect(verify(site({}, previous))).resolves.toBe(URL_);
  });

  it("rides out one failed request while checking search and analytics", async () => {
    let visits = 0;
    // The smoke check makes the first visit.
    const flaky = site({ "/": () => (++visits === 2 ? { status: 503 } : {}) });

    await expect(verify(flaky)).resolves.toBe(URL_);
    expect(visits).toBe(3);
  });

  it.each(["/", MISSING])("fails when search may index %s", async (path) => {
    await expect(verify(site({ [path]: { headers: { "x-robots-tag": null } } }))).rejects.toThrow(
      `${path} must answer noindex`
    );
  });

  it("does not take a rule for one crawler for noindex", async () => {
    const headers = { "x-robots-tag": "otherbot: noindex" };
    await expect(verify(site({ "/": { headers } }))).rejects.toThrow("/ must answer noindex");
  });

  it.each(["/", MISSING])("fails when %s loads production analytics", async (path) => {
    const usual = (PAGES[path] ?? NOT_FOUND).body;
    const body = `${usual}<script src="https://static.cloudflareinsights.com/beacon.min.js">`;

    await expect(verify(site({ [path]: { body } }))).rejects.toThrow(
      `${path} must not load production analytics`
    );
  });

  it("fails when the production smoke check does", async () => {
    const weakened = site({ "/": { headers: { "x-frame-options": "ALLOWALL" } } });

    await expect(verify(weakened)).rejects.toThrow("x-frame-options did not contain SAMEORIGIN");
  });

  it.each([
    ["another domain", [URL_, "different.vip (custom domain)"]],
    ["only the custom domain", ["holland.vip (custom domain)"]],
    ["a host that only starts like workers.dev", [`${URL_}.example.com`]],
    ["nothing", []],
  ])("fails when the deploy reached %s", async (_, targets) => {
    const deployed = site();

    await expect(verify(deployed, { output: output({ targets }) })).rejects.toThrow(
      "only on workers.dev"
    );
    expect(deployed.fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ["another version", [{ version_id: "another", percentage: 100 }]],
    ["part of the traffic", [{ version_id: VERSION, percentage: 50 }]],
    [
      "this version beside an idle one",
      [
        { version_id: VERSION, percentage: 100 },
        { version_id: "another", percentage: 0 },
      ],
    ],
  ])("fails when the active deployment is %s", async (_, versions) => {
    await expect(verify(site(), { status: status(versions) })).rejects.toThrow(
      `does not send all traffic to version ${VERSION}`
    );
  });
});
