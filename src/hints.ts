import { isObject } from "./config.js";
import type { StorageHint } from "./types.js";

export const HINTS: readonly StorageHint[] = [
  {
    // { "state": { … }, "version": 0 }
    name: "Zustand",
    describe: (_key, value) => (isObject(value) && isObject(value.state) && typeof value.version === "number" && Object.keys(value).length === 2 ? { version: String(value.version) } : null),
  },
  {
    // { "cart": "…", "_persist": "{\"version\":-1,\"rehydrated\":true}" }
    name: "Redux Persist",
    describe(key, value) {
      if (!key.startsWith("persist:") || !isObject(value) || typeof value._persist !== "string") return null;
      return { version: /"version":(-?\d+)/.exec(value._persist)?.[1] };
    },
  },
];
