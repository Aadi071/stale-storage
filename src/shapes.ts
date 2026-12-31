import { readJson } from "./clean.js";
import { decode } from "./encoded.js";
import type { Data, Place, StorageHint } from "./types.js";

/** What kind of value is stored in one place, over all examples of it. */
interface Shape {
  kinds: Set<string>;
  /** Objects that were seen, to tell a field that is always there from one that is there sometimes. */
  objects: number;
  fields: Map<string, { seen: number; shape: Shape }>;
  items?: Shape;
}

interface Entry {
  key: string;
  place: Place;
  value: unknown;
  shape: Shape;
}

/** Ids are different each time, so they say nothing: `draft-8f3a21c9`, `12`. */
const withoutIds = (name: string): string => name.replace(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}|(?<![A-Za-z\d])\d+(?![A-Za-z\d])|(?<![A-Za-z\d])(?=[A-Za-z]*\d)([\da-f]{8,}|[A-Za-z\d]{16,})(?![A-Za-z\d])/gi, "*");

const newShape = (): Shape => ({ kinds: new Set(), objects: 0, fields: new Map() });

function add(shape: Shape, value: unknown, isText = false): Shape {
  const say = (kind: string): void => void shape.kinds.add(isText ? `${kind} as JSON text` : kind);
  if (value === null || value === undefined) return shape; // Nothing is known about it.
  if (typeof value === "string") {
    const inside = /^\s*[[{]/.test(value) ? readJson(value) : undefined;
    if (inside === undefined) say("text");
    else add(shape, inside, true);
  } else if (typeof value === "number") say("a number");
  else if (typeof value === "boolean") say("true or false");
  else if (typeof value === "bigint") say("a big number");
  else if (value instanceof Date) say("a date");
  else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) say("bytes");
  else if (Array.isArray(value) || value instanceof Set) {
    say(Array.isArray(value) ? "a list" : "a set");
    for (const item of value) add((shape.items ??= newShape()), item);
  } else if (Object.prototype.toString.call(value) !== "[object Object]" && !(value instanceof Map)) say(value.constructor.name);
  else if ((JSON as unknown as { isRawJSON(value: unknown): boolean }).isRawJSON(value)) say("a number");
  else {
    say(value instanceof Map ? "a map" : "an object");
    shape.objects++;
    const names = new Set<string>();
    for (const [name, item] of value instanceof Map ? value : Object.entries(value)) {
      const known = typeof name === "string" ? withoutIds(name) : "*";
      const field = shape.fields.get(known) ?? { seen: 0, shape: newShape() };
      shape.fields.set(known, field);
      if (!names.has(known)) field.seen++;
      names.add(known);
      add(field.shape, item);
    }
  }
  return shape;
}

const label = (key: string, place: Place): string =>
  place.kind === "localStorage" ? `localStorage "${key}"` : `IndexedDB "${place.database}", store "${place.store}"${key ? `, "${key}"` : ""}`;

function entriesOf({ localStorage, indexedDB }: Data): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  const put = (key: string, place: Place, value: unknown, shape: (into: Shape) => void): void => {
    const name = label(withoutIds(key), place);
    const entry = entries.get(name) ?? { key, place, value, shape: newShape() };
    entries.set(name, entry);
    shape(entry.shape);
  };
  for (const { name, value } of localStorage) {
    const parsed = readJson(value);
    // `dark` and `"dark"` look the same to people, but JSON.parse only accepts the second one.
    const kind = typeof parsed === "string" ? "text as JSON" : "text";
    put(name, { kind: "localStorage" }, parsed ?? value, (into) => (typeof parsed === "string" || parsed === undefined ? into.kinds.add(kind) : add(into, parsed)));
  }
  for (const { name: database, version, stores } of indexedDB) {
    for (const { name: store, keyPath, keyPathArray, records } of stores) {
      const place: Place = { kind: "indexedDB", database, version, store };
      const isNamed = keyPath === undefined && keyPathArray === undefined;
      for (const { key, value, valueEncoded } of records) {
        const known = value === undefined ? decode(valueEncoded) : value;
        put(isNamed && typeof key === "string" ? key : "", place, known, (into) => add(into, known));
      }
    }
  }
  return entries;
}

