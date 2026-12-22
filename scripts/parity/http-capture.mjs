import { createHash } from "node:crypto";
import { readGithubData } from "./github-data.mjs";
import { readPage } from "./page-content.mjs";
import { mapLimited } from "./pool.mjs";

/**
 * @typedef {object} ResponseRecord
 * @property {string} role page, variant, missing, file, payload or asset
 * @property {number} status after any redirects
 * @property {Array<{ status: number, location: string }>} redirects
 * @property {string | null} contentType
 * @property {Record<string, string>} headers every header that is not incidental
 * @property {number} bytes
 * @property {string} sha256 the site's own bytes, without a build date or Cloudflare's part
 * @property {string | null} edgeManaged fingerprint of the part Cloudflare manages
 * @property {boolean} compressed
 * @property {boolean} revalidates whether its ETag earns a 304
 * @property {string | null} edgeCache cf-cache-status, as evidence only
 */

/** Response headers that vary per request or name the serving infrastructure, never the site. */
const INCIDENTAL_HEADERS = new Set([
  "age",
  "alt-svc",
  "cf-cache-status",
  "cf-ray",
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "date",
  "etag",
  "keep-alive",
  "last-modified",
  "location",
  "nel",
  "report-to",
  "server",
  "server-timing",
  "transfer-encoding",
  "vary",
]);

const MAX_REDIRECTS = 5;
const MANAGED_ROBOTS_END = "# END Cloudflare Managed Content";
const ATTEMPTS = 3;
/** Few enough that a capture never floods a host. */
const CONCURRENCY = 8;
const ASSET_REFERENCE = /(?:\/_next\/)?static\/(?:chunks|media)\/[\w./~-]+\.\w+/g;
const RELATIVE_URL = /url\(["']?(\.\.?\/[^"')]+)["']?\)/g;

