import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { clean, type Rules } from "./clean.js";
import { decode } from "./encoded.js";
import { SetupError, type Data } from "./types.js";

export type Script = (page: Page, context: BrowserContext) => unknown;

export interface Captured {
  data: Data;
  removed: string[];
  lost: string[];
  /** Cookies are never saved. */
  cookies: number;
  /** Other addresses that stored something too. */
  others: string[];
}

export interface CaptureOptions {
  base: URL;
  login?: Script;
  /** Without it, the app is only opened. */
  seed?: Script;
  rules: Rules;
  timeout: number;
}

/** Many apps save with a delay. The data is complete when it stays the same for this long. */
const QUIET = 1000;
const MOST = 10_000;

/** Use the app in a new browser, and take what it has stored. */
export async function capture(browser: Browser, { base, login, seed, rules, timeout }: CaptureOptions): Promise<Captured> {
  const context = await browser.newContext({ baseURL: base.href });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    if (login) await attempt("Signing in", () => login(page, context));
    if (seed) await attempt("The seed script", () => seed(page, context));
    else await attempt("Opening the app", () => page.goto("/"));

    let state = await read(context);
    let lost: Set<string> | undefined;
    for (const end = Date.now() + MOST; ; ) {
      await sleep(QUIET);
      const next = await read(context);
      const isQuiet = JSON.stringify(next.origins) === JSON.stringify(state.origins);
      state = next;
      if (isQuiet || Date.now() > end) lost = await dropLost(context, base, dataOf(state, base));
      if (lost) break;
    }
    const { data, removed } = clean(dataOf(state, base), rules, state.cookies.map(({ value }) => value));
    return { data, removed, lost: [...lost], cookies: state.cookies.length, others: state.origins.map(({ origin }) => origin).filter((origin) => origin !== base.origin) };
  } finally {
    await context.close();
  }
}

type State = { cookies: { value: string }[]; origins: ({ origin: string } & Data)[] };

async function read(context: BrowserContext): Promise<State> {
  try {
    const state = (await context.storageState({ indexedDB: true })) as unknown as State;
    // The browser gives them in another order each time, and then the same data would look like a change.
    for (const { localStorage } of state.origins) localStorage.sort((a, b) => (a.name < b.name ? -1 : 1));
    return state;
  } catch (error) {
    throw new SetupError(`The browser data could not be read: ${firstLine(error)}`);
  }
}

function dataOf({ origins }: State, base: URL): Data {
  const own = origins.find(({ origin }) => origin === base.origin);
  if (!own) return { localStorage: [], indexedDB: [] };
  own.indexedDB ??= [];
  return own;
}

async function attempt(what: string, action: () => unknown): Promise<void> {
  try {
    await action();
  } catch (error) {
    throw new SetupError(`${what} failed: ${firstLine(error)}`);
  }
}

/** The part of a message from Playwright that says what is wrong. */
export function firstLine(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).replace(/\u001B\[[\d;]*m/g, "");
  const [first = "", ...rest] = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const log = rest.indexOf("Call log:");
  const details = (log < 0 ? [] : rest.slice(0, log)).filter((line) => /^(Locator|Expected|Received|Error)\b.*:/.test(line)).map((line) => line.replace(/:\s+/, ": "));
  const waiting = rest.find((line) => line.startsWith("- waiting for "));
  return [first, ...(details.length ? details : waiting ? [waiting.slice(2)] : [])].join(", ").slice(0, 500);
}

/**
 * Playwright turns some values into something else without a word: a Blob or a CryptoKey becomes `{}`, and older
 * versions do that with Map, Set and bytes too. Compare with what is really there, and leave out records that would be wrong,
 * because they never existed for a real user. Undefined when the data changed in between.
 */
async function dropLost(context: BrowserContext, base: URL, data: Data): Promise<Set<string> | undefined> {
  const lost = new Set<string>();
  if (!data.indexedDB.some(({ stores }) => stores.some(({ records }) => records.length))) return lost;
  const page = await context.newPage();
  let real: Record<string, string[]>;
  try {
    // An empty page at the same address, so that the app does not run.
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await page.goto(base.href);
    real = await page.evaluate(readKinds, kindsOf.toString());
  } finally {
    await page.close();
  }
  for (const { name, stores } of data.indexedDB) {
    for (const store of stores) {
      const kinds = real[JSON.stringify([name, store.name])];
      if (kinds?.length !== store.records.length) return undefined;
      const kept = store.records.filter((record, i) => {
        const saved = kindsOf("value" in record ? record.value : decode(record.valueEncoded));
        if (saved === kinds[i]) return true;
        const [was, is] = [JSON.parse(kinds[i]!) as string[], JSON.parse(saved) as string[]];
        const kind = was.find((one, at) => one !== is[at])?.split(" ")[0] ?? "a value";
        lost.add(`IndexedDB "${name}", store "${store.name}": ${kind}`);
        return false;
      });
      store.records.splice(0, store.records.length, ...kept);
    }
  }
  return lost;
}

/** Everything in a value that is not plain JSON, in a fixed order. This runs in the page too, so it uses nothing from outside. */
function kindsOf(given: unknown): string {
  const found: string[] = [];
  const seen = new Set<unknown>();
  const look = (value: unknown): void => {
    if (typeof value === "bigint") found.push("BigInt");
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    const kind = Object.prototype.toString.call(value).slice(8, -1);
    if (kind === "Object" || kind === "Array") {
      for (const item of Object.values(value)) look(item);
    } else if (kind === "Map" || kind === "Set") {
      found.push(`${kind} ${(value as Map<unknown, unknown>).size}`);
      for (const [key, item] of (value as Map<unknown, unknown>).entries()) {
        look(key);
        look(item);
      }
    } else if (kind === "Date") found.push(Number.isNaN(Number(value)) ? "Date without a time" : `Date ${Number(value)}`);
    else found.push(`${kind} ${(value as ArrayBuffer).byteLength ?? ""}`.trim());
  };
  look(given);
  return JSON.stringify(found);
}

async function readKinds(source: string): Promise<Record<string, string[]>> {
  const kinds = (0, eval)(`(${source})`) as (value: unknown) => string;
  const answer = <T>(request: IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const result: Record<string, string[]> = {};
  for (const { name } of await indexedDB.databases()) {
    const db = await answer(indexedDB.open(name!));
    for (const store of db.objectStoreNames) result[JSON.stringify([name, store])] = (await answer(db.transaction(store).objectStore(store).getAll())).map(kinds);
    db.close();
  }
  return result;
}