export interface Difference {
  text: string;
  /** Names that can show up in an error about it. */
  names: string[];
  /** Another kind of value breaks more than a field that comes or goes. */
  isOtherKind?: boolean;
}

const NAMES = 40;

/** What is stored in another form by this version. Only names and kinds are compared, never values. */
export function compareShapes(old: Data, now: Data, hints: readonly StorageHint[] = []): Difference[] {
  const found: Difference[] = [];
  const [before, after] = [entriesOf(old), entriesOf(now)];
  const versions = new Map(now.indexedDB.map(({ name, version }) => [name, version]));
  for (const { name, version } of old.indexedDB) {
    const current = versions.get(name);
    if (current !== undefined && current !== version) found.push({ text: `IndexedDB "${name}" was version ${version}, is now version ${current}`, names: [name], isOtherKind: true });
  }
  for (const [name, entry] of before) {
    const current = after.get(name);
    if (!current) {
      found.push({ text: `${name} is not saved anymore`, names: [entry.key] });
      continue;
    }
    const [was, is] = [describe(entry, hints), describe(current, hints)];
    if (was && was !== is) found.push({ text: `${name} was saved by ${was}${is ? `, and is now saved by ${is}` : ""}`, names: [entry.key] });
    walk(entry.shape, current.shape, [], (path, text, names) => found.push({ text: `${name}${path.length ? `, at "${path.join(".").replaceAll(".[]", "[]")}",` : ""} ${text}`, names: [entry.key, ...path, ...names], isOtherKind: text.startsWith("was ") }));
  }
  for (const [name, { key }] of after) if (!before.has(name)) found.push({ text: `${name} is new`, names: [key] });
  return found;
}

function walk(was: Shape, is: Shape, path: string[], say: (path: string[], text: string, names: string[]) => void): void {
  if (!was.kinds.size || !is.kinds.size) return;
  if ([...was.kinds].some((kind) => !is.kinds.has(kind))) {
    say(path, `was ${[...was.kinds].join(" or ")}, is now ${[...is.kinds].join(" or ")}`, [...was.fields.keys(), ...is.fields.keys()].slice(0, NAMES));
    return;
  }
  for (const [name, { seen, shape }] of is.fields) {
    const old = was.fields.get(name);
    if (old) walk(old.shape, shape, [...path, name], say);
    // A field that this version leaves out sometimes can be missing in old data too.
    else if (was.objects && seen === is.objects && name !== "*") say([...path, name], "is new", []);
  }
  for (const name of was.fields.keys()) if (is.objects && !is.fields.has(name) && name !== "*") say([...path, name], "is not saved anymore", []);
  if (was.items && is.items) walk(was.items, is.items, [...path, "[]"], say);
}

function describe({ key, value, place }: Entry, hints: readonly StorageHint[]): string | undefined {
  for (const { name, describe } of hints) {
    const known = describe(key, value, place);
    if (known) return `${name}${known.version === undefined ? "" : ` as version ${known.version}`}${known.note ? ` (${known.note})` : ""}`;
  }
  return undefined;
}

/** The ones that a page or its error is about come first. */
export function sortByErrors(differences: readonly Difference[], errors: readonly string[]): string[] {
  const words = new Set(errors.flatMap((error) => error.match(/[\w$-]+/g) ?? []));
  const rank = ({ names, isOtherKind }: Difference): number => (names.some((name) => name.length > 1 && words.has(name)) ? 0 : 2) + (isOtherKind ? 0 : 1);
  return differences.toSorted((a, b) => rank(a) - rank(b)).map(({ text }) => text);
}
