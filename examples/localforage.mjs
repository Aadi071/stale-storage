// Names localForage's default IndexedDB database and object store.
export default {
  name: "localForage",
  describe(_key, _value, place) {
    return place.kind === "indexedDB" && place.database === "localforage" && place.store === "keyvaluepairs" ? {} : null;
  },
};
