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

const { changedPreview, isOurs } = await import('../src/core.js');
const { summarize } = await import('../src/activity.js');
const { report } = await import('../lib/trace.js');
assert.equal(changedPreview(1, c.chat[1]), '전.');
assert.equal(changedPreview(1, { ...c.chat[1], swipe_id: 1 }), '');
const reason = summarize([{message:1,event:'duplicate-blocked'}, ...JSON.parse(report()).events])[0];
assert.match(reason.why, /원문이 바뀌어서/);
assert.match(reason.todo, /무료/);

const original = Array.from({length:65}, (_, i) => 'Original line ' + i).join('\n');
const translation = Array.from({length:65}, (_, i) => '번역한 문장 ' + i).join('\n');
for (const [modified, valid] of [
    ['\n' + original.replaceAll('\n', '  \r\n') + '\n', true],
    [original.replace('line 38', 'line changed'), false],
    [original.replace('line 38', 'line 39'), false],
    ['1. ' + original, false],
]) {
    const id = c.chat.push({ name: 'B', mes: original }) - 1;
    let sends = 0;
    c.generateRaw = async () => {
        sends++;
        c.chat[id].mes = modified;
        return translation;
    };
    assert.equal(await translateMessage(id, { singleAttempt:true, quiet:true }), valid);
    assert.equal(c.chat[id].mes, modified);
    assert.equal(isOurs(c.chat[id]), valid);
    if (valid) assert.equal(c.chat[id].extra.display_text, modified.replaceAll('Original line', '번역한 문장').replaceAll('\r\n', '\n'));
    else assert.equal(changedPreview(id, c.chat[id]), translation);
    assert.equal(await translateMessage(id, {automatic:true, quiet:true}), false);
    assert.equal(sends, 1);
}
assert.ok(!report().includes('Original line'));
