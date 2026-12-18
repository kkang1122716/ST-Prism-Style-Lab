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

// A card with no spoken lines can still provide enough cues for provisional speech.
const { buildScanSystem } = await import('../lib/prompt.js');
const { mergeBook, scanMaterial } = await import('../src/book.js');
for (const kind of ['voices', 'both']) {
    for (const depth of ['balanced','detailed']) {
        const prompt = buildScanSystem('Korean', '', 'Chinese', depth, kind);
        assert.match(prompt, /\[원문\].*synopsis or reported event is never a quote/);
        assert.match(prompt, /scarce or absent.*\[추정\]/);
        assert.doesNotMatch(prompt, /Never invent dialogue|Use only stated/);
    }
}
assert.doesNotMatch(buildScanSystem('Korean','','Chinese','detailed','terms'), /추정/);
assert.doesNotMatch(buildScanSystem('Korean','','Chinese','concise','voices'), /write original/);
Object.assign(c.characters[0], { personality:'Talks quickly', scenario:'Tells stories', mes_example:'Jane: Hi' });
assert.match((await scanMaterial()).join('\n'), /\[Personality\]\nTalks quickly.*\[Scenario\]\nTells stories.*\[Dialogue samples\]\nJane: Hi/s);
const session = { written: new Map(), limit: 65 };
const book = { voices:[], glossary:[] };
for (const line of ['[추정] 오셨어요?','[원문] 어서 와.']) {
    mergeBook(book, {voices:[{ name:'Jane', style:'[CHARACTER CORE]\n말이 빠르다.\n[DIALOGUE EXAMPLES]\n'+line }]}, false, session);
}
assert.match(book.voices[0].style,/\[DIALOGUE EXAMPLES\]\n\[원문\]/);
