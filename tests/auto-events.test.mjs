import assert from 'node:assert/strict';
import { registerChat, translateChat, resetAutoQueue } from '../src/chat.js';
import { S, jobs, hooks, dropTranslation } from '../src/core.js';

import { mock } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { attemptedAuto, rejectedReply, unwrapPassage } from '../src/core.js';
mock.timers.enable({ apis: ['setTimeout'] });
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
    mock.timers.tick(1600);
    for (let i = 0; i < 100 && jobs.size; i++) await flush();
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
const settle = wait;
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
assert.equal(calls, 7, 'GENERATION_ENDED alone waits for the real receipt');
mock.timers.tick(6500);
await settle();
assert.equal(calls, 8, 'and translates once that wait runs out');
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
mock.timers.tick(1500);
for (let i = 0; !complete && i < 200; i++) await flush();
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
mock.timers.tick(1500);
for (let i = 0; !complete && i < 200; i++) await flush();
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
mock.timers.tick(1500);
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

// lab.31 trace: 1018 ms between provisional and final receive events.
const lines = (n, prefix) => Array.from({ length: n }, (_, i) => prefix + i).join('\n');
const before = calls;
events.GENERATION_STARTED('normal');
const late = addReply(lines(162, 'Provisional line '));
events.GENERATION_ENDED();
mock.timers.tick(1018);
assert.equal(jobs.size, 0);
ctx.chat[late].mes = lines(83, 'Final line ');
events.MESSAGE_RECEIVED(late);
ctx.generateRaw = async () => { calls++; return lines(83, '완성된 문장 '); };
await wait();
assert.equal(calls, before + 1);
assert.equal(ctx.chat[late].extra.display_text, lines(83, '완성된 문장 '));

// lab.32 trace: MESSAGE_RECEIVED 1824 ms after GENERATION_ENDED, with a changed text.
const slow = calls;
events.GENERATION_STARTED('normal');
const slowId = addReply(lines(82, 'Provisional '));
events.GENERATION_ENDED();
events.CHARACTER_MESSAGE_RENDERED(slowId);
mock.timers.tick(1824);
await flush();
assert.equal(jobs.size, 0, 'no request from the provisional text');
ctx.chat[slowId].mes = lines(40, 'Final ');
ctx.generateRaw = async () => { calls++; return lines(40, '최종 '); };
events.MESSAGE_RECEIVED(slowId);
events.CHARACTER_MESSAGE_RENDERED(slowId);
await wait();
assert.equal(calls, slow + 1);
assert.equal(ctx.chat[slowId].extra.display_text, lines(40, '최종 '));

// No receipt for a long time: the provisional run starts, then the final text replaces it.
let hold;
ctx.generateRaw = () => new Promise(resolve => { calls++; hold = resolve; });
events.GENERATION_STARTED('normal');
const lateId = addReply(lines(5, 'Early '));
events.GENERATION_ENDED();
mock.timers.tick(8000);
for (let i = 0; !hold && i < 200; i++) await flush();
assert.ok(hold && jobs.has(lateId), 'fallback run started');
ctx.chat[lateId].mes = lines(3, 'Settled ');
events.MESSAGE_RECEIVED(lateId);
assert.ok(!jobs.has(lateId), 'provisional run cancelled');
hold(lines(5, '버려질 '));
hold = null;
await flush();
ctx.generateRaw = async () => { calls++; return lines(3, '확정 '); };
await wait();
assert.equal(ctx.chat[lateId].extra.display_text, lines(3, '확정 '));
assert.ok(report().includes('early-superseded'));

const beforeMismatch = calls;
const mismatch = addReply(lines(162, 'Original line '));
ctx.generateRaw = async () => { calls++; return lines(163, '이전 응답 '); };
events.MESSAGE_RECEIVED(mismatch);
await wait();
ctx.chat[mismatch] = { name: 'B', mes: 'Changed source', send_date: 'later' };
assert.ok(attemptedAuto(mismatch, ctx.chat[mismatch]));
events.MESSAGE_RECEIVED(mismatch);
await wait();
assert.equal(calls, beforeMismatch + 1);
assert.equal(rejectedReply(mismatch), lines(163, '이전 응답 '));
assert.ok(!report().includes('이전 응답'));
assert.deepEqual(unwrapPassage(['A', '\n\nB'], '하나\n둘\n\n셋'), ['하나 둘', '셋']);
assert.equal(unwrapPassage(['A', '\nB'], '하나\n둘\n셋'), null);
mock.timers.reset();
