import { chromium } from "@playwright/test";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import { cleanUp, saveFrom, serve } from "./fixture.js";

afterAll(cleanUp);

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJl";
/** Put records into a new database, in the script of a page. */
const put = (records: string, { store = '{ keyPath: "id" }', then = 'document.title = "done"' } = {}): string => `
  const open = indexedDB.open("app", 3);
  open.onupgradeneeded = () => open.result.createObjectStore("items", ${store}).createIndex("byName", "name");
  open.onsuccess = async () => {
    const records = ${records};
    const change = open.result.transaction("items", "readwrite");
    for (const one of records) Array.isArray(one) ? change.objectStore("items").put(one[1], one[0]) : change.objectStore("items").put(one);
    change.oncomplete = () => { ${then}; };
  };`;
const seed = `await page.goto("/"); await page.waitForFunction(() => document.title === "done");`;

test("F1: dates, bytes, big numbers and the version of the database come back unchanged", async () => {
  const url = await serve(() => put('[{ id: 1, due: new Date("2026-03-01T10:00:00.123Z"), bytes: new Uint8Array([0, 255, 7]), size: 12345678901234567890n, map: new Map([["a", new Set([1])]]), none: undefined, list: [NaN, -0] }]', { then: 'localStorage.cart = "[1, 2]"; document.title = "done"' }));
  const { dir, file } = await saveFrom(url, { seed });

  // The file is one that Playwright can load by itself.
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ storageState: path.join(dir, file) })).newPage();
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "<p>" }));
  await page.goto(url);
  const back = await page.evaluate(async () => {
    const answer = <T>(request: IDBRequest<T>) => new Promise<T>((resolve) => (request.onsuccess = () => resolve(request.result)));
    const db = await answer(indexedDB.open("app"));
    const store = db.transaction("items").objectStore("items");
    const [one] = await answer(store.getAll());
    return { version: db.version, indexes: [...store.indexNames], due: one.due instanceof Date && one.due.toISOString(), bytes: one.bytes instanceof Uint8Array && [...one.bytes], size: typeof one.size === "bigint" && String(one.size), set: [...one.map.get("a")], none: "none" in one, list: [Number.isNaN(one.list[0]), Object.is(one.list[1], -0)], cart: localStorage.cart };
  });
  await browser.close();
  expect(back).toEqual({ version: 3, indexes: ["byName"], due: "2026-03-01T10:00:00.123Z", bytes: [0, 255, 7], size: "12345678901234567890", set: [1], none: true, list: [true, true], cart: "[1, 2]" });
});

test("F2: no token and no cookie is in the file, wherever they are", async () => {
  const url = await serve((_, request) => ({
    headers: { ...(request.url === "/" && { "set-cookie": "sid=c00c1e5ec7e7c00c1e; HttpOnly" }) },
    html: `<script>localStorage.token = "planted-one"; localStorage.profile = JSON.stringify({ name: "Ada", jwt: "planted-two" }); localStorage.x = "${JWT}"; localStorage.copy = "c00c1e5ec7e7c00c1e";
      ${put('[{ id: 1, name: "Ada", stsTokenManager: { accessToken: "planted-three", expires: new Date() } }, { id: 2, name: "planted-one" }]')}</script>`,
  }));
  const { text, snapshot } = await saveFrom(url, { seed });
  for (const secret of ["planted-one\"", "planted-two", "planted-three", JWT, "c00c1e5ec7e7c00c1e"]) expect(text.includes(secret), secret).toBe(secret === "planted-one\"");
  expect(snapshot.cookies).toEqual([]);
  expect(snapshot.origins[0]!.localStorage).toEqual([{ name: "profile", value: '{"name":"Ada","jwt":""}' }]);
  expect(snapshot.removed).toEqual(['localStorage "copy"', 'localStorage "profile", at "jwt"', 'localStorage "token"', 'localStorage "x"', 'IndexedDB "app", store "items", at "stsTokenManager.accessToken"']);
});

test("a value that Playwright cannot save is named, and its record is left out", async () => {
  const url = await serve(() => put('[{ id: 1, name: "a" }, { id: 2, photo: new Blob(["x"]) }, { id: 3, due: new Date(NaN) }]'));
  const { snapshot, notes } = await saveFrom(url, { seed });
  expect(snapshot.origins[0]!.indexedDB[0]!.stores[0]!.records).toEqual([{ value: { id: 1, name: "a" } }]);
  expect(snapshot.lost).toEqual(['IndexedDB "app", store "items": Blob', 'IndexedDB "app", store "items": Date']);
  expect(notes.join()).toContain("Playwright cannot save some values");
});

test("an app that saves with a delay", async () => {
  const url = await serve(() => 'localStorage.first = "1"; setTimeout(() => (localStorage.late = "1"), 900)');
  const { snapshot } = await saveFrom(url, { seed: 'await page.goto("/")' });
  expect(snapshot.origins[0]!.localStorage.map(({ name }) => name)).toEqual(["first", "late"]);
});

test("F6: a seed script that saves nothing is reported, and no file is made", async () => {
  const nothing = await serve(() => "sessionStorage.a = 1");
  await expect(saveFrom(nothing, { seed: 'await page.goto("/")' })).rejects.toThrow("the snapshot would be empty, and an empty one always passes.\nThe seed script seed.mjs did not make the app store anything");
  const login = await serve(() => 'localStorage.token = "abc"');
  await expect(saveFrom(login, { seed: 'await page.goto("/")' })).rejects.toThrow("Only a login was stored");
});

test("F6: a seed script that adds nothing to what opening the app stores", async () => {
  const url = await serve(() => 'localStorage.visitor ??= crypto.randomUUID(); localStorage.theme ??= "light"');
  expect((await saveFrom(url, { seed: 'await page.goto("/")' })).notes.join()).toContain("Only opening the app stores the same data");
  expect((await saveFrom(url, { seed: 'await page.goto("/"); await page.evaluate(() => (localStorage.theme = "dark"))' })).notes).toEqual([]);
});

test("problems with the seed script", async () => {
  const url = await serve(() => "localStorage.a = 1");
  await expect(saveFrom(url, { seed: 'await page.goto("/"); await page.getByRole("button", { name: "Buy" }).click({ timeout: 300 })' })).rejects.toThrow("The seed script failed: locator.click: Timeout 300ms exceeded., waiting for getByRole('button', { name: 'Buy' })");
  await expect(saveFrom(url, { config: { seed: "missing.ts" } })).rejects.toThrow("Could not load the seed script missing.ts");
  await expect(saveFrom(url, { config: { seed: "seed.ts" }, files: { "seed.ts": "export const a = 1" } })).rejects.toThrow("needs a default export");
  await expect(saveFrom(url, {})).rejects.toThrow('Set "seed"');
});

test("a login script runs first, and other addresses are not saved", async () => {
  const other = await serve(() => 'localStorage.ad = "1"');
  const url = await serve((path) => (path === "/login" ? 'localStorage.user = "ada"' : { html: `<iframe src="${other.replace("localhost", "127.0.0.1")}"></iframe><script>localStorage.cart = localStorage.user</script>` }));
  const { snapshot, notes } = await saveFrom(url, { config: { login: "login.mjs" }, files: { "login.mjs": 'export default (page) => page.goto("/login")' }, seed: 'await page.goto("/", { waitUntil: "load" })' });
  expect(snapshot.origins[0]!.localStorage).toContainEqual({ name: "cart", value: "ada" });
  expect(snapshot.origins).toHaveLength(1);
  expect(notes.join()).toContain("Data of other addresses is not saved: http://127.0.0.1:");
});