/** Fetch without following redirects, retrying only a request that never got a response. */
async function request(url, init = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(20_000),
        ...init,
      });
    } catch (error) {
      if (attempt === ATTEMPTS) throw new Error(`${url} did not respond`, { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }
}

/** A redirect target relative to the captured origin, so targets on other hosts compare equal. */
function localLocation(location, base) {
  const target = new URL(location, base);
  return target.origin === new URL(base).origin
    ? `${target.pathname}${target.search}${target.hash}`
    : target.href;
}

const digest = (content) => createHash("sha256").update(content).digest("hex");

/**
 * Fingerprints the site's own bytes. A sitemap's build date changes on every build, and Cloudflare
 * puts its managed crawler rules ahead of robots.txt on the live domain, so the first is dropped
 * and the second is fingerprinted apart.
 */
function fingerprint(body, contentType) {
  if (contentType?.includes("xml")) {
    const undated = body.toString("utf8").replace(/<lastmod>[^<]*<\/lastmod>/g, "<lastmod/>");
    return { sha256: digest(undated), edgeManaged: null };
  }
  const end = body.indexOf(MANAGED_ROBOTS_END);
  if (end === -1) return { sha256: digest(body), edgeManaged: null };
  const managed = body.subarray(0, end + MANAGED_ROBOTS_END.length);
  const own = body.subarray(managed.length).toString("utf8").trimStart();
  return { sha256: digest(own), edgeManaged: digest(managed) };
}

/** Follows redirects by hand, so that every hop is recorded. */
async function follow(address) {
  const redirects = [];
  let url = address;
  let response = await request(url);
  while (response.status >= 300 && response.status < 400 && response.headers.has("location")) {
    const location = response.headers.get("location");
    redirects.push({ status: response.status, location: localLocation(location, url) });
    if (redirects.length > MAX_REDIRECTS)
      throw new Error(`${address.href} redirects more than ${MAX_REDIRECTS} times`);
    await response.body?.cancel();
    url = new URL(location, url);
    response = await request(url);
  }
  return { url, response, redirects };
}

async function captureResponse(origin, path) {
  const { url, response, redirects } = await follow(new URL(path, origin));
  const body = Buffer.from(await response.arrayBuffer());
  const headers = {};
  for (const [name, value] of response.headers) {
    if (!INCIDENTAL_HEADERS.has(name)) headers[name] = value;
  }
  const contentType = response.headers.get("content-type");
  const etag = response.headers.get("etag");
  let revalidates = false;
  if (etag) {
    const conditional = await request(url, { headers: { "if-none-match": etag } });
    await conditional.body?.cancel();
    revalidates = conditional.status === 304;
  }
  return {
    body,
    record: {
      status: response.status,
      redirects,
      contentType,
      headers,
      bytes: body.length,
      ...fingerprint(body, contentType),
      compressed: response.headers.has("content-encoding"),
      revalidates,
      edgeCache: response.headers.get("cf-cache-status"),
    },
  };
}

/** Hashed build output a text body refers to, as root-relative paths. */
function referencedAssets(text, path) {
  const found = [...text.matchAll(ASSET_REFERENCE)].map(([match]) =>
    match.startsWith("/_next/") ? match : `/_next/${match}`
  );
  for (const [, url] of text.matchAll(RELATIVE_URL)) {
    found.push(new URL(url, `http://localhost${path}`).pathname);
  }
  return found;
}

/**
 * Records the externally visible HTTP contract of one deployment of a site.
 *
 * @returns {Promise<{
 *   responses: Record<string, ResponseRecord>,
 *   pages: Record<string, ReturnType<typeof readPage>>,
 *   githubData?: import("./github-data.mjs").GithubData,
 * }>} `pages` holds the content of every HTML answer, error pages included; `githubData` what the
 *   home page was built from, for a site whose profile says it bakes in GitHub data
 */
export async function captureHttp({ url, profile }) {
  const bodies = new Map();
  const records = new Map();
  const capture = (role, paths) =>
    mapLimited(paths, CONCURRENCY, async (path) => {
      const { body, record } = await captureResponse(url, path);
      records.set(path, { role, ...record });
      if (/html|css|javascript/.test(record.contentType ?? "")) {
        bodies.set(path, body.toString("utf8"));
      }
    });

  await capture("page", profile.pages);
  await capture("variant", profile.variants);
  await capture("missing", profile.missing);
  await capture("file", profile.files);
  await capture("payload", profile.payloads ?? []);

  const pages = Object.fromEntries(
    [...records]
      .filter(([, { role }]) => ["page", "variant", "missing"].includes(role))
      .filter(([, { contentType }]) => contentType?.includes("html"))
      .map(([path]) => [path, readPage(bodies.get(path), profile)])
      .sort(([left], [right]) => (left < right ? -1 : 1))
  );

  // Stylesheets name fonts and scripts name lazy chunks, so keep following until nothing is new.
  let sources = profile.pages;
  while (sources.length > 0) {
    const referenced = sources.flatMap((path) => referencedAssets(bodies.get(path) ?? "", path));
    const unseen = [...new Set(referenced)].filter((path) => !records.has(path));
    await capture("asset", unseen);
    sources = unseen;
  }

  const responses = Object.fromEntries(
    [...records].sort(([left], [right]) => (left < right ? -1 : 1))
  );
  return {
    responses,
    pages,
    ...(profile.githubData && { githubData: readGithubData(bodies.get("/") ?? "") }),
  };
}

/**
 * Where the site's other addresses, such as its `www` host, lead a visitor.
 *
 * @returns {Promise<Record<string, {
 *   status: number,
 *   redirects: Array<{ status: number, location: string }>,
 *   destination: string,
 * }>>} `destination` is a path when it is on the captured origin, and a full URL anywhere else
 */
export async function captureAliases(url, aliases) {
  const records = await mapLimited(aliases, CONCURRENCY, async (alias) => {
    const { url: end, response, redirects } = await follow(new URL(alias));
    await response.body?.cancel();
    const destination = localLocation(end, url);
    return [alias, { status: response.status, redirects, destination }];
  });
  return Object.fromEntries(records);
}

/** Where the plain-HTTP origin sends a visitor, or null when it answers over HTTP. */
export async function captureHttpRedirect(url) {
  const response = await request(url.replace(/^https:/, "http:"));
  await response.body?.cancel();
  const location = response.headers.get("location");
  return location ? { status: response.status, location } : null;
}
