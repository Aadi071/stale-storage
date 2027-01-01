# Writing a hint

When a page fails with old data, the report lists what is stored in another form now. A hint adds which library saved an entry, and with which version. Zustand and Redux Persist are built in. The example in [`examples/localforage.mjs`](../examples/localforage.mjs) identifies localForage's default IndexedDB database (`localforage`) and store (`keyvaluepairs`).

A hint is a module whose default export is one hint, or a list. It runs with the rights of the command, so only use hints that you trust.

```json
{
  "baseUrl": "http://localhost:4173",
  "hints": ["./tanstack-query.mjs"]
}
```

```ts
interface StorageHint {
  name: string;
  describe(key: string, value: unknown, place: Place): { version?: string; note?: string } | null;
}

type Place = { kind: "localStorage" } | { kind: "indexedDB"; database: string; version: number; store: string };
```

**`name`** is the name of the library.

**`describe`** gets each stored entry. Return `null` when it is not from this library. `value` is already read: JSON in localStorage arrives as an object, and values in IndexedDB as they were stored. `key` is empty for records in a store with a key path.

The result is only text in the report. It never changes whether a page passes:

```text
localStorage "settings" was saved by Zustand as version 1, and is now saved by Zustand as version 2
```

[`examples/tanstack-query.mjs`](../examples/tanstack-query.mjs) is a small, complete example.
