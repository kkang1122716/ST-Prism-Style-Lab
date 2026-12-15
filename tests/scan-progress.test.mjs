import assert from 'node:assert/strict';
import { S, getBook } from '../src/core.js';
import { runScan } from '../src/book.js';

let calls = 0, saves = 0;
const warnings = [];
globalThis.toastr = { warning: msg => warnings.push(msg), info() {}, success() {} };
const c = {
    characterId: 0, characters: [{ name: 'A', avatar: 'a', description: 'Alice Bob London' }],
    extensionSettings: {}, chatId: 'one', substituteParams: text => text,
    saveSettingsDebounced() { saves++; },
    get chat() { throw Error('unselected chat accessed'); },
    async generateRaw({ prompt }) {
        calls++;
        if (calls === 1) return JSON.stringify({ voices: [{ name: 'Alice', style: '반말' }] });
        assert.equal(getBook().voices[0].style, '반말');
        if (calls === 2) {
            assert.equal(saves, 1);
            assert.match(prompt[1].content, /Already collected speakers: \["Alice"\]/);
            throw Error('timeout');
        }
        if (calls === 3) return JSON.stringify({ glossary: [{ src: 'Bob', dst: '밥' }] });
        assert.equal(saves, 2);
        return JSON.stringify({ glossary: [{ src: 'London', dst: '런던' }] });
    },
};
globalThis.SillyTavern = { getContext: () => c };
const s = S();
s.apiMode = 'main';
s.viewLang = 'Korean';
Object.assign(s.scan, { chat: false, card: true, persona: false, world: false });
assert.equal(await runScan(), true);
assert.equal(calls, 4);
assert.equal(saves, 3);
assert.match(warnings.join(' '), /2회.*timeout/);
assert.deepEqual(getBook().glossary.map(g => g.dst), ['밥', '런던']);
calls = 0;
c.generateRaw = async () => {
    calls++;
    c.chatId = 'two';
    return '{"voices":[{"name":"wrong chat"}]}';
};
assert.equal(await runScan(), false);
assert.equal(calls, 1);
assert.equal(saves, 3);
