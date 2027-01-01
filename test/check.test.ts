import { afterAll, expect, test } from "vitest";
import { exitCode, text } from "../src/index.js";
import { cleanUp, run, serve, stored } from "./fixture.js";

afterAll(cleanUp);

const CRASH = 'JSON.parse(localStorage.cart ?? \'{"items":[]}\').items.map(String);';
const old = { v1: stored({ cart: [1] }) };
const messages = ({ problems }: { problems: { page: string; kind: string; message: string }[] }): string[] => problems.map(({ page, kind, message }) => `${page} ${kind}: ${message}`);

test("F3: every snapshot and an empty browser get a line, and only the bad one fails", async () => {
  const url = await serve(() => CRASH);
  const report = await run(url, { old: { "v1.2.0": stored({ cart: [1] }), "v1.3.0": stored({ cart: { items: [1] } }) } });
  expect(text(report).split("\n").filter((line) => /^(Data from|Empty browser)/.test(line))).toEqual(["Data from v1.3.0   ok", "Data from v1.2.0   FAILED", "Empty browser      ok"]);
  expect(messages(report.snapshots[1]!)).toEqual(["/ error: TypeError: Cannot read properties of undefined (reading 'map')"]);
  expect(report.snapshots[1]!.problems[0]!.worksWith).toEqual(["empty"]);
  expect(exitCode(report)).toBe(1);
});

test("F4: a page that is broken for everybody is not blamed on old data", async () => {
  const url = await serve((path) => (path === "/gone" ? { status: 500, html: "down" } : path === "/broken" ? "window.nothing.here" : CRASH));
  const report = await run(url, { config: { pages: ["/", "/broken", "/gone"] }, old });
  expect(messages(report.first)).toEqual(["/ error: TypeError: Cannot read properties of undefined (reading 'map')"]);
  expect(report.first.unchecked.map(({ page }) => page)).toEqual(["/broken", "/gone"]);
  expect(messages(report.empty)).toEqual(["/broken error: TypeError: Cannot read properties of undefined (reading 'here')", "/gone load: The page answered with status 500"]);
  const alone = await run(url, { config: { pages: ["/broken"] }, old });
  expect([alone.first.status, exitCode(alone)]).toEqual(["unchecked", 2]);
});

test("a page that fails with any data is not blamed on old data either", async () => {
  const url = await serve((path) => (path === "/add" ? 'localStorage.cart = \'{"items":[1]}\'' : 'if (localStorage.cart) throw new Error("no cart please")'));
  const seed = 'await page.goto("/add")';
  const report = await run(url, { old, seed });
  expect(report.first).toMatchObject({ status: "unchecked", problems: [], unchecked: [{ page: "/", reason: "It fails with new data too, so old data is not the cause" }] });
  expect([report.new!.status, report.empty.status, exitCode(report)]).toEqual(["failed", "ok", 2]);
  // Without new data, nobody could know that.
  expect((await run(url, { old })).first.status).toBe("failed");
});

test("another error on a page that always has errors", async () => {
  const url = await serve(() => `console.error("ads blocked, request 17"); setTimeout(() => { throw new Error("always " + Math.random()); }); ${CRASH}`);
  const report = await run(url, { old });
  expect(messages(report.first)).toEqual(["/ error: TypeError: Cannot read properties of undefined (reading 'map')"]);
});

test("F5: a check of your own can fail, also when the page shows no error", async () => {
  const url = await serve((path) => (path === "/add" ? 'localStorage.items = "[1,2]"' : 'document.body.append(...JSON.parse(localStorage.items ?? "[]").map(() => document.createElement("li")))'));
  const checks = `export default { "/cart": async (page, { snapshot }) => { const n = await page.locator("li").count(); if (n !== 2) throw new Error("Cart has " + n + " items with " + snapshot?.name); } };`;
  const setup = { config: { checks: "checks.mjs" }, files: { "checks.mjs": checks }, old: { v1: stored({ cart: [1, 2] }), v2: stored({ items: [1, 2] }) } };
  const report = await run(url, { ...setup, seed: 'await page.goto("/add")' });
  expect(report.snapshots.map(({ name, status }) => `${name} ${status}`)).toEqual(["v2 ok", "v1 failed"]);
  expect(messages(report.snapshots[1]!)).toEqual(["/cart check: Cart has 0 items with v1"]);
  expect(report.snapshots[1]!.problems[0]!.worksWith).toEqual(["new"]);
  expect(report.snapshots[1]!.changes).toEqual(['localStorage "cart" is not saved anymore', 'localStorage "items" is new']);
  expect(text(await run(url, setup))).toContain("This check was not tried with new data, so the check itself could be wrong");
});

