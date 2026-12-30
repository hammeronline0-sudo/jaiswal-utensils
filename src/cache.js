// Simple in-memory TTL cache for consumer-facing read data.
// Redis can replace this store later by setting REDIS_URL and swapping the
// implementation; the public API (get/set/invalidate) stays the same.
const store = new Map();

export function cacheGet(key) {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt && entry.expiresAt < Date.now()) {
    store.delete(key);
    return undefined;
  }
  return entry.value;
}

export function cacheSet(key, value, ttlMs = 60000) {
  store.set(key, { value, expiresAt: ttlMs ? Date.now() + ttlMs : 0 });
}

export function cacheInvalidate(key) {
  if (key === undefined) {
    store.clear();
    return;
  }
  // Support prefix invalidation.
  for (const k of store.keys()) {
    if (k === key || k.startsWith(key)) store.delete(k);
  }
}

export function cacheInvalidateProducts() {
  cacheInvalidate('products:');
  cacheInvalidate('product:');
  cacheInvalidate('categories:');
}

export function cacheStats() {
  let live = 0;
  const now = Date.now();
  for (const e of store.values()) if (!e.expiresAt || e.expiresAt >= now) live++;
  return { size: store.size, live };
}