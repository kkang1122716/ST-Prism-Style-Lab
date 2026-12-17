import assert from 'node:assert/strict';
import { registerChat, translateChat, resetAutoQueue } from '../src/chat.js';
import { S, jobs, hooks, dropTranslation } from '../src/core.js';

const events = {};
let calls = 0;
const ctx = {
    extensionSettings: {}, chatId: 'test', chatMetadata: {},
    chat: [{ name: 'A', mes: 'A new greeting.' }],
    event_types: new Proxy({}, { get: (_, k) => k }),
    eventSource: { on: (k, cb) => { events[k] = cb; } },
    saveChat: async () => {}, updateMessageBlock() {},
    generateRaw: async () => { calls++; return '[#1] 번역'; },
};
globalThis.SillyTavern = { getContext: () => ctx };
globalThis.$ = () => ({ length: 0, on() { return this; }, addClass() {}, removeClass() {}, find() { return { remove() {} }; } });
globalThis.document = { addEventListener() {}, querySelectorAll: () => [] };
globalThis.window = { addEventListener() {} };
globalThis.toastr = { info() {}, success() {}, warning() {}, error: assert.fail };
Object.assign(S(), { autoTranslate: true, autoGreeting: true, skipSameLang: false, cacheOn: false, apiMode: 'main' });
registerChat();
hooks.onProgress = null;
const wait = async () => {
    for (let i = 0; i < 100 && jobs.size; i++) await new Promise(r => setTimeout(r, 5));
    assert.equal(jobs.size, 0);
};
const greeting = () => {
    events.MESSAGE_RECEIVED(0, 'first_message');
    events.CHARACTER_MESSAGE_RENDERED(0, 'first_message');
};
events.CHAT_CHANGED();
greeting();
await wait();
assert.equal(calls, 0);
events.CHAT_CREATED();
greeting();
await wait();
assert.equal(calls, 1);
events.CHAT_CHANGED();
greeting();
dropTranslation(ctx.chat[0]);
events.CHARACTER_MESSAGE_RENDERED(0);
await wait();
assert.equal(calls, 1);
ctx.chat.push({ name: 'B', mes: 'Fresh response' }, { is_system: true, mes: 'system' }, { mes: 'other', extra: { display_text: '외부' } });
events.MESSAGE_RECEIVED(1);
events.CHARACTER_MESSAGE_RENDERED(1);
events.CHARACTER_MESSAGE_RENDERED(1);
await wait();
assert.equal(calls, 2);
await translateChat({ first: 1, last: 3 });
assert.equal(calls, 3);
await translateChat({ first: 0, last: 3 });
assert.equal(calls, 5);
assert.equal(ctx.chat[3].extra.display_text, '외부');

// Another extension finalizes text or replaces the chat entry before render.
const settle = async () => { await new Promise(r => setTimeout(r, 350)); await wait(); };
const addReply = mes => ctx.chat.push({ name: 'B', mes }) - 1;
const changed = addReply('Initial reply');
events.MESSAGE_RECEIVED(changed, 'normal');
ctx.chat[changed] = { ...ctx.chat[changed], mes: 'Final reply' };
events.CHARACTER_MESSAGE_RENDERED(changed);
await settle();
assert.equal(calls, 6, 'finalized reply should be translated once');
const reversed = addReply('Rendered before receipt');
events.CHARACTER_MESSAGE_RENDERED(reversed);
events.MESSAGE_RECEIVED(reversed, 'normal');
await settle();
assert.equal(calls, 7);
events.GENERATION_STARTED('normal');
const streamed = addReply('Streamed answer');
events.CHARACTER_MESSAGE_RENDERED(streamed);
events.GENERATION_ENDED(ctx.chat.length);
await settle();
assert.equal(calls, 8);
events.GENERATION_STARTED('normal');
events.GENERATION_ENDED(ctx.chat.length);
events.MESSAGE_RECEIVED(addReply('No longer open'));
events.CHAT_CHANGED();
events.CHARACTER_MESSAGE_RENDERED(ctx.chat.length - 1);
await settle();
assert.equal(calls, 8);
ctx.chatMetadata.prism_lab_auto = false;
events.MESSAGE_RECEIVED(addReply('Manual mode'));
events.CHARACTER_MESSAGE_RENDERED(ctx.chat.length - 1);
await settle();
assert.equal(calls, 8);

