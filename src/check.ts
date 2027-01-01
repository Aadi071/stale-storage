import type { Browser } from "@playwright/test";
import { startApp } from "./app.js";
import { isOlder, launch, loadScript } from "./browser.js";
import { capture, firstLine, type Script } from "./capture.js";
import { isEmpty } from "./clean.js";
import { isObject, type Config } from "./config.js";
import { baseOf } from "./guard.js";
import { HINTS } from "./hints.js";
import { compareShapes, sortByErrors } from "./shapes.js";
import { dataOf, hasEncoded, pickSnapshots, readSnapshots, type SnapshotFile } from "./snapshot.js";
import { SetupError, type Control, type Data, type Failure, type Problem, type Report, type SnapshotResult, type StorageHint } from "./types.js";
import { visit, type Check, type Visit, type VisitOptions } from "./visit.js";

export interface Options {
  config: Config;
  /** Files in the config are found from here, and so is Playwright. */
  dir: string;
  /** Hosts other than this computer that may be used. */
  allowHosts?: readonly string[];
  /** Show the browser. */
  headed?: boolean;
  /** Only check the snapshots with these names. All of them when it is empty. */
  names?: readonly string[];
  /** What happens, for people who wait. */
  onProgress?(text: string): void;
}

/** Without a login, several pages can be open at the same time. With one, the same account would be used twice. */
const LANES = 4;

export const isScript = (given: unknown): given is Script => typeof given === "function";
export const loadLogin = ({ login }: Config, dir: string): Promise<Script | undefined> => loadScript(login, dir, "login script", isScript, "async (page) => { … }");
export const loadSeed = ({ seed }: Config, dir: string): Promise<Script | undefined> => loadScript(seed, dir, "seed script", isScript, "async (page) => { … }");

export async function check({ config, dir, allowHosts = [], headed = false, names = [], onProgress = () => {} }: Options): Promise<Report> {
  const base = baseOf(config.baseUrl, allowHosts);
  const all = readSnapshots(dir, config.folder);
  if (!all.length) throw new SetupError(`There is no snapshot in ${config.folder} yet. Make the first one with: npx stale-storage save\nOr from an older version that has a git tag: npx stale-storage save --tag v1.2.0`);
  const snapshots = pickSnapshots(all, names);
  const skipped = all.filter((one) => !snapshots.includes(one)).map(({ name }) => name);
  const [login, seed] = [await loadLogin(config, dir), await loadSeed(config, dir)];
  const isChecks = (given: unknown): boolean => isObject(given) && Object.entries(given).every(([page, one]) => page.startsWith("/") && typeof one === "function");
  const checks = (await loadScript<Record<string, Check>>(config.checks, dir, "file with checks", isChecks, '{ "/cart": async (page) => { … } }')) ?? {};
  const hints = [...HINTS, ...(await Promise.all(config.hints.map((file) => loadHints(file, dir)))).flat()];
  const pages = [...new Set([...config.pages, ...Object.keys(checks)])];

  if (config.start) onProgress(`Starting the app: ${config.start}`);
  const app = await startApp(config.start, dir, base, config.startTimeout);
  try {
    const { browser, version } = await launch(dir, config.browser, headed);
    try {
      return await compare(browser, { config, base, login, seed, checks, hints, pages, snapshots, skipped, version, onProgress });
    } finally {
      await browser.close();
    }
  } finally {
    await app.stop();
  }
}

interface Around {
  config: Config;
  base: URL;
  login: Script | undefined;
  seed: Script | undefined;
  checks: Record<string, Check>;
  hints: StorageHint[];
  pages: string[];
  snapshots: SnapshotFile[];
  /** Snapshots that were saved but not checked, because other names were asked for. */
  skipped: string[];
  version: string;
  onProgress(text: string): void;
}

