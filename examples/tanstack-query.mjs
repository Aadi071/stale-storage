// Names the cache that TanStack Query saves with its persister: { timestamp, buster, clientState }
export default {
  name: "TanStack Query",
  describe(_key, value) {
    if (typeof value !== "object" || value === null || !("clientState" in value) || !("buster" in value)) return null;
    return value.buster ? { version: String(value.buster) } : { note: "without a buster, so old data is read by every version" };
  },
};
