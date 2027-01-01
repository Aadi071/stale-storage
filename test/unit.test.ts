import { describe, expect, test } from "vitest";
import { isOlder } from "../src/browser.js";
import { clean, readJson } from "../src/clean.js";
import { parseConfig } from "../src/config.js";
import { decode, mapEncoded } from "../src/encoded.js";
import { baseOf } from "../src/guard.js";
import { HINTS } from "../src/hints.js";
import { exitCode, headline, markdown, text } from "../src/report.js";
import { compareShapes, sortByErrors } from "../src/shapes.js";
import { fileOf, pickSnapshots, readSnapshots } from "../src/snapshot.js";
import type { Data, Database, Report, SnapshotResult } from "../src/types.js";
import { folder, snapshot, stored } from "./fixture.js";

const NONE = { secrets: [], notSecrets: [] };
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJl";
const database = (records: object[], store: object = { keyPath: "id" }): Database => ({ name: "app", version: 1, stores: [{ name: "items", autoIncrement: false, indexes: [], records, ...store }] });
const values = ({ localStorage }: Data): Record<string, string> => Object.fromEntries(localStorage.map(({ name, value }) => [name, value]));

describe("what looks like a login", () => {
  test.for<[string, string]>([
    ["token", "abc"],
    ["accessToken", "abc"],
    ["refresh_token", "abc"],
    ["my-app.jwt", "abc"],
    ["password", "hunter2"],
    ["apiKey", "abc"],
    ["CognitoIdentityServiceProvider.1a.ada.idToken", "abc"],
    ["csrf", "abc"],
    ["x", JWT],
    ["x", `Bearer ${JWT}`],
    ["x", "ghp_0123456789abcdefghij"],
    ["x", "sk_live_0123456789abcdef"],
    ["x", "https://app.test/cb?access_token=abc123"],
    ["session", "5f2b8c1e9a7d4c3b"],
    ["connect.sid", "5f2b8c1e9a7d4c3b"],
  ])("%s = %s is taken out", ([name, value]) => {
    const { data, removed } = clean(stored({ [name]: value, theme: "dark" }), NONE);
    expect(values(data)).toEqual({ theme: "dark" });
    expect(removed).toEqual([`localStorage "${name}"`]);
  });

  test.for<[string, string]>([
    ["theme", "dark"],
    ["session", "morning"],
    ["lastLogin", "2026-01-05T10:00:00.000Z"],
    ["cartId", "0b6cfb1e-2d3f-4c55-9f0e-1c2d3e4f5a6b"],
    ["author", "Ada Lovelace 1815 again"],
    ["tokenizer", "cl100k"],
    ["keyboard", "de"],
    ["cart", '[{"id":12,"qty":2}]'],
    ["count", "12"],
  ])("%s = %s stays", ([name, value]) => {
    const { data, removed } = clean(stored({ [name]: value }), NONE);
    expect(values(data)).toEqual({ [name]: value });
    expect(removed).toEqual([]);
  });

  test("inside of JSON, only the token becomes empty, and nothing else changes", () => {
    const given = `{ "user": "ada", "id": 12345678901234567890, "auth": { "accessToken": "abc", "roles": ["admin"] } }`;
    const { data, removed } = clean(stored({ profile: given }), NONE);
    expect(data.localStorage[0]!.value).toBe('{"user":"ada","id":12345678901234567890,"auth":{"accessToken":"","roles":["admin"]}}');
    expect(removed).toEqual(['localStorage "profile", at "auth.accessToken"']);
    // Without a token, the text stays the same to the byte.
    const plain = '{ "id": 1.0,  "name": "\\u0041" }';
    expect(clean(stored({ profile: plain }), NONE).data.localStorage[0]!.value).toBe(plain);
  });

  test("JSON inside of JSON, as Redux Persist writes it", () => {
    const { data, removed } = clean(stored({ "persist:root": { auth: JSON.stringify({ token: "abc", name: "Ada" }), cart: "[1]" } }), NONE);
    expect(JSON.parse(data.localStorage[0]!.value)).toEqual({ auth: '{"token":"","name":"Ada"}', cart: "[1]" });
    expect(removed).toEqual(['localStorage "persist:root", at "auth.token"']);
  });

  test("the same token under a harmless name, and the value of a cookie", () => {
    const token = "a1b2c3d4e5f6a7b8c9d0";
    const { data } = clean(stored({ last: `/files?key=${token}`, token, copy: "f00dfeed12345678", note: "hi" }), NONE, ["f00dfeed12345678", "no"]);
    expect(values(data)).toEqual({ note: "hi" });
  });

  test("names of your own", () => {
    const rules = { secrets: ["visitor"], notSecrets: ["themeToken"] };
    expect(values(clean(stored({ visitor: "12", themeToken: "dark" }), rules).data)).toEqual({ themeToken: "dark" });
  });

  test("records in IndexedDB, in both forms of Playwright", () => {
    const due = { d: "2026-01-05T10:00:00.000Z" };
    const { data, removed } = clean({ localStorage: [], indexedDB: [database([{ value: { id: 1, token: "abc" } }, { valueEncoded: ["o", "id", 2, "due", due, "token", "abc"] }, { valueEncoded: { o: [{ k: "id", v: 3 }, { k: "due", v: due }, { k: "token", v: "abc" }], id: 1 } }])] }, NONE);
    const [plain, now, old] = data.indexedDB[0]!.stores[0]!.records;
    expect(plain!.value).toEqual({ id: 1, token: "" });
    expect(now!.valueEncoded).toEqual(["o", "id", 2, "due", due, "token", ""]);
    expect(old!.valueEncoded).toEqual({ o: [{ k: "id", v: 3 }, { k: "due", v: due }, { k: "token", v: "" }], id: 1 });
    expect(removed).toEqual(['IndexedDB "app", store "items", at "token"']);
  });

  test("a record is left out when its key was a token, because two empty keys cannot be loaded", () => {
    const records = [{ value: { token: "abc" } }, { value: { token: "def" } }];
    expect(clean({ localStorage: [], indexedDB: [database(records, { keyPath: "token" })] }, NONE).data.indexedDB[0]!.stores[0]!.records).toEqual([]);
    const named = [{ key: "accessToken", value: "abc" }, { key: "theme", value: "dark" }];
    expect(clean({ localStorage: [], indexedDB: [database(named, {})] }, NONE).data.indexedDB[0]!.stores[0]!.records).toEqual([{ key: "theme", value: "dark" }]);
  });
});

