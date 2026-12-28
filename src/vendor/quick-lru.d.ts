export default class QuickLRU<Key, Entry> extends Map<Key, Entry> {
  constructor(options: { maxSize: number; maxAge?: number });
  set(key: Key, entry: Entry, options?: { maxAge?: number }): this;
}
