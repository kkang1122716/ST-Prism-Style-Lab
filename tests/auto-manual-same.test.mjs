import assert from 'node:assert/strict';
// Automatic and manual requests for one message build the same prompt.
import { registerChat } from '../src/chat.js';
import { S, jobs, hooks, translateMessage } from '../src/core.js';
import { mock } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
mock.timers.enable({ apis: ['setTimeout'] });
const events = {}; const prompts = [];
const ctx = {
  extensionSettings: {}, chatId: 'test', chatMetadata: {}, chat: [],
  event_types: new Proxy({}, { get: (_, k) => k }), eventSource: { on: (k, cb) => { events[k] = cb; } },
  saveChat: async () => {}, updateMessageBlock() {},
  generateRaw: async (a) => { prompts.push(JSON.stringify(a.prompt ?? a)); return '첫 줄.\n\n둘째 줄.'; },
};
globalThis.SillyTavern = { getContext: () => ctx };
globalThis.$ = () => ({ length: 0, on() { return this; }, addClass() {}, removeClass() {}, find() { return { remove() {} }; } });
globalThis.document = { addEventListener() {}, querySelectorAll: () => [] };
globalThis.window = { addEventListener() {} };
globalThis.toastr = { info() {}, success() {}, warning() {}, error: (e) => console.log('toast', e) };
Object.assign(S(), { autoTranslate: true, skipSameLang: false, cacheOn: false, apiMode: 'main' });
registerChat(); hooks.onProgress = null;
const wait = async () => { mock.timers.tick(9000); for (let i = 0; i < 200 && jobs.size; i++) await flush(); };
events.CHAT_CHANGED();
ctx.chat.push({ name: 'B', mes: 'First line.\n\nSecond line.' });
await translateMessage(0, { quiet: true });
assert.ok(ctx.chat[0].extra?.display_text);
ctx.chat.push({ name: 'U', is_user: true, mes: '응 그래' });
events.MESSAGE_RECEIVED(1); events.USER_MESSAGE_RENDERED?.(1); await wait();
// streamed generation, as in ST
events.GENERATION_STARTED('normal');
ctx.chat.push({ name: 'B', mes: 'Line one.\n\nLine two.' });
events.CHARACTER_MESSAGE_RENDERED?.(2);
events.GENERATION_ENDED(3);
events.MESSAGE_RECEIVED(2, 'normal');
await wait();
const auto = prompts.at(-1);
await translateMessage(2, { quiet: true, redo: true });
const manual = prompts.at(-1);
// The same chat state gives the same prompt, whether the request is automatic or by hand.
assert.equal(prompts.length, 3);
assert.equal(auto, manual);
assert.ok(auto.includes('Earlier passages'), 'the earlier translation is sent as reference');