ctx.chatMetadata.prism_lab_auto = true;
S().autoTranslate = false;
events.GENERATION_STARTED('normal');
const both = addReply('Both events');
events.GENERATION_ENDED(ctx.chat.length);
events.MESSAGE_RECEIVED(both, 'normal');
events.CHARACTER_MESSAGE_RENDERED(both);
events.CHARACTER_MESSAGE_RENDERED(both);
await settle();
assert.equal(calls, 9, 'chat override and overlapping completion events');
dropTranslation(ctx.chat[both]);
events.GENERATION_STARTED('normal');
events.GENERATION_ENDED(ctx.chat.length);
await settle();
assert.equal(calls, 9, 'unchanged history');
const removed = addReply('Cache cleared');
events.MESSAGE_RECEIVED(removed);
resetAutoQueue();
events.CHARACTER_MESSAGE_RENDERED(removed);
await settle();
assert.equal(calls, 9, 'clearing cancels pending arrivals');

// A deletion only redraws mounted entries affected by that deletion.
const { redrawRemoved } = await import('../src/chat.js');
const drawn = [];
ctx.updateMessageBlock = id => drawn.push(id);
document.querySelectorAll = () => ctx.chat.map((_, id) => ({
    isConnected: id !== 2, getAttribute: () => String(id), querySelector: () => null,
}));
for (const i of [0, 1, 2]) dropTranslation(ctx.chat[i]);
await redrawRemoved(ctx.chat, new Set([ctx.chat[0], ctx.chat[2], ctx.chat[3]]));
assert.deepEqual(drawn, [0]); // 1 unchanged, 2 detached, 3 has another translation

// Replacing an entry with a clone during inference should not discard a paid result.
document.querySelectorAll = () => [];
ctx.updateMessageBlock = () => {};
let complete;
ctx.generateRaw = () => new Promise(resolve => { calls++; complete = resolve; });
const cloneId = addReply('Cloned during streaming');
events.MESSAGE_RECEIVED(cloneId);
events.CHARACTER_MESSAGE_RENDERED(cloneId);
for (let i = 0; !complete && i < 200; i++) await new Promise(r => setTimeout(r, 5));
assert.ok(complete);
ctx.chat[cloneId] = { ...ctx.chat[cloneId] };
complete('완료된 번역');
await wait();
assert.equal(ctx.chat[cloneId].extra.display_text, '완료된 번역');
events.MESSAGE_RECEIVED(cloneId);
events.CHARACTER_MESSAGE_RENDERED(cloneId);
await wait();
assert.equal(calls, 10);
complete = null;
const otherId = addReply('Another swipe');
events.MESSAGE_RECEIVED(otherId);
events.CHARACTER_MESSAGE_RENDERED(otherId);
for (let i = 0; !complete && i < 200; i++) await new Promise(r => setTimeout(r, 5));
assert.ok(complete);
ctx.chat[otherId] = { ...ctx.chat[otherId], swipe_id: 1 };
complete('이전 응답');
await wait();
assert.equal(ctx.chat[otherId].extra?.display_text, undefined);

// ST initializes swipe_id AFTER CHARACTER_MESSAGE_RENDERED for a non-streaming reply.
const firstId = addReply('Fresh non-streaming message');
const startCalls = calls;
ctx.generateRaw = async () => { calls++; return '정상 번역'; };
S().polish = true;
events.MESSAGE_RECEIVED(firstId, 'normal');
events.CHARACTER_MESSAGE_RENDERED(firstId);
ctx.chat[firstId].swipe_id = 0;
await wait();
assert.equal(ctx.chat[firstId].extra.display_text, '정상 번역');
assert.equal(calls, startCalls + 1);
const badId = addReply('First line.\nSecond line.');
const errors = [];
toastr.error = message => errors.push(message);
events.MESSAGE_RECEIVED(badId);
events.CHARACTER_MESSAGE_RENDERED(badId);
await wait();
assert.equal(errors.length, 1);
events.MESSAGE_RECEIVED(badId);
events.CHARACTER_MESSAGE_RENDERED(badId);
await wait();
assert.equal(calls, startCalls + 2, 'no fallback, automatic polish or duplicate dispatch');
const { report } = await import('../lib/trace.js');
const log = report();
assert.ok(log.includes('first-swipe-initialized') && log.includes('auto-retry-blocked') && log.includes('duplicate-blocked'));
assert.doesNotMatch(log, /정상 번역|Fresh non-streaming|First line/);
