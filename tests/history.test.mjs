import assert from 'node:assert/strict';
import { decorateAll } from '../src/chat.js';
import { S } from '../src/core.js';

const c = { extensionSettings: {}, chat: Array.from({ length: 30 }, () => ({ mes: 'history' })) };
globalThis.SillyTavern = { getContext: () => c };
globalThis.$ = node => [node];
const seen = new Set();
const nodes = c.chat.map((_, id) => ({
    isConnected: true,
    classList: { toggle: () => seen.add(id) },
    querySelector: selector => selector === '.pz-btn' ? {} : null,
    getAttribute: () => String(id),
    getBoundingClientRect: () => ({ top: (id - 29) * 500, bottom: (id - 28) * 500, height: 500 }),
}));
const chat = { getBoundingClientRect: () => ({ top: 0, bottom: 400 }) };
globalThis.document = { querySelectorAll: () => nodes, getElementById: () => chat };
let observer;
globalThis.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; observer = this; }
    observing = new Set();
    observe(node) { this.observing.add(node); }
    unobserve(node) { this.observing.delete(node); }
    disconnect() { this.observing.clear(); }
    enter(target) { this.cb([{ isIntersecting: true, target }], this); }
};
S().pairDialogue = true;
decorateAll();
assert.ok(seen.has(29));
assert.ok(!seen.has(1));
assert.ok(observer.observing.has(nodes[1]));
observer.enter(nodes[1]);
assert.ok(seen.has(1));
assert.ok(!observer.observing.has(nodes[1]));
const stale = observer;
decorateAll();
stale.enter(nodes[2]);
assert.ok(!seen.has(2));
nodes[3].isConnected = false;
observer.enter(nodes[3]);
assert.ok(!seen.has(3));
S().pairDialogue = false;
decorateAll();
assert.ok(!observer.observing.size);
await new Promise(resolve => setTimeout(resolve, 50));
assert.equal(seen.size, 29);
