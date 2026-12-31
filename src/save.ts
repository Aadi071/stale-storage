import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { runOnce, startApp } from "./app.js";
import { launch } from "./browser.js";
import { capture, type Captured, type CaptureOptions } from "./capture.js";
import { loadLogin, loadSeed, type Options } from "./check.js";
import { isEmpty } from "./clean.js";
import { baseOf } from "./guard.js";
import { fileOf, readSnapshots, writeSnapshot } from "./snapshot.js";
import { openTag, type OldVersion } from "./tag.js";
import { SetupError, type Data, type Snapshot } from "./types.js";

export interface SaveOptions extends Options {
  /** The version, such as `v1.2.0`. Default: the one in package.json. */
  name?: string;
  /** Build and start the version with this git tag, instead of the files that are here. */
  tag?: string;
  /** Replace a snapshot that is there. */
  force?: boolean;
}

export interface Saved {
  file: string;
  snapshot: Snapshot;
  /** Files that can be deleted, because there are more than `keep`. */
  removable: string[];
  notes: string[];
}

const BIG = 1_000_000;

/** Use the app as the seed script says, and write what it stored into a file. */
export async function save({ config, dir, name = undefined, tag, force = false, allowHosts = [], headed = false, onProgress = () => {} }: SaveOptions): Promise<Saved> {
  const base = baseOf(config.baseUrl, allowHosts);
  const version = name ?? tag ?? versionOf(dir);
  const file = fileOf(config.folder, version);
  if (!force && existsSync(path.resolve(dir, file))) throw new SetupError(`${file} is already there. A snapshot should stay as that version made it. To replace it, add --force`);
  if (tag !== undefined && !config.start) throw new SetupError('--tag needs "start", the command that starts the app');
  const [login, seed] = [await loadLogin(config, dir), await loadSeed(config, dir)];
  if (!seed) throw new SetupError('Set "seed" to a script that uses the app: export default async (page) => { … }\nWithout it, there is nothing to save');

  let old: OldVersion | undefined;
  let captured: Captured;
  let opened: Data;
  let playwright: string;
  try {
    if (tag !== undefined) {
      old = await openTag(dir, tag);
      if (config.prepare) {
        onProgress(`Preparing ${tag}: ${config.prepare}`);
        await runOnce(config.prepare, old.dir, { STALE_STORAGE_PROJECT: path.resolve(dir) });
      }
    }
    if (config.start) onProgress(`Starting ${version}: ${config.start}`);
    const app = await startApp(config.start, old?.dir ?? dir, base, config.startTimeout);
    try {
      const { browser, version } = await launch(dir, config.browser, headed);
      playwright = version;
      try {
        onProgress(`Running ${config.seed}`);
        const options: CaptureOptions = { base, login, seed, rules: config, timeout: config.timeout };
        captured = await capture(browser, options);
        opened = (await capture(browser, { ...options, seed: (page) => page.goto("/") })).data;
      } finally {
        await browser.close();
      }
    } finally {
      await app.stop();
    }
  } finally {
    await old?.remove();
  }

  const { data, removed, lost, cookies, others } = captured;
  if (isEmpty(data)) {
    const why = lost.length ? `Playwright cannot save what the app stored: ${lost.join("; ")}` : removed.length || cookies ? "Only a login was stored, and that is never saved" : `The seed script ${config.seed} did not make the app store anything in localStorage or IndexedDB`;
    throw new SetupError(`Nothing was saved, because the snapshot would be empty, and an empty one always passes.\n${why}`);
  }
  const snapshot: Snapshot = { format: 1, name: version, date: old?.date ?? new Date().toISOString(), playwright, removed, lost, cookies: [], origins: [{ origin: base.origin, localStorage: data.localStorage, indexedDB: data.indexedDB }] };
  writeSnapshot(dir, file, snapshot);

  const notes: string[] = [];
  if (without(data) === without(opened)) notes.push(`Only opening the app stores the same data, so ${config.seed} seems to add nothing. Let it change a setting or fill something in`);
  if (lost.length) notes.push(`Playwright cannot save some values, so these records are not in the snapshot: ${lost.join("; ")}`);
  if (others.length) notes.push(`Data of other addresses is not saved: ${others.join(", ")}`);
  const size = JSON.stringify(snapshot).length;
  if (size > BIG) notes.push(`The snapshot has ${(size / BIG).toFixed(1)} MB, which is a lot for a file in git. A seed script with less data is enough`);
  return { file, snapshot, removable: readSnapshots(dir, config.folder).slice(config.keep).map((one) => one.file), notes };
}

/** Ids and times are different each time. */
const without = (data: Data): string => JSON.stringify(data).replace(/(?=[A-Za-z-]*\d)[\w-]{8,}/g, "#");

function versionOf(dir: string): string {
  let version: unknown;
  try {
    ({ version } = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { version?: unknown });
  } catch {}
  if (typeof version !== "string") throw new SetupError("There is no version in package.json. Give a name: npx stale-storage save v1.2.0");
  return `v${version}`;
}
