import assert from 'node:assert/strict';
import { S, translateMessage, failedBecause, attemptedAuto } from '../src/core.js';

const c = { extensionSettings: {}, chat: [], characterId: 0, characters: [{ name: 'A', avatar: 'a' }], saveSettingsDebounced() {}, saveChat: async () => {} };
globalThis.SillyTavern = { getContext: () => c };
globalThis.toastr = { info() {}, success() {}, warning() {}, error() {} };
Object.assign(S(), { apiMode: 'main', skipSameLang: false, wholeText: true, cacheOn: false });

// A paid request that came back empty leaves a reason for the "already requested" panel.
c.chat.push({ name: 'B', mes: 'One line.\n\nAnother line.' });
c.generateRaw = async () => '';
assert.equal(await translateMessage(0, { quiet: true, automatic: true }), false);
assert.ok(attemptedAuto(0, c.chat[0]));
assert.match(failedBecause(0, c.chat[0].mes), /빈 답.*최대 응답 토큰/);
assert.equal(failedBecause(0, 'edited text'), '', 'no reason once the text changed');

// The source changed while waiting.
let finish;
c.chat.push({ name: 'B', mes: 'Before.' });
c.generateRaw = () => new Promise(r => { finish = r; });
const run = translateMessage(1, { quiet: true, automatic: true });
for (let i = 0; !finish && i < 100; i++) await new Promise(r => setImmediate(r));
const before = c.chat[1].mes;
c.chat[1].mes = 'After.';
finish('전.');
assert.equal(await run, false);
assert.match(failedBecause(1, before), /원문이 바뀌어서/);
