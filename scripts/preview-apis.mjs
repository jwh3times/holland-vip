import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { fetchWithRetry } from "./check-production-smoke.mjs";

/**
 * @typedef {(url: URL, options: RequestInit) => Promise<Response>} FetchRequest
 * @typedef {(milliseconds: number) => Promise<unknown>} Sleep
 * @typedef {{ method?: string, body?: unknown, allow?: number[] }} ApiOptions `allow` lists the
 *   error statuses the caller handles; they resolve to null.
 * @typedef {(path: string, options?: ApiOptions) => Promise<any>} Api
 */

/** The Worker that holds nothing but pull request previews. */
export const PREVIEW_WORKER = "holland-vip-preview";
/** What its credentials must never reach: both sites' production, which share the account. */
export const PRODUCTION_WORKERS = ["holland-vip", "caitlyn-holland-vip"];

/** @param {string} name */
export const workerPath = (name) => `/workers/workers/${name}`;

/** @param {number} pr */
export const previewName = (pr) => `pr-${pr}`;

export class PreviewApiError extends Error {
  constructor(method, path, status) {
    super(`${method} ${path} answered HTTP ${status}`);
    this.status = status;
  }
}

/**
 * @param {{ base: string, headers: Record<string, string>, fetchImpl: FetchRequest, sleep: Sleep }} options
 * @returns {Api}
 */
function jsonApi({ base, headers, fetchImpl, sleep }) {
  return async (path, { method = "GET", body, allow = [] } = {}) => {
    const options = {
      method,
      headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    };
    const response = await fetchWithRetry(
      (url, init) => fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) }),
      new URL(base + path),
      options,
      // Repeating a POST could leave a second comment. The other methods end up the same.
      method === "POST" ? 1 : 3,
      () => sleep(1_000)
    );
    if (allow.includes(response.status)) return null;
    // The path alone: the base holds the Cloudflare account.
    if (!response.ok) throw new PreviewApiError(method, path, response.status);
    return response.status === 204 ? null : response.json();
  };
}

/**
 * Reads a paged list to its end.
 * @param {(paging: string) => Promise<any[]>} readPage
 * @returns {Promise<any[]>}
 */
export async function readPages(readPage) {
  const items = [];
  for (let page = 1; ; page++) {
    const next = await readPage(`per_page=100&page=${page}`);
    items.push(...next);
    if (next.length < 100) return items;
  }
}

/**
 * GitHub's API below this repository.
 * @param {{ repository: string, token: string, fetchImpl?: FetchRequest, sleep?: Sleep }} options
 */
export function githubApi({ repository, token, fetchImpl = fetch, sleep = delay }) {
  assert(/^[\w.-]+\/[\w.-]+$/.test(repository ?? ""), "GITHUB_REPOSITORY must name the repository");
  assert(token, "GH_TOKEN is required");
  return jsonApi({
    base: `https://api.github.com/repos/${repository}`,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    fetchImpl,
    sleep,
  });
}

/**
 * Cloudflare's API below the account.
 * @param {{ accountId: string, token: string, fetchImpl?: FetchRequest, sleep?: Sleep }} options
 */
export function cloudflareApi({ accountId, token, fetchImpl = fetch, sleep = delay }) {
  assert(accountId, "CLOUDFLARE_ACCOUNT_ID is required");
  assert(
    token,
    "CLOUDFLARE_API_TOKEN is required; workflows fill it from the secret CLOUDFLARE_WORKERS_API_TOKEN"
  );
  return jsonApi({
    base: `https://api.cloudflare.com/client/v4/accounts/${accountId}`,
    headers: { Authorization: `Bearer ${token}` },
    fetchImpl,
    sleep,
  });
}
