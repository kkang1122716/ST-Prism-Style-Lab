import assert from 'node:assert/strict';
import { S, translateMessage } from '../src/core.js';
import { summarize, describe } from '../src/activity.js';
import { report } from '../lib/trace.js';

const c = { extensionSettings: {}, chat: [], characterId: 0, characters: [{ name: 'A', avatar: 'a' }], saveSettingsDebounced() {}, saveChat: async () => {} };
globalThis.SillyTavern = { getContext: () => c };
globalThis.toastr = { info() {}, success() {}, warning() {}, error() {} };
Object.assign(S(), { apiMode: 'main', skipSameLang: false, wholeText: true, cacheOn: false });

c.chat.push({ name: 'B', mes: 'One.' }, { name: 'B', mes: 'Two.' });
c.generateRaw = async () => '하나.';
await translateMessage(0, { quiet: true, automatic: true });
c.generateRaw = async () => '';
await translateMessage(1, { quiet: true, automatic: true });

const { events } = JSON.parse(report());
assert.ok(events.every(e => Number.isFinite(e.at)));
const [second, first] = summarize(events, c.chat);
assert.equal(first.state, '번역 적용됨');
assert.equal(first.sends, 1);
assert.equal(second.state, '번역이 적용되지 않음');
assert.match(second.why, /빈 답/);
assert.match(second.todo, /최대 응답 토큰/);
assert.match(describe('duplicate-blocked'), /두 번/);
assert.equal(describe('render'), '');
