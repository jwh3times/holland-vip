// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { cloudflareApi, githubApi } from "@/scripts/preview-apis.mjs";
import { asyncMock } from "./async-mock";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const sleep = vi.fn(async () => {});

const answering = (...statuses: number[]) =>
  asyncMock((_url: URL, _options: RequestInit) => {
    const status = statuses.shift() ?? 200;
    return new Response(status === 204 ? null : JSON.stringify({ status }), { status });
  });
const cloudflare = (fetchImpl: ReturnType<typeof answering>) =>
  cloudflareApi({ accountId: ACCOUNT, token: "token", fetchImpl, sleep });
const github = (fetchImpl: ReturnType<typeof answering>) =>
  githubApi({ repository: "jwh3times/holland-vip", token: "token", fetchImpl, sleep });

describe("the APIs behind previews", () => {
  it("asks Cloudflare about this account, with the token", async () => {
    const fetchImpl = answering(200);
    expect(await cloudflare(fetchImpl)("/workers/workers/a-worker")).toEqual({ status: 200 });
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url.href).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/workers/a-worker`
    );
    expect(new Headers(options.headers).get("authorization")).toBe("Bearer token");
  });

  it("asks GitHub about this repository", async () => {
    const fetchImpl = answering(200);
    await github(fetchImpl)("/pulls/12");
    expect(fetchImpl.mock.calls[0][0].href).toBe(
      "https://api.github.com/repos/jwh3times/holland-vip/pulls/12"
    );
  });

  it.each(["POST", "PATCH"])("sends what a %s is given, as JSON", async (method) => {
    const fetchImpl = answering(200);
    await github(fetchImpl)("/issues/12/comments", { method, body: { body: "Hello" } });
    const [, options] = fetchImpl.mock.calls[0];
    expect(options).toMatchObject({ method, body: '{"body":"Hello"}' });
    expect(new Headers(options.headers).get("content-type")).toBe("application/json");
  });

  it("names the request that failed without naming the account", async () => {
    const failure = cloudflare(answering(403))("/a-worker");
    await expect(failure).rejects.toThrow("GET /a-worker answered HTTP 403");
    await expect(failure).rejects.not.toThrow(ACCOUNT);
  });

  it("hands over only the refusals the caller expects", async () => {
    await expect(cloudflare(answering(404))("/a", { allow: [404] })).resolves.toBeNull();
    await expect(cloudflare(answering(403))("/a", { allow: [404] })).rejects.toThrow("HTTP 403");
  });

  it("asks again after an outage, but never posts a comment twice", async () => {
    await expect(github(answering(502, 200))("/pulls/12")).resolves.toEqual({ status: 200 });
    await expect(cloudflare(answering(502, 204))("/a", { method: "DELETE" })).resolves.toBeNull();
    await expect(
      github(answering(502, 200))("/issues/comments/1", {
        method: "PATCH",
        body: { body: "Hello" },
      })
    ).resolves.toEqual({ status: 200 });
    const posting = answering(502, 200);
    await expect(
      github(posting)("/issues/12/comments", { method: "POST", body: { body: "Hello" } })
    ).rejects.toThrow("HTTP 502");
    expect(posting).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["GITHUB_REPOSITORY", () => githubApi({ repository: "", token: "token" })],
    ["GITHUB_REPOSITORY", () => githubApi({ repository: "a/b/../c", token: "token" })],
    ["GH_TOKEN", () => githubApi({ repository: "a/b", token: "" })],
    ["CLOUDFLARE_ACCOUNT_ID", () => cloudflareApi({ accountId: "", token: "token" })],
    ["CLOUDFLARE_API_TOKEN", () => cloudflareApi({ accountId: ACCOUNT, token: "" })],
  ])("does not start without a usable %s", (name, start) => {
    expect(start).toThrow(name);
  });
});
