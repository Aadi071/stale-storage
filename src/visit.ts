import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContextOptions, ConsoleMessage, Page } from "@playwright/test";
import { firstLine, type Script } from "./capture.js";
import type { Data, Failure, Kind } from "./types.js";

/** A check gets the page after it was opened, and the snapshot that is in the browser. Null: data from this version. */
export type Check = (page: Page, info: { snapshot: { name: string; date: string } | null }) => unknown;

export interface VisitOptions {
  base: URL;
  /** Path of the page. */
  path: string;
  /** What is in the browser before. Without it, the browser is empty. */
  data?: Data;
  login?: Script;
  check?: Check;
  snapshot?: { name: string; date: string };
  clock?: string;
  timeout: number;
  ignoreErrors: readonly string[];
}

export interface Visit {
  failures: Failure[];
  /** Where the page ended, when that is another path. */
  ended?: string;
}

/** The page counts as finished when nothing has moved for this long. */
const QUIET = 1000;
/** Some pages never stop moving. */
const MOST = 5000;
/** A page that needs longer for a simple answer hangs. */
const ANSWER = 5000;

export const contextOf = (base: URL, data: Data | undefined): BrowserContextOptions => ({
  baseURL: base.href,
  // The data gets the address of today, whatever the address was when it was saved.
  ...(data && { storageState: { cookies: [], origins: [{ origin: base.origin, ...data }] } }),
});

/** Open one page in a new browser with this data, and collect what goes wrong. */
export async function visit(browser: Browser, { base, path, data, login, check, snapshot, clock, timeout, ignoreErrors }: VisitOptions): Promise<Visit> {
  const context = await browser.newContext(contextOf(base, data));
  try {
    if (clock !== undefined) await context.clock.setSystemTime(new Date(clock));
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    const failures: Failure[] = [];
    const fail = (kind: Kind, message: string): void => {
      if (message && !ignoreErrors.some((text) => message.includes(text)) && !failures.some((one) => one.message === message)) failures.push({ kind, message });
    };
    if (login) {
      try {
        await login(page, context);
      } catch (error) {
        fail("signIn", firstLine(error));
        return { failures };
      }
    }

    let busy = 0;
    let hasCrashed = false;
    page.on("request", () => busy++);
    page.on("requestfinished", () => busy--);
    page.on("requestfailed", () => busy--);
    page.on("crash", () => (hasCrashed = true));
    page.on("pageerror", (error) => fail("error", oneLine(error.name && error.name !== "Error" ? `${error.name}: ${error.message}` : error.message || String(error))));
    const said: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") said.push(consoleError(message, base));
    });

    const opened = await page.goto(path, { timeout }).then(
      (response) => {
        const status = response?.status() ?? 200;
        if (status >= 400) fail("load", `The page answered with status ${status}`);
        return true;
      },
      (error) => {
        fail("load", firstLine(error).replace(/^page\.goto: /, "").replace(/ exceeded\..*$/, " exceeded").replace(/ at https?:.*$/, ""));
        return false;
      },
    );
    let ended: string | undefined;
    if (opened) {
      const state = await settle(page, () => busy, () => hasCrashed, timeout);
      if (state === "stuck") fail("stuck", hasCrashed ? "The page crashed" : "The page does not react anymore");
      else {
        if (state === "loading") fail("loading", `The page still shows that it is loading after ${timeout / 1000} seconds`);
        if (await inTime(page.evaluate(isBlank), false)) fail("blank", "The page shows nothing");
        if (check) {
          try {
            await check(page, { snapshot: snapshot ?? null });
          } catch (error) {
            fail("check", firstLine(error));
          }
        }
        const now = new URL(page.url());
        const plain = (name: string): string => name.replace(/\/$/, "");
        if (!check && now.origin === base.origin && plain(now.pathname) !== plain(new URL(path, base).pathname)) ended = now.pathname;
        else if (!check && now.origin !== base.origin) ended = now.origin;
      }
    }
    // Frameworks often report an error twice. The uncaught one is enough.
    for (const message of said) if (!failures.some((one) => message.includes(one.message))) fail("console", message);
    return { failures, ...(ended !== undefined && { ended }) };
  } finally {
    await context.close();
  }
}

const oneLine = (text: string): string => text.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 2).join(" ").slice(0, 300);

function consoleError(message: ConsoleMessage, base: URL): string {
  const text = message.text();
  if (text.startsWith("Failed to load resource")) {
    const url = URL.canParse(message.location().url) ? new URL(message.location().url) : base;
    const status = /status of (\d+)/.exec(text)?.[1];
    // Whether an outside server can be reached has nothing to do with the data in the browser.
    if (!status && url.origin !== base.origin) return "";
    return `${url.origin === base.origin ? "" : url.origin}${url.pathname} ${status ? `answered with status ${status}` : "could not be loaded"}`;
  }
  // The first line of an error. The next ones are the places in the code. React starts with a pattern such as "%o".
  return (text.split("\n").map((line) => line.replace(/^(%\w\s*)+/, "").trim()).find((line) => line && !line.startsWith("at ")) ?? "").slice(0, 300);
}

function isBlank(): boolean {
  const { body } = document;
  return !body || (!body.innerText.trim() && !body.querySelector("img, svg, canvas, video, iframe, object, embed, input, textarea, select, button"));
}

/** Whether the page says that it is loading. Reading a big database can take seconds in which nothing else moves. */
function isLoading(): boolean {
  const isSeen = (element: Element): boolean => element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  if ([...document.querySelectorAll('[aria-busy="true"], [role="progressbar"]:not([aria-valuenow]), progress:not([value])')].some(isSeen)) return true;
  // Only a short text that stands alone, because an article can be about loading.
  const texts = document.createTreeWalker(document.body ?? document, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    if (/^\s*((loading|initiali[sz]ing|please wait)\b[^.…]{0,60}(\.{2,3}|…)|loading|please wait\.?|(?:加载中|正在加载|请稍候)[。.…]{0,3})\s*$/iu.test(node.nodeValue!) && node.parentElement && !node.parentElement.closest("script, style, button, option") && isSeen(node.parentElement)) return true;
  }
  return false;
}

/** Wait until nothing is loading and the page stays the same. "stuck" when it does not answer. */
async function settle(page: Page, busy: () => number, hasCrashed: () => boolean, timeout: number): Promise<"ready" | "loading" | "stuck"> {
  const start = Date.now();
  let [last, since, loading] = ["", start, false];
  for (; Date.now() - start < (loading ? timeout : MOST); await sleep(100)) {
    if (hasCrashed()) return "stuck";
    // While the page moves on to another address, there is no answer. That is a change too.
    const now = await inTime(page.evaluate(() => `${location.href} ${document.getElementsByTagName("*").length} ${document.body?.innerText ?? ""}`).catch(() => `moving ${Date.now()}`), undefined);
    if (now === undefined) return "stuck";
    loading = await inTime(page.evaluate(isLoading), false);
    if (now !== last || loading || busy() > 0) [last, since] = [now, Date.now()];
    else if (Date.now() - since >= QUIET) return "ready";
  }
  return loading ? "loading" : "ready";
}

function inTime<T, U>(answer: Promise<T>, otherwise: U): Promise<T | U> {
  return Promise.race([answer.catch(() => otherwise), sleep(ANSWER, otherwise, { ref: false })]);
}
