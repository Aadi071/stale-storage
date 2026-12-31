import { SetupError } from "./types.js";

export const CONFIG_FILE = "stale-storage.config.json";

/** Only browsers that are built on Chromium, because the others store and report things in another way. */
export const BROWSERS = ["chromium", "chrome", "msedge"] as const;

export interface Config {
  /** Such as `http://localhost:4173`. */
  baseUrl?: string;
  /** The command that starts the app. Without it, the app has to be running. */
  start?: string;
  /** What has to run in the folder of an old version before it can be started. Only for `save --tag`. */
  prepare?: string;
  /** A module whose default export uses the app: `async (page) => { ... }`. */
  seed?: string;
  /** A module whose default export signs in. */
  login?: string;
  /** A module whose default export has a function for each page that needs more than "no errors". */
  checks?: string;
  pages: string[];
  /** The folder with the snapshots. */
  folder: string;
  /** How many snapshots are enough. */
  keep: number;
  /** The date that the browser shows: a fixed one, or the one on which a snapshot was saved. */
  clock?: string;
  /** Names of entries and fields that must not get into a snapshot, next to those that look like a login. */
  secrets: string[];
  /** Names that look like a login, but are not. */
  notSecrets: string[];
  /** Errors that contain one of these texts do not count. */
  ignoreErrors: string[];
  /** Modules that know how a library stores its data. */
  hints: string[];
  browser: (typeof BROWSERS)[number];
  /** How long to wait for a page, in milliseconds. */
  timeout: number;
  /** How long the app may take to start, in milliseconds. */
  startTimeout: number;
}

export function defaults(): Config {
  return { pages: ["/"], folder: "snapshots", keep: 5, secrets: [], notSecrets: [], ignoreErrors: [], hints: [], browser: "chromium", timeout: 15_000, startTimeout: 60_000 };
}

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isFilled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isFilled);
export const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d\d-\d\d/.test(value) && !Number.isNaN(Date.parse(value));
const isTime = [(value: unknown) => Number.isInteger(value) && (value as number) >= 1000, "a number of milliseconds, 1000 or more"] as const;

const TEXT = [isFilled, "a text"] as const;
const TEXTS = [isTexts, "a list of texts"] as const;

const SETTINGS: Record<string, readonly [(value: unknown) => boolean, string]> = {
  baseUrl: TEXT, start: TEXT, prepare: TEXT, seed: TEXT, login: TEXT, checks: TEXT, folder: TEXT,
  secrets: TEXTS, notSecrets: TEXTS, ignoreErrors: TEXTS, hints: TEXTS,
  pages: [(value) => isTexts(value) && value.length > 0 && value.every((page) => /^\/(?!\/)/.test(page)), 'a list of paths, such as "/cart"'],
  keep: [(value) => Number.isInteger(value) && (value as number) > 0, "a number, 1 or more"],
  clock: [(value) => value === "saved" || isDate(value), 'a date such as "2026-03-01T10:00:00Z", or "saved"'],
  browser: [(value) => BROWSERS.includes(value as Config["browser"]), `one of: ${BROWSERS.join(", ")}`],
  timeout: isTime,
  startTimeout: isTime,
};

export function parseConfig(text: string, file = CONFIG_FILE): Config {
  let given: unknown;
  try {
    given = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new SetupError(`${file} is not valid JSON: ${(error as Error).message}`);
  }
  if (!isObject(given)) throw new SetupError(`${file}: it must be an object`);
  for (const [key, value] of Object.entries(given)) {
    if (key === "$schema") continue;
    const check = Object.hasOwn(SETTINGS, key) ? SETTINGS[key] : undefined;
    if (!check) throw new SetupError(`${file}: unknown setting "${key}"`);
    if (!check[0](value)) throw new SetupError(`${file}: "${key}" must be ${check[1]}`);
  }
  const { $schema: _, ...config } = { ...defaults(), ...given } as Config & { $schema?: string };
  return config;
}
