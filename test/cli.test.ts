import { Ajv } from "ajv";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import type { Report, Snapshot } from "../src/types.js";
import { cli, cleanUp, folder, ROOT, serve, snapshot, stored } from "./fixture.js";

afterAll(cleanUp);

const sample = path.join(ROOT, "sample-app");
const matches = new Ajv().compile(JSON.parse(readFileSync(path.join(ROOT, "schema/report.schema.json"), "utf8")));
const parse = (stdout: string): Report => {
  const report = JSON.parse(stdout) as Report;
  expect(matches(report), JSON.stringify(matches.errors)).toBe(true);
  return report;
};

/** The sample app on a port of its own, so that tests can run at the same time. */
async function shop(): Promise<{ url: string; env: NodeJS.ProcessEnv }> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return { url: `http://localhost:${port}`, env: { PORT: String(port) } };
}

test("the sample app: all three planted changes are found, and the changed key is named", async () => {
  const { url, env } = await shop();
  const { code, stdout } = await cli(["check", "--format", "json", "--base-url", url], sample, env);
  const report = parse(stdout);
  expect(code).toBe(1);
  expect(report.snapshots.map(({ name, status }) => `${name} ${status}`)).toEqual(["v2.0.0 ok", "v1.0.0 failed"]);
  const [, old] = report.snapshots;
  expect(old!.problems.map(({ page, kind, worksWith }) => `${page} ${kind}, works with ${worksWith.join(" and ")}`)).toEqual([
    "/cart error, works with empty and new",
    "/cart check, works with new",
    "/settings check, works with new",
    "/notes error, works with empty and new",
  ]);
  expect(old!.changes).toContain('localStorage "cart" was a list, is now an object');
  expect(old!.changes).toContain('IndexedDB "shop" was version 1, is now version 2');
  expect([report.empty.status, report.new!.status]).toEqual(["ok", "ok"]);
});

test("the sample app: save an old version, without its login, and only replace it with --force", async () => {
  const { url, env } = await shop();
  // Outside of the project, "@playwright/test" in the seed script would not be found.
  const seed = 'export default async (page) => { await page.goto("/login"); await page.getByRole("button").click(); await page.getByText("Welcome").waitFor(); await page.goto("/"); await page.getByRole("button", { name: "Add lamp" }).click(); };';
  const dir = folder({ "seed.mjs": seed, "stale-storage.config.json": JSON.stringify({ baseUrl: url, start: "node server.mjs v3", seed: "seed.mjs" }) });
  cpSync(path.join(sample, "server.mjs"), path.join(dir, "server.mjs"));
  const args = ["save", "v1.0.0", "--start", "node server.mjs v1"];
  const { code, stdout } = await cli(args, dir, env);
  expect(code).toBe(0);
  expect(stdout).toContain("Saved snapshots/v1.0.0.json\n  localStorage: auth, cart\n");
  expect(stdout).toContain('localStorage "auth", at "accessToken"');
  const saved = JSON.parse(readFileSync(path.join(dir, "snapshots/v1.0.0.json"), "utf8")) as Snapshot;
  expect(saved.origins[0]!.localStorage).toEqual([{ name: "auth", value: '{"user":"ada","accessToken":""}' }, { name: "cart", value: '[{"id":"lamp","qty":1}]' }]);

  const again = await cli(args, dir, env);
  expect([again.code, again.stderr]).toEqual([2, expect.stringContaining("add --force")]);
  expect((await cli([...args, "--force"], dir, env)).code).toBe(0);
});

test("the snapshots of the sample app have no login", () => {
  for (const name of ["v1.0.0", "v2.0.0"]) expect(readFileSync(path.join(sample, `snapshots/${name}.json`), "utf8")).not.toMatch(/eyJ|5f2b8c1e/);
});

test("reports of every kind fit the schema", async () => {
  const url = await serve((page) => (page === "/broken" ? "window.nothing.here" : ""));
  const dir = folder({ "stale-storage.config.json": JSON.stringify({ baseUrl: url, pages: ["/", "/broken"], keep: 1 }), "snapshots/v1.json": snapshot("v1", stored({})), "snapshots/v2.json": snapshot("v2", stored({ a: 1 })) });
  const { code, stdout } = await cli(["check", "--format", "json"], dir);
  const report = parse(stdout);
  expect([code, report.new, report.removable]).toEqual([2, null, ["snapshots/v1.json"]]);
});

test("the example hint", async () => {
  const dir = folder({
    "stale-storage.config.json": JSON.stringify({ baseUrl: await serve(() => `localStorage.cache ??= '{"timestamp":2,"buster":"b","clientState":{}}'`), seed: "seed.mjs", hints: [path.join(ROOT, "examples/tanstack-query.mjs")] }),
    "seed.mjs": 'export default (page) => page.goto("/")',
    "snapshots/v1.json": snapshot("v1", stored({ cache: { timestamp: 1, buster: "a", clientState: {} } })),
  });
  expect(parse((await cli(["check", "--format", "json"], dir)).stdout).snapshots[0]!.changes).toEqual(['localStorage "cache" was saved by TanStack Query as version a, and is now saved by TanStack Query as version b']);
});

test("wrong use is explained, with exit code 2", async () => {
  const dir = folder({ "stale-storage.config.json": '{ "baseUrl": "https://shop.example.com" }' });
  const cases: [string[], string, string?][] = [
    [["look"], "Unknown command: look"],
    [["check", "--format", "xml"], "Unknown format: xml"],
    [["check", "--force"], "only for save"],
    [["save", "--format", "json"], "only for check"],
    [["check", "extra"], "Too many names"],
    [["open"], "Which snapshot?"],
    [["check", "--nope"], "--nope"],
    [["check"], "shop.example.com is not this computer"],
    [["check"], "There is no stale-storage.config.json. Make one", folder()],
  ];
  const results = await Promise.all(cases.map(([args, , where = dir]) => cli(args, where)));
  results.forEach(({ code, stderr }, i) => expect([code, stderr]).toEqual([2, expect.stringContaining(cases[i]![1])]));
  expect(existsSync(path.join(dir, "snapshots"))).toBe(false);
  expect((await cli(["--help"], dir)).stdout).toContain("stale-storage check");
  const { version } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version: string };
  expect((await cli(["--version"], dir)).stdout.trim()).toBe(version);
});

test("check can be given the snapshots to use, and says that the others were not checked", async () => {
  const { url, env } = await shop();
  const single = await cli(["check", "--format", "json", "--base-url", url, "v2.0.0"], sample, env);
  const one = parse(single.stdout);
  expect(single.code).toBe(0);
  expect(one.snapshots.map(({ name }) => name)).toEqual(["v2.0.0"]);
  expect(one.notes).toContain("Only some snapshots were checked: v2.0.0. Not checked: v1.0.0");
  const both = await cli(["check", "--format", "json", "--base-url", url, "v2.0.0", "v1.0.0"], sample, env);
  const two = parse(both.stdout);
  expect(both.code).toBe(1);
  expect(two.snapshots.map(({ name, status }) => `${name} ${status}`)).toEqual(["v2.0.0 ok", "v1.0.0 failed"]);
  expect(two.notes.filter((note) => note.startsWith("Only some snapshots"))).toEqual([]);
});

test("a name without a snapshot stops the check and lists the snapshots that exist", async () => {
  const { url, env } = await shop();
  const { code, stderr } = await cli(["check", "--base-url", url, "nope"], sample, env);
  expect(code).toBe(2);
  expect(stderr).toContain('There is no snapshot "nope". The snapshots are: v2.0.0, v1.0.0');
});
