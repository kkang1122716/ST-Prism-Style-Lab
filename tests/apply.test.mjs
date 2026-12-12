import assert from 'node:assert/strict';
import { openVersions } from '../src/chat.js';
import { S, storeTranslation, versionsOf } from '../src/core.js';
import { cacheClear, cacheCount } from '../lib/cache.js';

// Hold IndexedDB writes open until the popup has committed the selected lines.
const writes = new Map();
let release;
const gate = new Promise(resolve => { release = resolve; });
const db = {
    getItem: async key => writes.get(key),
    setItem: async (key, value) => { await gate; writes.set(key, value); },
    clear: async () => writes.clear(),
};
const lines = Array.from({ length: 28 }, (_, i) => 'Source line ' + i);
const msg = { mes: lines.join('\n\n') };
const versions = ['A', 'B', 'C', 'D'].map(tag => lines.map((_, i) => tag + ' 번역 ' + i));
const selected = versions[1].slice();
selected[2] = versions[3][2];
const expected = selected.join('\n\n');
const calls = [];
let click;
const root = {
    addEventListener(type, fn) { if (type === 'click') click = fn; },
    querySelectorAll() { return []; },
};
globalThis.document = { getElementById: () => null, createElement: () => root };
globalThis.$ = () => ({ length: 0 });
globalThis.toastr = { success: () => calls.push('success') };
const context = {
    extensionSettings: {}, chat: [msg], POPUP_TYPE: { TEXT: 1 }, POPUP_RESULT: { AFFIRMATIVE: 1 },
    Popup: class {
        async show() {
            const choose = (selector, dataset) => click({ target: { closest: () => ({
                matches: sel => sel === selector, dataset, classList: { add() {} }, parentElement: { querySelector: () => null },
            }) } });
            await choose('.pz-pill', { all: '1' });
            await choose('.pz-cand', { k: '2', text: versions[3][2] });
            return 1;
        }
    },
    updateMessageBlock(id, m) { assert.equal(m.extra.display_text, expected); calls.push('render'); },
    async saveChat() { assert.equal(msg.extra.display_text, expected); calls.push('save'); },
};
globalThis.SillyTavern = { getContext: () => context, libs: { localforage: { createInstance: () => db } } };
Object.assign(S(), { keepVersions: 5, cacheOn: true, clearAltOnMerge: false });
for (const version of versions.slice().reverse()) storeTranslation(msg, version.join('\n\n'), { keepPrev: true });
await openVersions(0);
assert.deepEqual(calls, ['render', 'save', 'success']);
assert.equal(writes.size, 0);
assert.equal(versionsOf(msg).length, 5);
release();
assert.equal(await cacheCount(), 28);
assert.deepEqual([...writes.values()].sort(), selected.slice().sort());
await cacheClear();
assert.equal(await cacheCount(), 0);
console.log('Mixed selections render and save independently of background cache writes');
