import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDate, isObject } from "./config.js";
import { SetupError, type Data, type Snapshot } from "./types.js";

export interface SnapshotFile extends Snapshot {
  /** From the folder of the config file, with `/`. */
  file: string;
}

/** `release/1.2` and `@me/app@1.2.0` cannot be the name of a file. */
export const fileOf = (folder: string, name: string): string => path.posix.join(folder.replaceAll("\\", "/"), `${name.replace(/[^\w.+-]+/g, "-").replace(/^[-.]+/, "") || "snapshot"}.json`);

export const dataOf = ({ origins }: Snapshot): Data => ({ localStorage: origins[0]?.localStorage ?? [], indexedDB: origins[0]?.indexedDB ?? [] });

/** Whether the values need Playwright's own form, which older versions cannot read. */
export const hasEncoded = ({ indexedDB }: Data): boolean => indexedDB.some(({ stores }) => stores.some(({ records }) => records.some((record) => record.valueEncoded !== undefined || record.keyEncoded !== undefined)));


/** The snapshots asked for by name, or all of them when no name is given. A name without a snapshot is an error that lists the snapshots that exist. */
export function pickSnapshots(snapshots: readonly SnapshotFile[], names: readonly string[] = []): SnapshotFile[] {
  if (!names.length) return [...snapshots];
  const existing = snapshots.map(({ name }) => name);
  const unknown = names.filter((name) => !existing.includes(name));
  if (unknown.length) throw new SetupError(`There is no snapshot ${unknown.map((name) => `"${name}"`).join(", ")}. The snapshots are: ${existing.join(", ") || "none"}`);
  const wanted = new Set(names);
  return snapshots.filter(({ name }) => wanted.has(name));
}

export function writeSnapshot(dir: string, file: string, snapshot: Snapshot): void {
  const full = path.resolve(dir, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, `${JSON.stringify(snapshot, null, 2)}\n`);
}

export function readSnapshot(dir: string, file: string): SnapshotFile {
  let given: unknown;
  try {
    given = JSON.parse(readFileSync(path.resolve(dir, file), "utf8"));
  } catch (error) {
    throw new SetupError(`Could not read the snapshot ${file}: ${(error as Error).message}`);
  }
  if (!isObject(given) || typeof given.name !== "string" || !isDate(given.date) || !Array.isArray(given.origins)) throw new SetupError(`${file} is not a snapshot of stale-storage`);
  if (given.format !== 1) throw new SetupError(`${file} was made by a newer stale-storage. Update it: npm install -D stale-storage@latest`);
  return { ...(given as unknown as Snapshot), file };
}

/** All snapshots, the newest first. */
export function readSnapshots(dir: string, folder: string): SnapshotFile[] {
  const full = path.resolve(dir, folder);
  const files = existsSync(full) ? readdirSync(full).filter((name) => name.endsWith(".json")) : [];
  return files.map((name) => readSnapshot(dir, path.posix.join(folder.replaceAll("\\", "/"), name))).sort((a, b) => compareVersions(b.name, a.name) ?? (Date.parse(b.date) - Date.parse(a.date) || (a.name < b.name ? 1 : -1)));
}

/** Undefined when one of them is not a version. */
function compareVersions(one: string, other: string): number | undefined {
  const [a, b] = [one, other].map((name) => /(?:^|[^\d.])v?(\d+)\.(\d+)(?:\.(\d+))?(-[\w.]+)?$/.exec(name));
  if (!a || !b) return undefined;
  for (let i = 1; i <= 3; i++) if (Number(a[i] ?? 0) !== Number(b[i] ?? 0)) return Number(a[i] ?? 0) - Number(b[i] ?? 0);
  // 2.0.0-beta.1 comes before 2.0.0.
  return a[4] === b[4] ? 0 : !a[4] ? 1 : !b[4] ? -1 : a[4].localeCompare(b[4], "en", { numeric: true });
}