test("a check that fails with new data too says nothing about old data", async () => {
  const url = await serve(() => 'localStorage.a ??= "1"');
  const report = await run(url, { config: { checks: "checks.mjs" }, files: { "checks.mjs": 'export default { "/": () => { throw new Error("typo") } }' }, old, seed: 'await page.goto("/")' });
  expect(report.first).toMatchObject({ status: "unchecked", unchecked: [{ page: "/", reason: "The check fails with new data too, so old data is not the cause" }] });
});

test("F6: an empty snapshot is not a pass", async () => {
  const report = await run(await serve(() => ""), { old: { v1: stored({}) } });
  expect(report.first).toMatchObject({ status: "unchecked", unchecked: [{ page: null, reason: expect.stringContaining("it proves nothing") }] });
  expect(exitCode(report)).toBe(2);
});

test("F8: more snapshots than wanted are named, and none is deleted", async () => {
  const report = await run(await serve(() => ""), { config: { keep: 1 }, old: { "v1.9.0": stored({ a: 1 }), "v1.10.0": stored({ a: 1 }), "v1.8.0": stored({ a: 1 }) } });
  expect(report.removable).toEqual(["snapshots/v1.9.0.json", "snapshots/v1.8.0.json"]);
  expect(report.snapshots).toHaveLength(3);
});

test("an error that comes once by chance does not count", async () => {
  let asked = 0;
  const url = await serve((path) => (path === "/api" ? { json: ++asked === 1 } : "if (localStorage.cart) fetch('/api').then((answer) => answer.json()).then((first) => { if (first) throw new Error('connection lost'); })"));
  const report = await run(url, { old });
  expect(report.first.status).toBe("ok");
  expect(report.notes.join()).toContain("this error came once, but not again, so it does not count: connection lost");
});

test("errors in the console: only new ones count, and an outside server that cannot be reached does not", async () => {
  const url = await serve((path) => (path.startsWith("/api") ? { status: 404, json: {} } : 'fetch("/api/always"); if (localStorage.cart) { fetch("/api/items/12"); fetch("http://127.0.0.1:1/x").catch(() => {}); console.error("Could not migrate"); }'));
  const report = await run(url, { old });
  expect(messages(report.first).sort()).toEqual(["/ console: /api/items/12 answered with status 404", "/ console: Could not migrate"]);
  expect(report.empty.status).toBe("ok");
  expect((await run(url, { config: { ignoreErrors: ["Could not migrate", "/api/items"] }, old })).first.status).toBe("ok");
});

test("a page that hangs, one that shows nothing, and one that goes round in circles", async () => {
  const url = await serve((path) => {
    if (path === "/loop") return "addEventListener('load', () => setTimeout(() => { while (localStorage.cart); }))";
    if (path === "/blank") return "if (localStorage.cart) addEventListener('load', () => document.body.replaceChildren())";
    return "if (localStorage.cart) location.replace('/?' + Math.random())";
  });
  const report = await run(url, { config: { pages: ["/loop", "/blank"] }, old });
  expect(messages(report.first)).toEqual(["/loop stuck: The page does not react anymore", "/blank blank: The page shows nothing"]);
});

test("an error that comes after a long time of loading, and a page that never finishes", async () => {
  const wait = (then: string): string => `document.querySelector("h1").textContent = "Loading…"; setTimeout(() => { ${then} }, localStorage.cart ? 2500 : 0);`;
  const url = await serve((path) => (path === "/late" ? wait(`document.querySelector("h1").textContent = "Cart"; ${CRASH}`) : wait('if (!localStorage.cart) document.querySelector("h1").textContent = "Cart"')));
  const report = await run(url, { config: { pages: ["/late", "/never"] }, old });
  expect(messages(report.first)).toEqual(["/late error: TypeError: Cannot read properties of undefined (reading 'map')", "/never loading: The page still shows that it is loading after 5 seconds"]);
  expect(report.notes.join()).not.toContain("does not finish loading");
});

test("common Chinese loading text keeps a page loading", async () => {
  const url = await serve(() => ({ html: '<!doctype html><link rel="icon" href="data:,"><h1>加载中…</h1>' }));
  const report = await run(url, { config: { timeout: 1000 }, old });
  expect(report.notes).toContain("/ does not finish loading with an empty browser either, so what comes later was not seen");
});

