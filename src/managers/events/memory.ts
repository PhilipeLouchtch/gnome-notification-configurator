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
    this.removeExpired();
    return this.entries.get(hash);
  }

  private removeExpired() {
    for (const hash of [...this.entries.keys()]) this.entries.has(hash);
  }

  clear() {
    this.entries.clear();
  }
}
