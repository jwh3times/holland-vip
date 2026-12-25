import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, relative } from "node:path";

const MIME = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/vnd.microsoft.icon",
  ".js": "application/javascript",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".xml": "application/xml",
};

/**
 * The headers a `_headers` file declares under `/*`, the only path rule either site uses. A rule for
 * a named host, such as the `workers.dev` one, never applies to an export served here.
 */
function parseHeadersFile(text) {
  const headers = {};
  let rule;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    if (/^\S/.test(line)) {
      rule = line.trim();
      if (rule !== "/*" && !rule.startsWith("https://")) {
        throw new Error(`Unsupported _headers rule: ${rule}`);
      }
      continue;
    }
    if (!rule) throw new Error(`_headers entry outside a rule: ${line.trim()}`);
    if (rule !== "/*") continue;
    const separator = line.indexOf(":");
    headers[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim();
  }
  return headers;
}

/**
 * The path a file is served at. Next.js joins a payload's route segments with dots, but a Windows
 * build writes them as folders, so `__next.a/b.txt` is served as `__next.a.b.txt`.
 */
function hostedPath(file) {
  const [, folder, payload] = /^(.*\/)?(__next\..*)$/.exec(file) ?? [];
  return payload ? `/${folder ?? ""}${payload.replaceAll("/", ".")}` : `/${file}`;
}

/**
 * Serves a static export on a free loopback port with the Pages routing both sites rely on:
 * `_headers` on every response, a 308 from `.html`, `/index` and trailing-slash variants to the
 * clean URL, and `404.html` with a real 404. It has no edge cache, compression or injection, so
 * the comparison treats those as checks only a hosted target can answer.
 */
export async function serveExport(root) {
  const files = new Map();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(hostedPath(relative(root, path).replaceAll("\\", "/")), await readFile(path));
  }
  if (!files.has("/index.html") || !files.has("/404.html")) {
    throw new Error(`${root} is not a static export: index.html and 404.html are required`);
  }
  const headers = parseHeadersFile(files.get("/_headers")?.toString("utf8") ?? "");
  files.delete("/_headers");
  // It declares the redirects cleanUrl() gives below.
  files.delete("/_redirects");

  /** The clean URL a path redirects to, or undefined when it is already clean. */
  const cleanUrl = (path) => {
    const bare = path.replace(/\/$/, "").replace(/\.html$/, "");
    const clean = bare.replace(/\/index$/, "") || "/";
    if (clean === path) return undefined;
    return files.has(clean === "/" ? "/index.html" : `${clean}.html`) ? clean : undefined;
  };

  const server = createServer((request, response) => {
    const { pathname, search } = new URL(request.url, "http://localhost");
    const clean = cleanUrl(pathname);
    if (clean) {
      response.writeHead(308, { ...headers, location: `${clean}${search}` }).end();
      return;
    }
    const file = pathname === "/" ? "/index.html" : pathname;
    const found = [file, `${file}.html`].find((candidate) => files.has(candidate));
    const served = found ?? "/404.html";
    response
      .writeHead(found ? 200 : 404, {
        ...headers,
        "content-type": MIME[extname(served)] ?? "application/octet-stream",
        "cache-control": found ? "public, max-age=0, must-revalidate" : "no-store",
      })
      .end(files.get(served));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Export server has no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}
