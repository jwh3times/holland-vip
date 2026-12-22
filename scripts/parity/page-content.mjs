import { JSDOM } from "jsdom";

const EMAIL_LINK = "/cdn-cgi/l/email-protection#";

/** Decode Cloudflare Email Obfuscation: hex bytes, each XORed with the first. */
function decodeEmail(hex) {
  const [key, ...bytes] = Buffer.from(hex, "hex");
  return Buffer.from(bytes.map((byte) => byte ^ key)).toString("utf8");
}

function visibleText(document, dynamicText) {
  const parts = [];
  const walker = document.createTreeWalker(document.body, 4 /* NodeFilter.SHOW_TEXT */);
  while (walker.nextNode()) parts.push(walker.currentNode.nodeValue);
  let text = parts.join(" ").replace(/\s+/g, " ").trim();
  for (const { name, pattern } of dynamicText) {
    text = text.replace(new RegExp(pattern, "g"), `[${name}]`);
  }
  return text;
}

function readMetadata(document) {
  const meta = {};
  for (const element of document.querySelectorAll("meta[name], meta[property]")) {
    const name = element.getAttribute("name") ?? element.getAttribute("property");
    const media = element.getAttribute("media");
    meta[media ? `${name} ${media}` : name] = element.getAttribute("content");
  }
  return {
    lang: document.documentElement.getAttribute("lang"),
    title: document.title,
    canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null,
    manifest: document.querySelector('link[rel="manifest"]')?.getAttribute("href") ?? null,
    meta,
    icons: [...document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')].map(
      (link) => ({
        rel: link.getAttribute("rel"),
        href: link.getAttribute("href"),
        ...(link.hasAttribute("sizes") && { sizes: link.getAttribute("sizes") }),
        ...(link.hasAttribute("type") && { type: link.getAttribute("type") }),
      })
    ),
    structuredData: [...document.querySelectorAll('script[type="application/ld+json"]')].map(
      (script) => JSON.parse(script.textContent)
    ),
  };
}

/**
 * Reads what a visitor or crawler sees in one page. Cloudflare rewrites the HTML only on the live
 * custom domain, so its edits are recorded under `edge` and undone before the links and text are
 * read: the same build then reads the same on every target.
 */
export function readPage(html, { dynamicText = [] } = {}) {
  const dom = new JSDOM(html);
  const { document } = dom.window;
  try {
    const obfuscated = document.querySelectorAll(`a[href^="${EMAIL_LINK}"], .__cf_email__`);
    const edge = {
      analyticsBeacons: document.querySelectorAll(
        'script[src^="https://static.cloudflareinsights.com/"]'
      ).length,
      emailObfuscation: obfuscated.length > 0,
      scriptDetection: html.includes("/cdn-cgi/challenge-platform/"),
    };
    for (const element of obfuscated) {
      const href = element.getAttribute("href");
      if (href) element.setAttribute("href", `mailto:${decodeEmail(href.split("#")[1])}`);
      const encoded = element.getAttribute("data-cfemail");
      if (encoded) element.textContent = decodeEmail(encoded);
    }
    const metadata = readMetadata(document);
    // Next.js puts its per-build ID in the inline flight payload, where its quotes are escaped.
    const buildId = /\\?"b\\?":\\?"([\w-]+)\\?"/.exec(html)?.[1] ?? null;
    const links = [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href"));
    for (const element of document.querySelectorAll("script, style, noscript, template")) {
      element.remove();
    }
    return { buildId, metadata, links, text: visibleText(document, dynamicText), edge };
  } finally {
    dom.window.close();
  }
}
