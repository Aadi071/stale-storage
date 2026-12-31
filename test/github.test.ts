import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import { cli, cleanUp, folder, serve, snapshot, stored } from "./fixture.js";

afterAll(cleanUp);

interface Comment {
  id: number;
  body: string;
  user: { type: string };
  author_association: string;
}

/** The part of GitHub's API that is used. A fork gets a token that can read but not write. */
async function github({ fork = false, comments = [] as Comment[] } = {}) {
  const asked: string[] = [];
  const url = await serve((given, { method }, sent) => {
    const path = given.split("?")[0]!;
    asked.push(`${method} ${path}`);
    if (method === "GET") return { json: comments };
    if (fork) return { status: 403, json: { message: "Resource not accessible by integration" } };
    const { body } = JSON.parse(sent) as { body: string };
    if (method === "POST") {
      comments.push({ id: comments.length + 1, body, user: { type: "Bot" }, author_association: "NONE" });
      return { status: 201, json: comments.at(-1) };
    }
    const comment = comments.find(({ id }) => path.endsWith(`/comments/${id}`))!;
    comment.body = body;
    return { json: comment };
  });
  return { url, asked, comments };
}

/** An app that cannot read an old cart, until it is mended. */
async function job(api: string) {
  const state = { broken: true };
  const app = await serve(() => (state.broken ? "if (localStorage.cart) JSON.parse(localStorage.cart).items.map(String)" : ""));
  const events = folder({ "event.json": JSON.stringify({ pull_request: { number: 7 } }) });
  const push = async (env: NodeJS.ProcessEnv = {}, baseUrl = app) => {
    const summary = path.join(folder({ "summary.md": "" }), "summary.md");
    const dir = folder({ "stale-storage.config.json": JSON.stringify({ baseUrl, pages: ["/cart"] }), "snapshots/v1.0.0.json": snapshot("v1.0.0", stored({ cart: [1] })) });
    const result = await cli(["check", "--format", "github"], dir, {
      GITHUB_API_URL: api,
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_EVENT_PATH: path.join(events, "event.json"),
      GITHUB_REPOSITORY: "me/app",
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_TOKEN: "token",
      ...env,
    });
    return { ...result, summary: readFileSync(summary, "utf8") };
  };
  return { state, push };
}

test("one comment, which is up to date after the mistake is mended, and after a check that could not finish", async () => {
  const outsider = { id: 99, body: "<!-- stale-storage -->\nnot yours", user: { type: "User" }, author_association: "NONE" };
  const { url, comments } = await github({ comments: [outsider] });
  const { state, push } = await job(url);
  expect((await push()).code).toBe(1);
  expect(comments).toHaveLength(2);
  expect(comments[1]!.body).toContain("This version fails with the data of 1 of 1 older version.");
  expect(comments[1]!.body).toContain("- `/cart`: `TypeError: Cannot read properties of undefined (reading 'map')`");

  state.broken = false;
  expect((await push()).code).toBe(0);
  expect(comments[1]!.body).toContain("This version works with the data of v1.0.0.");
  expect((await push({}, "https://example.com")).code).toBe(2);
  expect(comments[1]!.body).toContain("could not finish");
  expect(comments).toHaveLength(2);
  expect(comments[0]!.body).toBe("<!-- stale-storage -->\nnot yours");
});

test("a pull request from a fork still shows the result in the job summary", async () => {
  const { url, comments, asked } = await github({ fork: true });
  const { code, stdout, summary } = await (await job(url)).push();
  expect(code).toBe(1);
  expect(asked).toContain("POST /repos/me/app/issues/7/comments");
  expect(comments).toEqual([]);
  expect(summary).toContain("This version fails");
  expect(stdout).toContain("this job may not write comments");
});

test("no comment is made when nothing is wrong, or without a token", async () => {
  const { url, comments, asked } = await github();
  const { state, push } = await job(url);
  expect((await push({ GITHUB_TOKEN: "" })).summary).toContain("This version fails");
  expect(asked).toEqual([]);
  state.broken = false;
  expect((await push()).summary).toContain("This version works");
  expect(comments).toEqual([]);
});

test("pull_request_target is refused", async () => {
  const { url, asked } = await github();
  const { code, stderr } = await (await job(url)).push({ GITHUB_EVENT_NAME: "pull_request_target" });
  expect([code, stderr]).toEqual([2, expect.stringContaining('Use the "pull_request" trigger')]);
  expect(asked).toEqual([]);
});
