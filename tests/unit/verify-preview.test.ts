// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { plainRequest } from "@/scripts/plain-request.mjs";
import { cloudflareApi } from "@/scripts/preview-apis.mjs";
import { checkAuthority, readPreview, verifyPreview } from "@/scripts/verify-preview.mjs";
import { asyncMock } from "./async-mock";
import { declaredHeaders, NOT_FOUND, PAGES as SITE, type Page } from "./deployed-pages";

// Stands in for the network, which only a test that leaves fetchImpl out would reach.
vi.mock("@/scripts/plain-request.mjs", () => ({ plainRequest: vi.fn() }));

const STABLE = "https://pr-12-holland-vip-preview.example.workers.dev";
const FIXED = "https://1799a6ff-holland-vip-preview.example.workers.dev";
const DEPLOYMENT = "1799a6ff-4739-4b46-a984-ab561a8e6613";
const PREVIEW_ID = "fa5e0fed124d4ef48d2e336f8274608e";
const PREVIEW = "/workers/workers/holland-vip-preview";
const PRODUCTION = "/workers/workers/holland-vip";
const OTHER_PRODUCTION = "/workers/workers/caitlyn-holland-vip";
const PAGES = "/pages/projects";
const SOURCE = { pr: 12, headSha: "a".repeat(40), runId: "7012345678", runAttempt: 1 };
const MANIFEST = {
  site: "holland-vip",
  commit: "c".repeat(40),
  buildId: "0b0f5c1e-6d0e-4a52-9f6e-0d8f6f1f2a11",
  builtAt: "2026-12-26T18:00:00.000Z",
  run: { id: "7012345678", attempt: 1 },
};

/** The lines `wrangler preview` writes to WRANGLER_OUTPUT_FILE_PATH. */
const output = (preview: object = {}) =>
  [
    { type: "wrangler-session", version: 1, command_line_args: ["preview"] },
    {
      type: "preview",
      version: 1,
      worker_name: "holland-vip-preview",
      preview_id: PREVIEW_ID,
      preview_name: "pr-12",
      preview_slug: "pr-12",
      preview_urls: [STABLE],
      deployment_id: DEPLOYMENT,
      deployment_urls: [FIXED],
      ...preview,
    },
  ]
    .map((line) => `${JSON.stringify(line)}\n`)
    .join("");

/**
 * Cloudflare's answer for an assets-only preview deployment, as read from a real one: it names its
 * own placeholder script, and leaves `env` and `bindings` out when there are none.
 */
const cloudflare = (change: object = {}) =>
  asyncMock((path: string) => {
    expect(path).toBe(`${PREVIEW}/previews/${PREVIEW_ID}/deployments/${DEPLOYMENT}`);
    return { result: { id: DEPLOYMENT, main_module: "no-op-worker.js", urls: [FIXED], ...change } };
  });

/**
 * Both addresses of a preview, and a live site without a manifest; `pages` is keyed by URL. As on
 * the real ones, Cloudflare's placeholder script answers for a missing page unless a browser is
 * opening it.
 */
function hosts(pages: Record<string, Page> = {}) {
  return asyncMock((input: URL | string, options: RequestInit = {}) => {
    const { origin, pathname } = new URL(input);
    if (origin === "https://holland.vip") return new Response("", { status: 404 });
    expect([STABLE, FIXED]).toContain(origin);
    const usual =
      pathname === "/build.json"
        ? { body: JSON.stringify(MANIFEST) }
        : (SITE[pathname] ?? NOT_FOUND);
    const navigates = new Headers(options.headers).get("sec-fetch-mode") === "navigate";
    if (usual === NOT_FOUND && !navigates) return new Response("Not found", { status: 404 });
    const change = pages[origin + pathname];
    const page = { ...usual, ...change };
    const headers = new Headers(declaredHeaders);
    for (const [name, value] of Object.entries({ ...usual.headers, ...change?.headers })) {
      if (value === null) headers.delete(name);
      else headers.set(name, value);
    }
    return new Response(page.body, { status: page.status ?? 200, headers });
  });
}

const read = (preview: object = {}) =>
  readPreview({ output: output(preview), manifest: MANIFEST, source: SOURCE });
const verify = ({ preview = {}, api = cloudflare(), pages = {} } = {}) =>
  verifyPreview({
    preview: read(preview),
    cloudflare: api,
    fetchImpl: hosts(pages),
    logger: () => {},
    sleep: vi.fn(async () => {}),
    attempts: 4,
  });