test("a page that is always loading somewhere is not blamed on old data, and says so", async () => {
  const url = await serve(() => ({ html: '<!doctype html><link rel="icon" href="data:,"><h1>News</h1><p>All about loading times</p><div aria-busy="true">x</div>' }));
  const report = await run(url, { old });
  expect([report.first.status, report.empty.status, exitCode(report)]).toEqual(["ok", "ok", 0]);
  expect(report.notes).toContain("/ does not finish loading with an empty browser either, so what comes later was not seen");
});

test("a page that leads somewhere else was not checked", async () => {
  const url = await serve((path) => (path === "/account" ? { status: 302, headers: { location: "/login" }, html: "" } : path === "/start" ? "if (localStorage.cart) location.replace('/welcome')" : ""));
  const { notes } = await run(url, { config: { pages: ["/account", "/start"] }, old });
  expect(notes).toContain("/account always leads to /login, so /account itself was not checked");
  expect(notes).toContain("/start leads to /welcome with data from v1");
});

test("the date that the browser shows", async () => {
  const url = await serve(() => 'if (localStorage.until && Date.parse(localStorage.until) < Date.now()) throw new Error("expired")');
  const until = { v1: stored({ until: "2026-02-01T00:00:00Z" }) };
  expect((await run(url, { old: until })).first.status).toBe("failed");
  expect((await run(url, { config: { clock: "saved" }, old: until })).first.status).toBe("ok");
  expect((await run(url, { config: { clock: "2026-01-31T00:00:00Z" }, old: until })).first.status).toBe("ok");
});

test("signing in: with old data in the browser, for each page", async () => {
  const url = await serve((path) => (path === "/login" ? `${CRASH} localStorage.user = "ada"` : 'if (!localStorage.user) throw new Error("who?")'));
  const files = { "login.mjs": 'export default async (page) => { await page.goto("/login"); await page.waitForFunction(() => localStorage.user, null, { timeout: 1000 }); }' };
  const report = await run(url, { config: { login: "login.mjs" }, files, old: { v1: stored({ cart: [1] }), v2: stored({ cart: { items: [] } }) } });
  expect(report.snapshots.map(({ status }) => status)).toEqual(["ok", "failed"]);
  expect(messages(report.snapshots[1]!)[0]).toMatch(/^\/ signIn: page\.waitForFunction: Timeout 1000ms exceeded/);
  await expect(run(url, { config: { login: "login.mjs" }, files: { "login.mjs": 'export default () => { throw new Error("wrong password") }' }, old })).rejects.toThrow("Signing in with login.mjs fails with an empty browser: wrong password");
});

test("a seed script that does not fit this version", async () => {
  const report = await run(await serve(() => CRASH), { old, seed: 'throw new Error("no such button")' });
  expect(report.new).toBeNull();
  expect(report.notes.join()).toContain("Old data could not be compared with new data. With this version, the seed script failed: no such button");
  expect(report.first.status).toBe("failed");
});

test("a hint of your own", async () => {
  const hint = 'export default { name: "MyStore", describe: (key, value) => (key === "cart" ? { version: Array.isArray(value) ? "1" : "2" } : null) };';
  const url = await serve(() => 'localStorage.cart ??= \'{"items":[]}\'');
  const { first } = await run(url, { config: { hints: ["hint.mjs"] }, files: { "hint.mjs": hint }, old, seed: 'await page.goto("/")' });
  expect(first.changes).toEqual(['localStorage "cart" was a list, is now an object', 'localStorage "cart" was saved by MyStore as version 1, and is now saved by MyStore as version 2']);
});

test("snapshots that cannot be used", async () => {
  const url = await serve(() => "");
  await expect(run(url, {})).rejects.toThrow("There is no snapshot in snapshots yet");
  await expect(run(url, { files: { "snapshots/x.json": "{}" } })).rejects.toThrow("snapshots/x.json is not a snapshot of stale-storage");
  const twice = stored({}, [{ name: "a", version: 1, stores: [{ name: "s", autoIncrement: false, keyPath: "id", indexes: [], records: [{ value: { id: 1 } }, { value: { id: 1 } }] }] }]);
  const report = await run(url, { old: { v1: twice, v2: stored({ a: 1 }) } });
  expect(report.snapshots.map(({ status }) => status)).toEqual(["ok", "unchecked"]);
  expect(report.snapshots[1]!.unchecked[0]!.reason).toContain("The data could not be put into the browser");
});
