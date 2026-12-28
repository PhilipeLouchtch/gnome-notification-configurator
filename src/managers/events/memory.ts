import QuickLRU from "../../vendor/quick-lru.js";

const MAXIMUM_ENTRIES = 500;

export type RememberedEvent = {
  apps: Set<string>;
  isHandled: boolean;
};

export class EventMemory {
  private entries = new QuickLRU<string, RememberedEvent>({
    maxSize: MAXIMUM_ENTRIES,
  });

  remember(hash: string, event: RememberedEvent, seconds: number) {
    if (seconds > 0) this.entries.set(hash, event, { maxAge: seconds * 1000 });
    else this.entries.delete(hash);
  }

  find(hash: string) {
    const unexpired = new Set(this.entries.keys());
    return unexpired.has(hash) ? this.entries.get(hash) : undefined;
  }

  clear() {
    this.entries.clear();
  }
}
