// @vitest-environment node
import { describe, expect, it } from "vitest";
import { previewReport, removedReport, writeComment } from "@/scripts/preview-comment.mjs";
import { asyncMock } from "./async-mock";

const STABLE = "https://pr-12-holland-vip-preview.example.workers.dev";
const FIXED = "https://1799a6ff-holland-vip-preview.example.workers.dev";
const HEAD = "a".repeat(40);
const MERGE = "c".repeat(40);
const RUN_URL = "https://github.com/jwh3times/holland-vip/actions/runs/99";
const SOURCE = { pr: 12, headSha: HEAD, runId: "7012345678", runAttempt: 1 };
const RECORD = {
  source: SOURCE,
  build: {
    site: "holland-vip",
    commit: MERGE,
    buildId: "0b0f5c1e-6d0e-4a52-9f6e-0d8f6f1f2a11",
    builtAt: "2026-12-26T18:00:00.000Z",
    run: { id: "7012345678", attempt: 1 },
  },
  preview: {
    worker: "holland-vip-preview",
    name: "pr-12",
    previewId: "fa5e0fed124d4ef48d2e336f8274608e",
    deploymentId: "1799a6ff-4739-4b46-a984-ab561a8e6613",
    stableUrls: [STABLE],
    fixedUrls: [FIXED],
  },
};

type Comment = { id: number; body: string; user: { login: string } };

/** A pull request's comments, kept as GitHub would keep them. */
function pullRequest(comments: Comment[] = []) {
  const github = asyncMock(
    (path: string, { method = "GET", body }: { method?: string; body?: unknown } = {}) => {
      const text = (body as { body: string } | undefined)?.body ?? "";
      if (method === "POST" && path === "/issues/12/comments") {
        comments.push({
          id: 1000 + comments.length,
          body: text,
          user: { login: "github-actions[bot]" },
        });
        return null;
      }
      if (method === "PATCH") {
        const id = Number(/^\/issues\/comments\/(\d+)$/.exec(path)?.[1]);
        comments.find((comment) => comment.id === id)!.body = text;
        return null;
      }
      const query = /^\/issues\/12\/comments\?per_page=100&page=(\d+)$/.exec(path);
      if (method !== "GET" || !query) throw new Error(`Unexpected request: ${method} ${path}`);
      const start = (Number(query[1]) - 1) * 100;
      return structuredClone(comments.slice(start, start + 100));
    }
  );
  return { github, comments };
}

const other = (id: number, login = "jwh3times", body = "Looks good") => ({
  id,
  body,
  user: { login },
});

describe("the preview report", () => {
  it("gives a verified preview's addresses, tested commit and result", () => {
    const body = previewReport({
      source: SOURCE,
      record: { ...RECORD, verified: true },
      runUrl: RUN_URL,
    });
    expect(body).toContain("Verified");
    expect(body).not.toContain("failed");
    for (const fact of [STABLE, FIXED, HEAD, MERGE, RUN_URL]) expect(body).toContain(fact);
  });

  it("does not pass off a preview that failed verification as verified", () => {
    const body = previewReport({
      source: SOURCE,
      record: { ...RECORD, verified: false },
      runUrl: RUN_URL,
    });
    expect(body).toContain("Verification failed");
    expect(body).not.toContain("Verified");
    for (const fact of [STABLE, FIXED, HEAD, RUN_URL]) expect(body).toContain(fact);
  });

  it("says when a commit was never published", () => {
    const body = previewReport({ source: SOURCE, record: null, runUrl: RUN_URL });
    expect(body).toContain("Not published");
    expect(body).toContain(HEAD);
    expect(body).toContain(RUN_URL);
    expect(body).not.toContain("workers.dev");
  });
});

describe("the preview comment", () => {
  const report = (verified: boolean) =>
    previewReport({ source: SOURCE, record: { ...RECORD, verified }, runUrl: RUN_URL });
  const unpublished = (headSha: string) => (previous: string) =>
    previewReport({ source: { ...SOURCE, headSha }, record: null, runUrl: RUN_URL, previous });

  it("keeps the last preview's links while later commits are not published", async () => {
    const { github, comments } = pullRequest();
    await writeComment({ github, pr: 12, report: () => report(true) });
    await writeComment({ github, pr: 12, report: unpublished("d".repeat(40)) });
    await writeComment({ github, pr: 12, report: unpublished("e".repeat(40)) });
    const { body } = comments[0];
    expect(body).toContain(`Not published: ${"e".repeat(40)}`);
    expect(body).not.toContain("d".repeat(40));
    for (const fact of ["Last published preview", HEAD, STABLE]) {
      expect(body.split(fact), fact).toHaveLength(2);
    }
  });

  it("does not bring back the links of a removed preview", async () => {
    const { github, comments } = pullRequest();
    await writeComment({ github, pr: 12, report: () => report(true) });
    await writeComment({ github, pr: 12, report: removedReport, create: false });
    await writeComment({ github, pr: 12, report: unpublished(HEAD) });
    expect(comments[0].body).toContain("Not published");
    expect(comments[0].body).not.toContain("Last published preview");
  });

  it("is updated by the next push instead of repeated", async () => {
    const { github, comments } = pullRequest([other(1)]);
    await writeComment({ github, pr: 12, report: () => report(false) });
    await writeComment({ github, pr: 12, report: () => report(true) });
    expect(comments).toHaveLength(2);
    expect(comments[1].body).toBe(report(true));
  });

  it("is found beyond the first hundred comments", async () => {
    const talk = Array.from({ length: 100 }, (_, index) => other(index + 1));
    const { github, comments } = pullRequest([
      ...talk,
      other(500, "github-actions[bot]", report(false)),
    ]);
    await writeComment({ github, pr: 12, report: () => report(true) });
    expect(comments).toHaveLength(101);
    expect(comments[100].body).toBe(report(true));
  });

  it("leaves a person's copy of it, and the bot's other comments, alone", async () => {
    const { github, comments } = pullRequest([
      other(1, "someone", report(true)),
      other(2, "github-actions[bot]", "Coverage: 95%"),
    ]);
    await writeComment({ github, pr: 12, report: () => report(false) });
    expect(comments).toHaveLength(3);
    expect(comments[0].body).toBe(report(true));
    expect(comments[1].body).toBe("Coverage: 95%");
  });

  it("drops its links once the preview is removed", async () => {
    const { github, comments } = pullRequest();
    await writeComment({ github, pr: 12, report: () => report(true) });
    await writeComment({ github, pr: 12, report: removedReport, create: false });
    expect(comments).toHaveLength(1);
    expect(comments[0].body).toContain("removed");
    expect(comments[0].body).not.toContain("workers.dev");
  });

  it("is not started by a removal", async () => {
    const { github, comments } = pullRequest([other(1)]);
    await writeComment({ github, pr: 12, report: removedReport, create: false });
    expect(comments).toHaveLength(1);
  });
});
