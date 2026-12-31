import { decode, mapEncoded, mapPlain, type Change, type Path } from "./encoded.js";
import type { Data, Store, StoredRecord } from "./types.js";

export interface Rules {
  /** Names that count as a login too. */
  secrets: readonly string[];
  /** Names that do not. */
  notSecrets: readonly string[];
}

export interface Cleaned {
  data: Data;
  /** What was taken out, without its value. */
  removed: string[];
}

/** Such as `accessToken`, `sb-abc-auth-token`, `api_key`. Any text with such a name is taken out. */
const SURE = /(^| )(tokens?|jwt|passw(or)?d|pwd|passphrase|passcode|secrets?|credentials?|bearer|authorization|[cx]srf|api ?key|access key|private key|recovery codes?)( |$)/;
/** These names are also used for harmless things, so the text has to look random too. */
const MAYBE = /(^| )(auth|sess|session|sid|sso|oauth|signature|login|otp)( |$)/;
/** Known by their look, whatever the name is: JWT and JWE, private keys, and tokens of well-known services. */
const LOOKS = /^(bearer |basic )?(eyJ[\w-]+(\.[\w-]*){2,4}|(gh[pousr]_|github_pat_|glpat-|npm_|sk-|[sr]k_(live|test)_|xox[abeprs]-|ya29\.|AKIA)[\w.-]{10,})$|-----BEGIN [A-Z ]*PRIVATE KEY|[?&#](access_|refresh_|id_)?token=[^&\s]/i;
/** A shorter one could be an ordinary word somewhere else. */
const LEAST = 16;

const words = (name: string): string => name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[^A-Za-z\d]+/g, " ").trim().toLowerCase();
const isRandom = (text: string): boolean => text.length >= LEAST && /^[\w+/=.:~%-]+$/.test(text) && /\d/.test(text) && /[a-z]/i.test(text) && Number.isNaN(Date.parse(text));

/** Items of a list have the name of the list. */
const nameOf = (path: Path): string => path.findLast((part) => part !== "[]") ?? "";

function isSecret(text: string, path: Path, { secrets, notSecrets }: Rules, known: ReadonlySet<string>): boolean {
  if (!text) return false;
  if (path.some((part) => secrets.includes(part))) return true;
  if (path.some((part) => notSecrets.includes(part))) return false;
  const name = words(nameOf(path));
  return SURE.test(name) || LOOKS.test(text) || (MAYBE.test(name) && isRandom(text)) || known.has(text) || [...known].some((one) => text.includes(one));
}

/** Numbers stay as they were written. `12345678901234567890` would get other digits otherwise. */
export function readJson(text: string): unknown {
  const { rawJSON } = JSON as unknown as { rawJSON(text: string): unknown };
  try {
    return JSON.parse(text, ((_key: string, value: unknown, { source }: { source: string }) => (typeof value === "number" && String(value) !== source ? rawJSON(source) : value)) as (key: string, value: unknown) => unknown);
  } catch {
    return undefined;
  }
}

/** Apps often keep JSON inside of a text, sometimes twice. Look into it. */
function insideJson(text: string, path: Path, change: Change): string {
  if (/^\s*[[{"]/.test(text)) {
    const value = readJson(text);
    if (value !== undefined) {
      const next = mapPlain(value, path, (inner, at) => insideJson(inner, at, change));
      return next === value ? text : JSON.stringify(next);
    }
  }
  return change(text, path);
}

/** Take out what looks like a login. Everything else stays as it is, to the byte. */
export function clean(given: Data, rules: Rules, cookies: readonly string[] = []): Cleaned {
  // The same token can be stored again under a harmless name, so what was found once is searched everywhere.
  const known = new Set(cookies.filter(isRandom));
  let before: number;
  let result: Cleaned;
  do {
    before = known.size;
    result = cleanOnce(given, rules, known);
  } while (known.size > before);
  return result;
}

function cleanOnce({ localStorage, indexedDB }: Data, rules: Rules, known: Set<string>): Cleaned {
  const removed = new Set<string>();
  /** Every place that was emptied, so that a record with an emptied key can be left out. */
  let emptied: Path[] = [];
  const change = (where: string, skip: number): Change => (text, path) => {
    if (!isSecret(text, path, rules, known)) return text;
    if (isRandom(text)) known.add(text);
    emptied.push(path);
    const at = path.slice(skip).join(".").replaceAll(".[]", "[]");
    removed.add(at ? `${where}, at "${at}"` : where);
    return "";
  };
  const data: Data = {
    localStorage: localStorage.flatMap(({ name, value }) => {
      const next = insideJson(value, [name], change(`localStorage "${name}"`, 1));
      // An app that signs out takes the whole entry away. An empty one would be something that never existed.
      return next === "" && value !== "" || (next === '""' && value !== '""') ? [] : [{ name, value: next }];
    }),
    indexedDB: indexedDB.map((database) => ({
      ...database,
      stores: database.stores.map((store) => ({
        ...store,
        records: store.records.flatMap((record): StoredRecord[] => {
          emptied = [];
          const { key = decode(record.keyEncoded) } = record;
          // In a store without a key path, the key is the name: { accessToken: "eyJ…" }
          const start: Path = typeof key === "string" ? [key] : [];
          const where = `IndexedDB "${database.name}", store "${store.name}"`;
          const inside: Change = (text, path) => insideJson(text, path, change(where, 0));
          const next = { ...record };
          if ("value" in record) next.value = mapPlain(record.value, start, inside);
          else next.valueEncoded = mapEncoded(record.valueEncoded, start, inside);
          if (typeof key === "string" && isSecret(key, [], rules, known)) {
            removed.add(`${where}, one record`);
            return [];
          }
          const isWhole = emptied.some((path) => path.length === start.length);
          return isWhole || emptied.some((path) => isKey(store, path.slice(start.length))) ? [] : [next];
        }),
      })),
    })),
  };
  return { data, removed: [...removed] };
}

/** Two records with the same empty key could not be loaded again. */
function isKey({ keyPath, keyPathArray = [], indexes }: Store, path: Path): boolean {
  const unique = indexes.filter((index) => index.unique);
  const keys = [keyPath, ...keyPathArray, ...unique.flatMap((index) => [index.keyPath, ...(index.keyPathArray ?? [])])];
  return keys.includes(path.filter((part) => part !== "[]").join("."));
}

export const isEmpty = ({ localStorage, indexedDB }: Data): boolean => !localStorage.length && indexedDB.every(({ stores }) => stores.every(({ records }) => !records.length));