async function compare(browser: Browser, { config, base, login, seed, checks, hints, pages, snapshots, skipped, version, onProgress }: Around): Promise<Report> {
  const notes: string[] = [];
  if (skipped.length) notes.push(`Only some snapshots were checked: ${snapshots.map(({ name }) => name).join(", ")}. Not checked: ${skipped.join(", ")}`);
  const fixed = config.clock === "saved" ? undefined : config.clock;
  const common = { base, login, timeout: config.timeout, ignoreErrors: config.ignoreErrors };
  const open = (path: string, extra: Partial<VisitOptions> = {}): Promise<Visit> => visit(browser, { ...common, path, clock: fixed, ...extra });
  const lanes = login ? 1 : LANES;
  const openAll = async (one: (path: string) => Promise<Visit>, some = pages): Promise<Map<string, Visit>> => new Map(await inLanes(lanes, some, async (path) => [path, await one(path)] as const));

  onProgress("Opening the pages with an empty browser");
  const empty = await openAll((path) => open(path));
  const signIn = [...empty.values()].flatMap(({ failures }) => failures).find(({ kind }) => kind === "signIn");
  if (signIn) throw new SetupError(`Signing in with ${config.login} fails with an empty browser: ${signIn.message}`);

  // Data that this version makes shows whether a page or a check is broken for everyone who has data.
  let newData: Data | undefined;
  if (seed) {
    onProgress("Making new data with the seed script");
    try {
      const { data } = await capture(browser, { base, login, seed, rules: config, timeout: config.timeout });
      if (isEmpty(data)) notes.push(`The seed script ${config.seed} saves nothing in this version, so old data could not be compared with new data`);
      else newData = data;
    } catch (error) {
      if (!(error instanceof SetupError)) throw error;
      notes.push(`Old data could not be compared with new data. With this version, ${error.message[0]!.toLowerCase()}${error.message.slice(1)}`);
    }
  } else notes.push('There is no "seed" script, so old data could not be compared with new data');
  const data = newData;
  const fresh = data && (await openAll((path) => open(path, { data, check: checks[path] })));

  const results: SnapshotResult[] = [];
  const opened = new Map<string, string[]>();
  const remember = (who: string, visits: Map<string, Visit>): void => {
    for (const [page, { ended }] of visits) if (ended !== undefined) opened.set(JSON.stringify([page, ended]), [...(opened.get(JSON.stringify([page, ended])) ?? []), who]);
  };
  remember("an empty browser", empty);
  if (fresh) remember("new data", fresh);

  for (const snapshot of snapshots) {
    const { name, date, file } = snapshot;
    onProgress(`Opening the pages with data from ${name}`);
    const old = dataOf(snapshot);
    const result: SnapshotResult = { name, date, file, status: "ok", problems: [], unchecked: [], changes: [] };
    results.push(result);
    const unusable = isEmpty(old)
      ? "There is no data in this snapshot, so it proves nothing. Make it again with a seed script that uses the app"
      : hasEncoded(old) && isOlder(version, snapshot.playwright)
        ? `It was saved with Playwright ${snapshot.playwright}, and ${version} may not read it correctly. Update Playwright`
        : undefined;
    if (unusable) {
      result.unchecked.push({ page: null, reason: unusable });
      result.status = "unchecked";
      continue;
    }
    const clock = config.clock === "saved" ? date : fixed;
    const openOld = (path: string): Promise<Visit> => open(path, { data: old, check: checks[path], snapshot: { name, date }, clock });
    let visits: Map<string, Visit>;
    try {
      visits = await openAll(openOld);
    } catch (error) {
      if (!/setting storage state|restore IndexedDB/.test((error as Error).message)) throw error;
      result.unchecked.push({ page: null, reason: `The data could not be put into the browser: ${firstLine(error)}` });
      result.status = "unchecked";
      continue;
    }
    remember(`data from ${name}`, visits);
    const onlyOld = (page: string): Failure[] => visits.get(page)!.failures.filter((one) => ![empty, fresh].some((visits) => visits && has(visits.get(page)!, one)));
    // An error can come by chance, such as a lost connection. It only counts when it comes again, and only with old data.
    const suspects = pages.filter((page) => onlyOld(page).length);
    const [second, controls] = [await openAll(openOld, suspects), await openAll((path) => open(path, { clock }), suspects)];
    for (const [page, { failures }] of visits) {
      const [e, f] = [empty.get(page)!, fresh?.get(page)];
      let found = onlyOld(page);
      if (found.length) {
        const [again, control] = [second.get(page)!, controls.get(page)!];
        const byChance = found.filter((one) => !has(again, one));
        found = found.filter((one) => has(again, one) && !has(control, one));
        notes.push(...byChance.map(({ message }) => `${page} with data from ${name}: this error came once, but not again, so it does not count: ${message}`));
      }
      result.problems.push(...found.map((one): Problem => ({ page, ...one, worksWith: [...(one.kind === "check" ? [] : (["empty"] as const)), ...(f ? (["new"] as const) : [])] })));
      const broken = failures.filter((one) => !found.includes(one) && isSerious(one));
      const [withEmpty, withNew] = [broken.some((one) => has(e, one)), broken.find((one) => f && has(f, one))];
      if (withEmpty) result.unchecked.push({ page, reason: "It fails with an empty browser too, so old data is not the cause" });
      else if (withNew) result.unchecked.push({ page, reason: withNew.kind === "check" ? "The check fails with new data too, so old data is not the cause" : "It fails with new data too, so old data is not the cause" });
      else if (!found.length && e.failures.some(isSerious)) result.unchecked.push({ page, reason: "It fails with an empty browser, so it could not be compared" });
    }
    if (data) result.changes = sortByErrors(compareShapes(old, data, hints), result.problems.flatMap(({ page, message }) => [page, message]));
    result.status = result.problems.length ? "failed" : result.unchecked.length ? "unchecked" : "ok";
    if (result.problems.length) {
      if (snapshot.lost?.length) notes.push(`Some data of ${name} is not in the snapshot, because Playwright cannot save it: ${snapshot.lost.join("; ")}`);
      // New data goes through the same cleaning, so with it a missing login cannot look like old data.
      if (snapshot.removed?.length && !login && !data) notes.push(`The login was taken out of ${name}. If its pages need one, set "login"`);
    }
  }

  for (const [page, { failures }] of empty) {
    if (failures.some(({ kind }) => kind === "loading")) notes.push(`${page} does not finish loading with an empty browser either, so what comes later was not seen`);
  }
  for (const [key, who] of opened) {
    const [page, ended] = JSON.parse(key) as [string, string];
    const isAlways = who.length === 1 + (fresh ? 1 : 0) + results.filter(({ unchecked }) => !unchecked.some((one) => one.page === null)).length;
    notes.push(isAlways ? `${page} always leads to ${ended}, so ${page} itself was not checked` : `${page} leads to ${ended} with ${who.join(" and ")}`);
  }
  return {
    baseUrl: base.origin,
    snapshots: results,
    empty: controlOf(empty),
    new: fresh ? controlOf(fresh) : null,
    removable: snapshots.slice(config.keep).map(({ file }) => file),
    notes,
  };
}

