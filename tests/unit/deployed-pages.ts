import { readFileSync } from "node:fs";

export type Page = { status?: number; body?: string; headers?: Record<string, string | null> };

/** Every header public/_headers declares; both of its rules match a workers.dev address. */
export const declaredHeaders = readFileSync("public/_headers", "utf8")
  .split(/\r?\n/)
  .flatMap((line): Array<[string, string]> => {
    const [, name, value] = /^\s+([\w-]+):\s*(.+)$/.exec(line) ?? [];
    return name && value ? [[name, value]] : [];
  });

/** What a healthy deployment answers on each path the production smoke check asks for. */
export const PAGES: Record<string, Page> = {
  "/": { body: "<title>Jerry Holland</title>", headers: { "content-type": "text/html" } },
  "/robots.txt": {
    body: "Sitemap: https://holland.vip/sitemap.xml",
    headers: { "content-type": "text/plain" },
  },
  "/sitemap.xml": {
    body: "<urlset><url><loc>https://holland.vip/</loc></url></urlset>",
    headers: { "content-type": "application/xml" },
  },
  "/manifest.json": {
    body: JSON.stringify({ name: "Jerry Holland | Senior Software Engineer" }),
    headers: { "content-type": "application/json" },
  },
  "/og-image.png": { body: "png", headers: { "content-type": "image/png" } },
  "/.well-known/security.txt": {
    body: [
      "Contact: mailto:jerry@holland.vip",
      "Expires: 2099-08-31T23:59:59Z",
      "Canonical: https://holland.vip/.well-known/security.txt",
      "Policy: https://github.com/jwh3times/holland-vip/security/policy",
    ].join("\n"),
    headers: { "content-type": "text/plain" },
  },
};

export const NOT_FOUND: Page = { status: 404, body: "<h1>Page Not Found</h1>" };
