// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { previewReport } from "@/scripts/preview-comment.mjs";
import { removeClosedPreview, removeOrphans } from "@/scripts/remove-previews.mjs";
import { asyncMock } from "./async-mock";

const WORKER = "/workers/workers/holland-vip-preview";
const report = (pr: number) =>
  previewReport({
    source: { pr, headSha: "a".repeat(40), runId: "1", runAttempt: 1 },
    record: null,
    runUrl: "https://github.com/jwh3times/holland-vip/actions/runs/99",
  });

/** The previews Cloudflare holds; `stuck` ones answer a deletion with an error. */
function cloudflare(names: string[], stuck: string[] = []) {
  const held = new Set(names);
  const api = asyncMock(
    (path: string, { method = "GET", allow = [] }: { method?: string; allow?: number[] } = {}) => {
      const url = new URL(path, "https://api.example");
      if (method === "DELETE") {
        const name = decodeURIComponent(url.pathname.slice(`${WORKER}/previews/`.length));
        if (stuck.includes(name)) throw new Error(`DELETE ${path} answered HTTP 500`);
        if (held.delete(name)) return { result: null };
        if (allow.includes(404)) return null;
        throw new Error(`DELETE ${path} answered HTTP 404`);
      }
      expect(url.pathname).toBe(`${WORKER}/previews`);
      const size = Number(url.searchParams.get("per_page"));
      const start = (Number(url.searchParams.get("page")) - 1) * size;
      const all = [...held].sort();
      return {
        result: all.slice(start, start + size).map((name) => ({ name })),
        result_info: { total_count: all.length },
      };
    }
  );
  return { api, held };
}

/** Pull requests that are open, and those carrying the preview comment. */
function github(open: number[], commented: number[] = []) {
  const comments = new Map(commented.map((pr) => [pr, report(pr)]));
  const api = asyncMock(
    (path: string, { method = "GET", body }: { method?: string; body?: unknown } = {}) => {
      if (method === "PATCH") {
        const id = Number(path.split("/").at(-1));
        comments.set(id, (body as { body: string }).body);
        return null;
      }
      expect(method).toBe("GET");
      const one = /^\/pulls\/(\d+)$/.exec(path);
      if (one) return { state: open.includes(Number(one[1])) ? "open" : "closed" };
      const thread = /^\/issues\/(\d+)\/comments\?/.exec(path);
      if (thread) {
        const pr = Number(thread[1]);
        const text = comments.get(pr);
        return text ? [{ id: pr, body: text, user: { login: "github-actions[bot]" } }] : [];
      }
      const url = new URL(path, "https://api.example");
      expect(url.pathname).toBe("/pulls");
      expect(url.searchParams.get("state")).toBe("open");
      const start = (Number(url.searchParams.get("page")) - 1) * 100;
      return open.slice(start, start + 100).map((number) => ({ number }));
    }
  );
  return { api, comments };
}

describe("removing a closed pull request's preview", () => {
  it("deletes it and takes the links out of the comment", async () => {
    const [cloud, hub] = [cloudflare(["pr-12", "pr-13"]), github([13], [12])];
    await removeClosedPreview({ cloudflare: cloud.api, github: hub.api, pr: 12 });
    expect([...cloud.held]).toEqual(["pr-13"]);
    expect(hub.comments.get(12)).toContain("removed");
  });

  it("is content when there never was one", async () => {
    const cloud = cloudflare([]);
    await expect(
      removeClosedPreview({ cloudflare: cloud.api, github: github([]).api, pr: 12 })
    ).resolves.toBeUndefined();
  });

  it("keeps the preview of a pull request opened again meanwhile", async () => {
    const [cloud, hub] = [cloudflare(["pr-12"]), github([12], [12])];
    await removeClosedPreview({ cloudflare: cloud.api, github: hub.api, pr: 12 });
    expect([...cloud.held]).toEqual(["pr-12"]);
    expect(hub.comments.get(12)).toBe(report(12));
  });

  it("fails when Cloudflare keeps the preview, and leaves the comment as it was", async () => {
    const [cloud, hub] = [cloudflare(["pr-12"], ["pr-12"]), github([], [12])];
    await expect(
      removeClosedPreview({ cloudflare: cloud.api, github: hub.api, pr: 12 })
    ).rejects.toThrow("HTTP 500");
    expect(hub.comments.get(12)).toBe(report(12));
  });
});

describe("removing orphaned previews", () => {
  it("deletes every preview without an open pull request", async () => {
    const [cloud, hub] = [cloudflare(["pr-1", "pr-2", "pr-12", "feat/try"]), github([2], [1, 2])];
    expect(await removeOrphans({ cloudflare: cloud.api, github: hub.api })).toEqual({
      removed: ["feat/try", "pr-1", "pr-12"],
      failed: [],
    });
    expect([...cloud.held]).toEqual(["pr-2"]);
    expect(hub.comments.get(1)).toContain("removed");
    expect(hub.comments.get(2)).toBe(report(2));
  });

  it("leaves the comment of an open pull request whose number an orphan's name starts with", async () => {
    const [cloud, hub] = [cloudflare(["pr-2", "pr-2-old"]), github([2], [2])];
    expect(await removeOrphans({ cloudflare: cloud.api, github: hub.api })).toEqual({
      removed: ["pr-2-old"],
      failed: [],
    });
    expect(hub.comments.get(2)).toBe(report(2));
  });

  it("carries on past a failure and reports it", async () => {
    const [cloud, hub] = [cloudflare(["pr-1", "pr-2", "pr-3"], ["pr-1"]), github([])];
    expect(await removeOrphans({ cloudflare: cloud.api, github: hub.api })).toEqual({
      removed: ["pr-2", "pr-3"],
      failed: [expect.stringMatching(/^pr-1: .*HTTP 500$/)],
    });
  });

  it("says when a preview is gone but its comment still links to it", async () => {
    const [cloud, hub] = [cloudflare(["pr-1"]), github([], [1])];
    const locked = asyncMock((path: string, options: { method?: string; body?: unknown } = {}) => {
      if (options.method === "PATCH") throw new Error("PATCH answered HTTP 403");
      return hub.api(path, options);
    });
    expect(await removeOrphans({ cloudflare: cloud.api, github: locked })).toEqual({
      removed: ["pr-1"],
      failed: ["pr-1: its comment still links to the removed preview: PATCH answered HTTP 403"],
    });
    expect(cloud.held.size).toBe(0);
  });

  it("reads every page of previews and pull requests before deleting", async () => {
    const numbers = Array.from({ length: 150 }, (_, index) => index + 1);
    const cloud = cloudflare([...numbers.map((number) => `pr-${number}`), "pr-999"]);
    expect(await removeOrphans({ cloudflare: cloud.api, github: github(numbers).api })).toEqual({
      removed: ["pr-999"],
      failed: [],
    });
    expect(cloud.held.size).toBe(150);
  });

  it("lists the previews first, so one published meanwhile is not taken for an orphan", async () => {
    const cloud = cloudflare(["pr-1"]);
    const open: number[] = [];
    const hub = github(open);
    const listing = vi.fn(async (...call: Parameters<typeof cloud.api>) => {
      const answer = await cloud.api(...call);
      // Pull request 1 opens and is previewed while the previews are being listed.
      if (!open.includes(1)) open.push(1);
      return answer;
    });
    expect(await removeOrphans({ cloudflare: listing, github: hub.api })).toEqual({
      removed: [],
      failed: [],
    });
  });
});
