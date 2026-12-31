/** A stored record as Playwright writes it. Anything that JSON does not know is in the "Encoded" ones. */
export interface StoredRecord {
  key?: unknown;
  keyEncoded?: unknown;
  value?: unknown;
  valueEncoded?: unknown;
}

export interface Store {
  name: string;
  autoIncrement: boolean;
  keyPath?: string;
  keyPathArray?: string[];
  indexes: { name: string; keyPath?: string; keyPathArray?: string[]; unique: boolean; multiEntry: boolean }[];
  records: StoredRecord[];
}

export interface Database {
  name: string;
  version: number;
  stores: Store[];
}

/** What one address has stored in the browser. */
export interface Data {
  localStorage: { name: string; value: string }[];
  indexedDB: Database[];
}

/** One file. It has the parts of Playwright's `storageState`, so Playwright can load it too. */
export interface Snapshot {
  format: 1;
  /** The version that made it, such as `v1.2.0`. */
  name: string;
  date: string;
  /** The version of Playwright that saved it. An older one may not be able to read it. */
  playwright: string;
  /** What was taken out because it looks like a login. */
  removed: string[];
  /** What Playwright cannot save. */
  lost: string[];
  /** Always empty. Playwright needs it. */
  cookies: [];
  origins: ({ origin: string } & Data)[];
}

export const KINDS = {
  signIn: "signing in fails",
  load: "the page does not load",
  stuck: "the page does not react",
  blank: "the page shows nothing",
  loading: "the page does not finish loading",
  error: "an error that the app did not catch",
  check: "a check of your own fails",
  console: "an error in the console",
} as const;
export type Kind = keyof typeof KINDS;

export interface Failure {
  kind: Kind;
  message: string;
}

export interface Problem extends Failure {
  page: string;
  /** What works, and so makes old data the likely cause. */
  worksWith: ("empty" | "new")[];
}

/** How the pages did with an empty browser, or with data that this version made. */
export interface Control {
  status: "ok" | "failed";
  problems: (Failure & { page: string })[];
}

export interface SnapshotResult {
  name: string;
  date: string;
  file: string;
  /** "failed" when old data is the likely cause. "unchecked" when nothing is known about at least one page. */
  status: "ok" | "failed" | "unchecked";
  problems: Problem[];
  /** Pages that fail without old data too, or a snapshot that cannot be used. */
  unchecked: { page: string | null; reason: string }[];
  /** Stored entries that look different in this version. A hint, and not a proof. */
  changes: string[];
}

export interface Report {
  baseUrl: string;
  snapshots: SnapshotResult[];
  empty: Control;
  /** Null when there is no seed script, or when it does not work with this version. */
  new: Control | null;
  /** Files that can be deleted, because there are more than `keep`. */
  removable: string[];
  notes: string[];
}

/** Where an entry is stored. */
export type Place = { kind: "localStorage" } | { kind: "indexedDB"; database: string; version: number; store: string };

/** Knows how a library stores its data. */
export interface StorageHint {
  /** Name of the library. */
  name: string;
  /** Explain a stored entry, such as its saved version number. Null when it is not from this library. */
  describe(key: string, value: unknown, place: Place): { version?: string; note?: string } | null;
}

/** A problem the user can fix. Shown without a stack trace. */
export class SetupError extends Error {}