describe("preview verification", () => {
  it("waits for the newly published deployment record before checking the hosts", async () => {
    const path = `${PREVIEW}/previews/${PREVIEW_ID}/deployments/${DEPLOYMENT}`;
    const fetchImpl = vi
      .fn<(url: URL) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        Response.json({ result: { id: DEPLOYMENT, main_module: "no-op-worker.js" } })
      );
    const sleep = vi.fn(async (_ms: number) => {});
    await verifyPreview({
      preview: read(),
      cloudflare: cloudflareApi({ accountId: "account", token: "test", fetchImpl }),
      fetchImpl: hosts(),
      sleep,
      logger: () => {},
    });
    expect(fetchImpl.mock.calls.map(([url]) => url.pathname)).toEqual([
      `/client/v4/accounts/account${path}`,
      `/client/v4/accounts/account${path}`,
    ]);
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it("rejects an empty successful response without retrying it as a 404", async () => {
    const fetchImpl = asyncMock(() => new Response(null, { status: 204 }));
    await expect(
      verifyPreview({
        preview: read(),
        cloudflare: cloudflareApi({ accountId: "account", token: "test", fetchImpl }),
        sleep: vi.fn(async () => {}),
      })
    ).rejects.toThrow("missing deployment data");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("bounds missing deployment reads and never waits on denied access", async () => {
    for (const status of [404, 403]) {
      const fetchImpl = asyncMock(() => new Response(null, { status }));
      const sleep = vi.fn(async (_ms: number) => {});
      const pages = hosts();
      await expect(
        verifyPreview({
          preview: read(),
          cloudflare: cloudflareApi({ accountId: "account", token: "test", fetchImpl }),
          fetchImpl: pages,
          sleep,
        })
      ).rejects.toThrow(`HTTP ${status}`);
      expect(fetchImpl).toHaveBeenCalledTimes(status === 404 ? 5 : 1);
      expect(sleep.mock.calls.flat()).toEqual(status === 404 ? [1000, 2000, 4000, 8000] : []);
      expect(pages).not.toHaveBeenCalled();
    }
  });

  it("ties the build and its pull request to the preview, before anything is checked", () => {
    expect(read({ worker_name: "another" })).toEqual({
      source: SOURCE,
      build: MANIFEST,
      preview: {
        worker: "another",
        name: "pr-12",
        previewId: PREVIEW_ID,
        deploymentId: DEPLOYMENT,
        stableUrls: [STABLE],
        fixedUrls: [FIXED],
      },
    });
  });

  it("passes a preview that serves the build at both addresses", async () => {
    await expect(verify()).resolves.toBeUndefined();
  });

  it("asks through plainRequest by default, since fetch replaces the navigation header", async () => {
    vi.stubGlobal(
      "fetch",
      asyncMock(() => new Response("", { status: 500 }))
    );
    vi.mocked(plainRequest).mockImplementation(hosts());
    await expect(
      verifyPreview({
        preview: read(),
        cloudflare: cloudflare(),
        sleep: vi.fn(async () => {}),
        attempts: 4,
        logger: () => {},
      })
    ).resolves.toBeUndefined();
    vi.unstubAllGlobals();
  });

  it.each([STABLE, FIXED])(
    "fails when a missing page of %s lacks the site's policy",
    async (origin) => {
      const headers = { "content-security-policy": null };
      const pages = { [`${origin}/__production-smoke-not-found__`]: { headers } };
      await expect(verify({ pages })).rejects.toThrow("Unknown route is missing security header");
    }
  );

  it.each([
    ["the stable address", STABLE],
    ["the fixed address", FIXED],
  ])("fails when %s serves another build", async (_, origin) => {
    const body = JSON.stringify({ ...MANIFEST, buildId: "another" });
    await expect(verify({ pages: { [`${origin}/build.json`]: { body } } })).rejects.toThrow(
      `${origin} does not serve build`
    );
  });

  it.each([STABLE, FIXED])("fails when search may index %s", async (origin) => {
    const headers = { "x-robots-tag": "all" };
    await expect(verify({ pages: { [`${origin}/`]: { headers } } })).rejects.toThrow("noindex");
  });

  it("accepts noindex from both Cloudflare and the _headers rule", async () => {
    const headers = { "x-robots-tag": "noindex, noindex" };
    await expect(verify({ pages: { [STABLE + "/"]: { headers } } })).resolves.toBeUndefined();
  });

  it.each([STABLE, FIXED])("fails when %s loads production analytics", async (origin) => {
    const body = `Jerry Holland<script src="https://static.cloudflareinsights.com/beacon.min.js">`;
    await expect(verify({ pages: { [`${origin}/`]: { body } } })).rejects.toThrow("analytics");
  });

  it.each([
    ["env", { env: { ARCHIVE: { type: "r2_bucket", bucket_name: "archive" } } }],
    ["bindings", { bindings: [{ name: "ARCHIVE", type: "r2_bucket" }] }],
  ])("fails when Cloudflare reports a binding in %s", async (_, change) => {
    await expect(verify({ api: cloudflare(change) })).rejects.toThrow("bindings: ARCHIVE");
  });

  it.each([
    ["runs a script", { main_module: "worker.js" }],
    ["does not say what it runs", { main_module: undefined }],
  ])("fails when the preview %s", async (_, change) => {
    await expect(verify({ api: cloudflare(change) })).rejects.toThrow("only static files");
  });

  it.each([
    ["the production Worker", { worker_name: "holland-vip" }],
    ["another pull request's preview", { preview_name: "pr-1" }],
  ])("fails before any request when Wrangler published to %s", async (_, preview) => {
    const api = cloudflare();
    await expect(verify({ preview, api })).rejects.toThrow("must be pr-12 on holland-vip-preview");
    expect(api).not.toHaveBeenCalled();
  });

  it.each([
    ["no stable address", { preview_urls: [] }],
    ["no fixed address", { deployment_urls: undefined }],
    ["a custom domain", { preview_urls: [STABLE, "https://pr-12.holland.vip"] }],
    ["only a custom domain", { preview_urls: ["https://pr-12.holland.vip"] }],
    ["one address for both", { deployment_urls: [STABLE] }],
    ["text before an address", { preview_urls: [`see ${STABLE}`] }],
  ])("fails when the preview has %s", async (_, preview) => {
    await expect(verify({ preview })).rejects.toThrow(
      "one stable and one fixed workers.dev address"
    );
  });

  it("fails when Wrangler recorded a preview without its deployment", () => {
    expect(() => read({ deployment_id: undefined })).toThrow("recorded no preview");
  });

  it("fails when Wrangler recorded no preview", () => {
    const [session = ""] = output().split("\n");
    expect(() => readPreview({ output: session, manifest: MANIFEST, source: SOURCE })).toThrow(
      "recorded no preview"
    );
  });
});

describe("preview authority", () => {
  /** What the token may read; Cloudflare's role table lets every role that deploys also read. */
  const token = (change: Record<string, number>, projects = [{ name: "a-site" }]) => {
    const statuses: Record<string, number> = {
      [PREVIEW]: 200,
      [PRODUCTION]: 403,
      [OTHER_PRODUCTION]: 403,
      [PAGES]: 403,
      ...change,
    };
    return asyncMock((path: string, { allow = [] }: { allow?: number[] } = {}) => {
      const status = statuses[path] ?? 500;
      if (allow.includes(status)) return null;
      if (status !== 200) throw new Error(`GET ${path} answered HTTP ${status}`);
      return { result: path === PAGES ? projects : { name: path } };
    });
  };

  it.each([403, 404])("passes when production is refused with %i", async (status) => {
    await expect(checkAuthority(token({ [PRODUCTION]: status }))).resolves.toBeUndefined();
  });

  it("passes when Cloudflare lists no Pages project instead of refusing", async () => {
    await expect(checkAuthority(token({ [PAGES]: 200 }, []))).resolves.toBeUndefined();
  });

  it("fails when the credentials reach the Pages projects that serve the live site", async () => {
    await expect(checkAuthority(token({ [PAGES]: 200 }))).rejects.toThrow(
      "must not reach Cloudflare Pages"
    );
  });

  it.each([
    ["the production Worker", PRODUCTION, "must not reach holland-vip"],
    ["Caitlyn's, in the same account", OTHER_PRODUCTION, "must not reach caitlyn-holland-vip"],
  ])("fails when the credentials reach %s", async (_, path, message) => {
    await expect(checkAuthority(token({ [path]: 200 }))).rejects.toThrow(message);
  });

  it("does not take a missing Pages address for a refusal", async () => {
    await expect(checkAuthority(token({ [PAGES]: 404 }))).rejects.toThrow("HTTP 404");
  });

  it("proves nothing with credentials that reach no Worker at all", async () => {
    await expect(checkAuthority(token({ [PREVIEW]: 403 }))).rejects.toThrow("HTTP 403");
  });

  it.each([PRODUCTION, OTHER_PRODUCTION, PAGES])(
    "does not take an outage of %s for a refusal",
    async (path) => {
      await expect(checkAuthority(token({ [path]: 503 }))).rejects.toThrow("HTTP 503");
    }
  );
});
