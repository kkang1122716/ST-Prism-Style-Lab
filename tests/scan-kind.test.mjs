import assert from 'node:assert/strict';
import { runScan } from '../src/book.js';
import { S, getBook } from '../src/core.js';
import { parseScan } from '../lib/scan.js';

let system;
const reply = JSON.stringify({
    setting: '도시', voices: [{ name: 'Jane', style: '존댓말' }],
    glossary: [{ src: 'London', dst: '런던' }],
});
const c = {
    extensionSettings: {}, characterId: 0, chatId: 'a',
    characters: [{ avatar: 'a', name: 'Jane', description: 'Jane lives in London' }],
    saveSettingsDebounced() {},
    async generateRaw({ prompt }) { system = prompt[0].content; return reply; },
};
globalThis.SillyTavern = { getContext: () => c };
globalThis.toastr = { success() {} };
const s = S();
s.apiMode = 'main';
Object.assign(s.scan, { chat: false, card: true, voiceDepth: 'detailed' });
assert.equal(s.scan.kind, 'both');
for (const kind of ['voices', 'terms', 'both']) {
    s.scan.kind = kind;
    c.characters[0].avatar = kind;
    assert.equal(await runScan(), true);
    const book = getBook();
    assert.equal(book.setting, kind === 'both' ? '도시' : '');
    assert.equal(book.voices.length, Number(kind !== 'terms'));
    assert.equal(book.glossary.length, Number(kind !== 'voices'));
    assert.equal(system.includes('"voices"'), kind !== 'terms');
    assert.equal(system.includes('[DIALOGUE EXAMPLES]'), kind !== 'terms');
    assert.equal(system.includes('"glossary"'), kind !== 'voices');
}
assert.throws(() => parseScan('{"glossary":[]}', 'voices'), /말투/);
assert.throws(() => parseScan('{"voices":[]}', 'terms'), /용어/);
