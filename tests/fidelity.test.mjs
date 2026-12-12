import assert from 'node:assert/strict';
import { S, getBook, translateMessage, translateSlots, versionsOf } from '../src/core.js';
import { buildSystem, buildMergeSystem, characterGuidance, SCAN_DEFAULT } from '../lib/prompt.js';
import { builtins, fidelity } from '../lib/styles.js';

const source = '<v n="周" e="angry">“林先生呢？”</v>';
const draft = '<v n="周" e="angry">“임 씨는 어디 있나?”</v>';
const revised = '<v n="周" e="angry">“임 선생은 어디 계시나?”</v>';
const calls = [];
const store = new Map();
const context = {
    extensionSettings: {}, characterId: 0, characters: [{ name: 'Narrator', avatar: 'test' }],
    chat: [{ name: 'Narrator', mes: source }], saveChat: async () => {},
    generateRaw: async ({ prompt }) => {
        calls.push(prompt);
        return '[#1] ' + (prompt.at(-1).content.includes('DRAFT:') ? revised : draft);
    },
};
globalThis.SillyTavern = { getContext: () => context, libs: { localforage: { createInstance: () => ({
    getItem: async k => store.get(k), setItem: async (k, v) => store.set(k, v),
}) } } };
globalThis.toastr = { info() {}, warning() {}, error: console.error };
const settings = S();
const from = 'Chinese (Simplified)', to = 'Korean';
Object.assign(settings, { storyLang: from, viewLang: to, skipSameLang: false, polish: true });
const book = getBook(true);
book.voices = [{ name: '주', aliases: '周', style: '임 선생을 높여 부름' }, { name: 'Other', style: 'UNRELATED' }];
book.glossary = [{ src: '林先生', dst: '임 선생' }, { src: '林公', dst: '임 공' }];
const opts = { settings, text: source, book, sourceLang: from, targetLang: to };

function checkRules(text) {
    assert.equal(text.split(fidelity).length, 2);
    assert.match(text, /subject, action, object and modifiers/);
    assert.match(text, /physical force, emotional intensity and judgment/);
    assert.match(text, /speaker, listener and anyone discussed/);
    assert.match(text, /nicknames, courtesy names and titles/);
    assert.match(text, /임 선생을 높여 부름/);
    assert.match(text, /林先生 → 임 선생/);
    assert.doesNotMatch(text, /UNRELATED|林公/);
}
for (const nuance of Object.keys(builtins)) checkRules(buildSystem({ ...opts, nuance }));
assert.match(buildSystem(opts), /주어와 서술어/);
assert.match(SCAN_DEFAULT, /separate entries even for one person/);
assert.equal(characterGuidance({ ...opts, settings: { useBook: false } }), '');
checkRules(buildMergeSystem(to, 'natural', characterGuidance(opts)));

settings.langPrompts[from + '>' + to] = 'My custom prompt';
assert.ok(await translateMessage(0, { nuance: 'martial' }));
assert.equal(calls.length, 2);
for (const request of calls) checkRules(request[0].content);
assert.ok(calls[0][0].content.startsWith('My custom prompt'));
assert.ok(calls[0][1].content.includes('Message author: Narrator.'));
assert.ok(calls[0][1].content.includes(source));
assert.ok(calls[1][1].content.includes(draft));
assert.doesNotMatch(calls[1][0].content, /as the draft has them/);
assert.deepEqual(versionsOf(context.chat[0]).map(v => v.t), [revised, draft]);

// Identical dialogue from different message authors must not borrow a speech level.
calls.length = 0;
context.generateRaw = async ({ prompt }) => {
    calls.push(prompt);
    return prompt.at(-1).content.includes('author: Ann.') ? '[#1] 괜찮으세요?' : '[#1] 괜찮아?';
};
const ask = async speaker => (await translateSlots('Are you okay?', { from: 'English', to, speaker, nuance: 3 })).out[0];
assert.equal(await ask('Ann'), '괜찮으세요?');
assert.equal(await ask('Bob'), '괜찮아?');
assert.equal(await ask('Ann'), '괜찮으세요?');
assert.equal(calls.length, 2);
console.log('Shared fidelity rules, speaker-specific caching and address corrections passed');