/** Many apps always have some errors in the console, or a corner that is always loading. Those only count when they come with old data. */
const isSerious = ({ kind }: Failure): boolean => kind !== "console" && kind !== "loading";
/** The same mistake can name another id each time. */
const signature = ({ kind, message }: Failure): string => `${kind} ${message.replace(/[\w-]*\d[\w-]*/g, "#")}`;
const has = ({ failures }: Visit, one: Failure): boolean => failures.some((other) => signature(other) === signature(one));

function controlOf(visits: Map<string, Visit>): Control {
  const problems = [...visits].flatMap(([page, { failures }]) => failures.filter(isSerious).map((one) => ({ page, ...one })));
  return { status: problems.length ? "failed" : "ok", problems };
}

async function inLanes<T, R>(lanes: number, items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]!);
    }
  };
  // All of them have to end before the browser is closed, also when one fails.
  const done = await Promise.allSettled(Array.from({ length: Math.min(lanes, items.length) }, lane));
  const failed = done.find((one) => one.status === "rejected");
  if (failed) throw failed.reason;
  return results;
}

async function loadHints(file: string, dir: string): Promise<StorageHint[]> {
  const isHint = (one: unknown): boolean => isObject(one) && typeof one.name === "string" && typeof one.describe === "function";
  const given = await loadScript<StorageHint | StorageHint[]>(file, dir, "hint", (one) => [one].flat().every(isHint), "{ name, describe(key, value, place) { … } }");
  return [given!].flat();
}