test("numbers that JavaScript cannot hold keep their digits", () => {
  expect(JSON.stringify(readJson('{"a":12345678901234567890,"b":1.50,"c":2}'))).toBe('{"a":12345678901234567890,"b":1.50,"c":2}');
  expect(readJson("dark")).toBeUndefined();
});

test("both forms of Playwright give the same value", () => {
  const now = ["o", "list", ["a", 1, { v: "undefined" }, { v: "NaN" }], "map", ["m", "a", { bi: "5" }], "set", ["s", 1], "bytes", { ta: { b: "AQID", k: "ui8" } }, "self", { ref: 1 }];
  const old = { o: [{ k: "list", v: { a: [1, { v: "undefined" }, { v: "NaN" }], id: 2 } }, { k: "map", v: { m: [{ k: "a", v: { bi: "5" } }], id: 3 } }, { k: "set", v: { s: [1], id: 4 } }, { k: "bytes", v: { ta: { b: "AQID", k: "ui8" } } }, { k: "self", v: { ref: 1 } }], id: 1 };
  const value = decode(now) as Record<string, unknown>;
  expect(value).toMatchObject({ list: [1, undefined, NaN], map: new Map([["a", 5n]]), set: new Set([1]), bytes: new Uint8Array([1, 2, 3]) });
  expect(value.self).toBe(value);
  expect(decode(old)).toEqual(value);
  expect(mapEncoded(now, [], (one) => one)).toEqual(now);
  expect(mapEncoded(old, [], (one) => one)).toEqual(old);
});

