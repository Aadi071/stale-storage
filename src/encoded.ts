/**
 * Playwright writes values that JSON does not know in a form of its own, and that form has changed over time:
 * `{ "o": [{ "k": "due", "v": … }], "id": 1 }` in older versions, `["o", "due", …]` in newer ones.
 * Snapshots are kept for years, so both are read here.
 */
type Tag = "a" | "o" | "m" | "s";
type Parts = { tag: Tag; id?: number; entries: [key: unknown, value: unknown][] };

const ARRAYS: Record<string, new (bytes: ArrayBuffer) => ArrayBufferView> = {
  i8: Int8Array, ui8: Uint8Array, ui8c: Uint8ClampedArray, i16: Int16Array, ui16: Uint16Array, i32: Int32Array, ui32: Uint32Array,
  f32: Float32Array, f64: Float64Array, bi64: BigInt64Array, bui64: BigUint64Array,
};

function partsOf(value: object): Parts | undefined {
  if (Array.isArray(value)) {
    const [tag, ...rest] = value as [Tag, ...unknown[]];
    if (tag === "a" || tag === "s") return { tag, entries: rest.map((item, i) => [i, item]) };
    return { tag, entries: rest.flatMap((item, i): [unknown, unknown][] => (i % 2 ? [] : [[item, rest[i + 1]]])) };
  }
  const old = value as Partial<Record<Tag, unknown[]>> & { id?: number };
  const tag = (["a", "o", "m", "s"] as const).find((one) => Array.isArray(old[one]));
  if (!tag) return undefined;
  const items = old[tag]!;
  return { tag, id: old.id, entries: tag === "a" || tag === "s" ? items.map((item, i) => [i, item]) : (items as { k: unknown; v: unknown }[]).map(({ k, v }) => [k, v]) };
}

const bytesOf = (text: string): ArrayBuffer => new Uint8Array(Buffer.from(text, "base64")).buffer;

/** The value that the app had stored. */
export function decode(encoded: unknown): unknown {
  const known = new Map<number, unknown>();
  const read = (value: unknown): unknown => {
    if (typeof value !== "object" || value === null) return value;
    const parts = partsOf(value);
    if (parts) {
      const { tag, id = known.size + 1, entries } = parts;
      if (tag === "a") {
        const list: unknown[] = [];
        known.set(id, list);
        for (const [, item] of entries) list.push(read(item));
        return list;
      }
      if (tag === "o") {
        const object: Record<string, unknown> = {};
        known.set(id, object);
        for (const [key, item] of entries) Object.defineProperty(object, key as string, { value: read(item), enumerable: true, configurable: true, writable: true });
        return object;
      }
      if (tag === "m") {
        const map = new Map<unknown, unknown>();
        known.set(id, map);
        for (const [key, item] of entries) map.set(read(key), read(item));
        return map;
      }
      const set = new Set<unknown>();
      known.set(id, set);
      for (const [, item] of entries) set.add(read(item));
      return set;
    }
    const one = value as { ref?: number; v?: string; d?: string; u?: string; bi?: string; e?: { n: string; m: string }; r?: { p: string; f: string }; ta?: { b: string; k: string }; ab?: { b: string } };
    if (one.ref !== undefined) return known.get(one.ref);
    if (one.v !== undefined) return ({ null: null, NaN: NaN, Infinity, "-Infinity": -Infinity, "-0": -0 } as Record<string, unknown>)[one.v];
    if (one.d !== undefined) return new Date(one.d);
    if (one.u !== undefined) return new URL(one.u);
    if (one.bi !== undefined) return BigInt(one.bi);
    if (one.e) return Object.assign(new Error(one.e.m), { name: one.e.n });
    if (one.r) return new RegExp(one.r.p, one.r.f);
    if (one.ta && ARRAYS[one.ta.k]) return new ARRAYS[one.ta.k]!(bytesOf(one.ta.b));
    if (one.ab) return bytesOf(one.ab.b);
    return undefined;
  };
  return read(encoded);
}

export type Path = readonly string[];
/** Gets each text with the names that lead to it. Items of a list have the name `[]`. */
export type Change = (text: string, path: Path) => string;

/** Change texts in plain JSON. The same object comes back when nothing changed. */
export function mapPlain(value: unknown, path: Path, change: Change): unknown {
  if (typeof value === "string") return change(value, path);
  if (typeof value !== "object" || value === null || (JSON as unknown as { isRawJSON(value: unknown): boolean }).isRawJSON(value)) return value;
  if (Array.isArray(value)) {
    const next = value.map((item) => mapPlain(item, [...path, "[]"], change));
    return next.some((item, i) => item !== value[i]) ? next : value;
  }
  const next = Object.entries(value).map(([key, item]) => [key, mapPlain(item, [...path, key], change)] as const);
  return next.some(([key, item]) => item !== (value as Record<string, unknown>)[key]) ? Object.fromEntries(next) : value;
}

/** The same for the form of Playwright. */
export function mapEncoded(value: unknown, path: Path, change: Change): unknown {
  if (typeof value === "string") return change(value, path);
  if (typeof value !== "object" || value === null) return value;
  const parts = partsOf(value);
  if (!parts) {
    const { u } = value as { u?: string };
    return u !== undefined && change(u, path) !== u ? "" : value;
  }
  const { tag, id, entries } = parts;
  const isList = tag === "a" || tag === "s";
  const next = entries.map(([key, item]) => [key, mapEncoded(item, [...path, isList ? "[]" : typeof key === "string" ? key : "*"], change)] as const);
  if (Array.isArray(value)) return [tag, ...next.flatMap(([key, item]) => (isList ? [item] : [key, item]))];
  return { [tag]: next.map(([k, v]) => (isList ? v : { k, v })), id };
}
