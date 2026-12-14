import assert from 'node:assert/strict';
import { registerChat, translateChat } from '../src/chat.js';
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