describe("what changed", () => {
  const changes = (old: Data, now: Data): string[] => compareShapes(old, now, HINTS).map(({ text }) => text);
  test.for<[unknown, unknown, string[]]>([
    [[{ id: 1 }], { items: [{ id: 1 }] }, ['localStorage "x" was a list, is now an object']],
    [[{ qty: 1 }], [{ qty: "1" }], ['localStorage "x", at "[].qty", was a number, is now text']],
    [{ dark: true }, { theme: "dark" }, ['localStorage "x", at "theme", is new', 'localStorage "x", at "dark", is not saved anymore']],
    ["dark", '"dark"', ['localStorage "x" was text, is now text as JSON']],
    [{ cart: "[1]" }, { cart: [1] }, ['localStorage "x", at "cart", was a list as JSON text, is now a list']],
    // Nothing can be said about these.
    [{ a: null }, { a: { b: 1 } }, []],
    [[], [{ id: 1 }], []],
    [{ a: 1 }, { a: 2 }, []],
    ["dark", "light", []],
    [[{ id: 1, note: "x" }, { id: 2 }], [{ id: 1 }, { id: 2, note: "y" }], []],
    [{ "0b6cfb1e-2d3f-4c55-9f0e-1c2d3e4f5a6b": { qty: 1 } }, { "aaaaaaaa-2d3f-4c55-9f0e-1c2d3e4f5a6b": { qty: 2 }, 12: { qty: 1 } }, []],
  ])("%j to %j", ([old, now, expected]) => {
    expect(changes(stored({ x: old }), stored({ x: now }))).toEqual(expected);
  });

  test("entries that come and go, and ids in names", () => {
    expect(changes(stored({ cart: [], "draft-12": "a" }), stored({ cart_v2: [], "draft-77": "b" }))).toEqual(['localStorage "cart" is not saved anymore', 'localStorage "cart_v2" is new']);
    expect(changes(stored({ settingsV2: "a" }), stored({ settings: "a" }))).toHaveLength(2);
  });

  test("databases, stores and records", () => {
    const now = { ...database([{ valueEncoded: ["o", "id", 1, "due", "2026-01-05"] }]), version: 2 };
    expect(changes({ localStorage: [], indexedDB: [database([{ valueEncoded: ["o", "id", 1, "due", { d: "2026-01-05T00:00:00Z" }] }])] }, { localStorage: [], indexedDB: [now] })).toEqual(['IndexedDB "app" was version 1, is now version 2', 'IndexedDB "app", store "items", at "due", was a date, is now text']);
  });

  test("the library that saved it", () => {
    expect(changes(stored({ x: { state: { a: 1 }, version: 0 } }), stored({ x: { state: { a: 1 }, version: 2 } }))).toEqual(['localStorage "x" was saved by Zustand as version 0, and is now saved by Zustand as version 2']);
    const persisted = (version: number): Data => stored({ "persist:root": { a: "1", _persist: `{"version":${version},"rehydrated":true}` } });
    expect(changes(persisted(-1), persisted(1))).toEqual(['localStorage "persist:root" was saved by Redux Persist as version -1, and is now saved by Redux Persist as version 1']);
  });

  test("the one that the error is about comes first", () => {
    const found = compareShapes(stored({ a: [1], cart: [1], theme: { dark: 1 } }), stored({ a: { b: 1 }, cart: { items: [1] }, theme: { mode: 1 } }));
    expect(sortByErrors(found, ["/cart", "Cannot read properties of undefined (reading 'length')"])[0]).toBe('localStorage "cart" was a list, is now an object');
    expect(sortByErrors(found, ["Cannot read properties of undefined (reading 'mode')"])[0]).toBe('localStorage "theme", at "mode", is new');
    expect(sortByErrors(found, [])[0]).toBe('localStorage "a" was a list, is now an object');
  });
});

test("the newest snapshot comes first, by version and not by name", () => {
  const files = Object.fromEntries(["v1.9.0", "v1.10.0", "v2.0.0-beta.2", "v2.0.0-beta.10", "v2.0.0"].map((name) => [`s/${name}.json`, snapshot(name, stored({ a: 1 }))]));
  expect(readSnapshots(folder(files), "s").map(({ name }) => name)).toEqual(["v2.0.0", "v2.0.0-beta.10", "v2.0.0-beta.2", "v1.10.0", "v1.9.0"]);
  const dated = folder({ "s/spring.json": snapshot("spring", stored({}), { date: "2026-03-01T00:00:00Z" }), "s/winter.json": snapshot("winter", stored({}), { date: "2026-12-01T00:00:00Z" }) });
  expect(readSnapshots(dated, "s").map(({ name }) => name)).toEqual(["winter", "spring"]);
  expect(readSnapshots(folder(), "s")).toEqual([]);
});

test("only the named snapshots are picked, and an unknown name lists the ones that exist", () => {
  const files = Object.fromEntries(["v1.0.0", "v2.0.0", "v3.0.0"].map((name) => [`s/${name}.json`, snapshot(name, stored({ a: 1 }))]));
  const all = readSnapshots(folder(files), "s");
  expect(pickSnapshots(all).map(({ name }) => name)).toEqual(["v3.0.0", "v2.0.0", "v1.0.0"]);
  expect(pickSnapshots(all, ["v1.0.0"]).map(({ name }) => name)).toEqual(["v1.0.0"]);
  expect(pickSnapshots(all, ["v1.0.0", "v2.0.0"]).map(({ name }) => name)).toEqual(["v2.0.0", "v1.0.0"]);
  expect(() => pickSnapshots(all, ["v9.0.0"])).toThrow('There is no snapshot "v9.0.0". The snapshots are: v3.0.0, v2.0.0, v1.0.0');
  expect(() => pickSnapshots(all, ["v1.0.0", "nope", "v9"])).toThrow('There is no snapshot "nope", "v9". The snapshots are: v3.0.0, v2.0.0, v1.0.0');
});

