import assert from 'node:assert/strict';
let active = 0, maxActive = 0;
const context = { generateRaw: async ({ prompt }) => { active++; maxActive = Math.max(maxActive, active); await new Promise(r => setTimeout(r, 40)); active--; return '[#1] ok'; } };
globalThis.SillyTavern = { getContext: () => context };
const { callModel } = await import('../lib/api.js');
const c1 = new AbortController();
const a = callModel({ apiMode: 'main' }, [{ role: 'user', content: 'x' }], { signal: c1.signal });
setTimeout(() => c1.abort(), 5);
await assert.rejects(a, e => e.name === 'AbortError');
const b = await callModel({ apiMode: 'main' }, [{ role: 'user', content: 'y' }]);
assert.equal(b, '[#1] ok');
assert.equal(maxActive, 1, 'never overlapping');
context.generateRaw = async () => { throw new Error('Cancelled by stop event'); };
await assert.rejects(callModel({ apiMode: 'main' }, [{ role: 'user', content: 'z' }]), e => e.name === 'AbortError');
console.log('main route tests passed');

// Aborting a queued request must not invoke the provider after the first request ends.
let finish, sent = 0;
context.generateRaw = () => { sent++; return new Promise(resolve => { finish = resolve; }); };
const first = callModel({ apiMode: 'main' }, []);
const controller = new AbortController();
const queued = callModel({ apiMode: 'main' }, [], { signal: controller.signal });
controller.abort();
await assert.rejects(queued, e => e.name === 'AbortError');
finish('ok');
await first;
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(sent, 1);
