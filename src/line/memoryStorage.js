// src/line/memoryStore.js
// Single-instance in-memory stores. Replace with Redis when running >1 instance.

/** Map with per-entry TTL and oldest-first eviction. */
export class TtlMap {
  constructor({ ttlMs, maxEntries = 10_000 }) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.map = new Map();
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  set(key, value) {
    this.map.delete(key); // re-insert so iteration order = recency
    this.map.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    if (this.map.size > this.maxEntries) this.map.delete(this.map.keys().next().value);
    return this;
  }

  delete(key) {
    return this.map.delete(key);
  }
}

/** Fixed-window rate limiter keyed by user ID. */
export class FixedWindowLimiter {
  constructor({ limit, windowMs }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.windows = new TtlMap({ ttlMs: windowMs });
  }

  tryConsume(key) {
    const now = Date.now();
    let win = this.windows.get(key);
    if (!win || win.resetAt <= now) {
      win = { count: 0, resetAt: now + this.windowMs };
      this.windows.set(key, win);
    }
    if (win.count >= this.limit) return false;
    win.count += 1; // mutated in place; TTL stays aligned with resetAt
    return true;
  }
}