test("names of files", () => {
  expect([fileOf("snapshots", "v1.2.0"), fileOf("a\\b", "release/1.2"), fileOf("s", "@me/app@1.2.0"), fileOf("s", "../../x")]).toEqual(["snapshots/v1.2.0.json", "a/b/release-1.2.json", "s/me-app-1.2.0.json", "s/x.json"]);
});

test.for([
  ["{", "is not valid JSON"],
  ['{ "page": "/" }', 'unknown setting "page"'],
  ['{ "pages": ["cart"] }', '"pages" must be a list of paths'],
  ['{ "pages": ["//example.com"] }', '"pages" must be a list of paths'],
  ['{ "clock": "yesterday" }', '"clock" must be a date'],
  ['{ "keep": 0 }', '"keep" must be a number'],
  ['{ "browser": "firefox" }', "one of: chromium, chrome, msedge"],
])("config %s", ([given, message]) => {
  expect(() => parseConfig(given!)).toThrow(message);
});

test("only this computer, unless a host is named", () => {
  for (const url of ["http://localhost:4173", "http://127.0.0.1", "http://[::1]:80", "http://shop.localhost"]) expect(baseOf(url).href).toContain("http");
  for (const url of ["https://example.com", "http://192.168.0.4", "http://localhost.example.com", "file:///c:/x", "nothing", undefined]) expect(() => baseOf(url)).toThrow();
  expect(baseOf("https://test.example.com", ["test.example.com"]).host).toBe("test.example.com");
});

test("versions of Playwright", () => {
  expect([isOlder("1.51.0", "1.66.1"), isOlder("1.66.1", "1.66.1"), isOlder("2.0.0", "1.66.1"), isOlder("1.9.0", "1.51")]).toEqual([true, false, false, true]);
});

describe("the report", () => {
  const one = (more: Partial<SnapshotResult> = {}): SnapshotResult => ({ name: "v1", date: "2026-01-05", file: "snapshots/v1.json", status: "ok", problems: [], unchecked: [], changes: [], ...more });
  const report = (...snapshots: SnapshotResult[]): Report => ({ baseUrl: "http://localhost:1", snapshots, empty: { status: "ok", problems: [] }, new: null, removable: [], notes: [] });
  const bad = one({ status: "failed", problems: [{ page: "/a", kind: "error", message: "Boom `x` @someone", worksWith: ["empty"] }], changes: ["1", "2", "3", "4", "5", "6"] });
  const open = one({ name: "v0", status: "unchecked", unchecked: [{ page: "/b", reason: "It fails" }] });

  test("exit codes: a finding counts more than something unknown", () => {
    expect([report(one()), report(one(), bad, open), report(one(), open), { ...report(one()), empty: { status: "failed" as const, problems: [] } }].map(exitCode)).toEqual([0, 1, 2, 2]);
    expect(headline(report(one()))).toBe("This version works with the data of v1.");
    expect(headline(report(one(), open))).toBe("1 older version ok. 1 older version could not be checked completely.");
  });

  test("one line for each, and never more than four changes", () => {
    const lines = text(report(one({ name: "v2" }), bad)).split("\n");
    expect(lines.filter((line) => /^(Data from|Empty)/.test(line))).toEqual(["Data from v2    ok", "Data from v1    FAILED", "Empty browser   ok"]);
    expect(lines).toContain("                    and 2 changes more");
  });

  test("a report says when only some snapshots were checked", () => {
    const partial = { ...report(one({ name: "v1" })), notes: ["Only some snapshots were checked: v1. Not checked: v2"] };
    expect(text(partial)).toContain("Note: Only some snapshots were checked: v1. Not checked: v2");
    expect(markdown(partial)).toContain("- Note: `Only some snapshots were checked: v1. Not checked: v2`");
  });

  test("text from the app cannot add links or mentions to a comment", () => {
    expect(markdown(report(bad))).toContain("- `/a`: ``` Boom `x` @someone ```".replaceAll("```", "``"));
    expect(markdown(report(bad), 100)).toContain("too long for a comment");
  });
});
