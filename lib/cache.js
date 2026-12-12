// Line-level translation cache in the browser's IndexedDB (via SillyTavern's localforage).
// It is not stored in chat files or settings, holds at most `max` lines, and drops the
// least recently used lines first. Translations shown in chat never depend on it.

let store = null;
let index = null;          // Map key -> last used (ms)
let saveTimer = null;
const INDEX_KEY = '__index';

function db() {
    const lf = SillyTavern.libs?.localforage || globalThis.localforage;
    if (!lf) return null;
    store ??= lf.createInstance({ name: 'PrismStyleLab', storeName: 'lines' });
    return store;
}

async function loadIndex() {
    if (index) return index;
    const d = db();
    const raw = d ? await d.getItem(INDEX_KEY).catch(() => null) : null;
    index = new Map(Object.entries(raw || {}));
    return index;
}

function persistIndex() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { db()?.setItem(INDEX_KEY, Object.fromEntries(index)).catch(() => {}); }, 1500);
}

// Manual edits can finish saving the chat while the line cache is still being
// written. Keep successive edits and a subsequent clear in submission order.
let pending = Promise.resolve();
function enqueue(task) {
    const result = pending.then(task);
    pending = result.catch(() => {});
    return result;
}

export async function cacheGet(key) {
    await pending;
    const d = db();
    if (!d) return null;
    const idx = await loadIndex();
    if (!idx.has(key)) return null;
    const v = await d.getItem(key).catch(() => null);
    if (typeof v !== 'string') { idx.delete(key); return null; }
    idx.set(key, Date.now());
    persistIndex();
    return v;
}

export function cacheSetMany(entries, max = 3000) {
    return enqueue(async () => {
        const d = db();
        if (!d) return;
        const idx = await loadIndex();
        // Let the storage driver queue a few writes together. Bound the number
        // in flight even for a whole chapter, and update LRU in source order.
        const lines = [...entries];
        const batch = 12;
        for (let i = 0; i < lines.length; i += batch) {
            const group = lines.slice(i, i + batch);
            const results = await Promise.allSettled(group.map(async ([key, value]) => d.setItem(key, value)));
            results.forEach((result, j) => {
                if (result.status === 'fulfilled') idx.set(group[j][0], Date.now());
            });
        }
        if (idx.size > max) {
            const drop = [...idx.entries()].sort((a, b) => a[1] - b[1]).slice(0, idx.size - Math.floor(max * 0.9));
            for (const [k] of drop) { idx.delete(k); d.removeItem(k).catch(() => {}); }
        }
        persistIndex();
    });
}

export async function cacheCount() {
    await pending;
    return (await loadIndex()).size;
}

export function cacheClear() {
    return enqueue(async () => {
        const d = db();
        if (!d) return;
        clearTimeout(saveTimer);
        await d.clear().catch(() => {});
        index = new Map();
    });
}
