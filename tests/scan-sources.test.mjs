import assert from 'node:assert/strict';
import { S } from '../src/core.js';
import { scanInputs } from '../src/book.js';
const c = {
    extensionSettings: {}, characterId: 0, name1: 'Reader', name2: 'Speaker',
    characters: [{ name: 'Speaker', description: 'Card {{char}} {{lastMessage}}', data: { extensions: { world: 'Book' } } }],
    powerUserSettings: { persona_description: 'Persona {{user}}' },
    loadWorldInfo: async () => ({ entries: { 0: { uid: 0, content: 'World' + 'x'.repeat(29990) } } }),
    get chat() { throw Error('Unselected chat was accessed'); },
    substituteParams() { throw Error('Unexpected expansion'); },
};
globalThis.SillyTavern = { getContext: () => c };
const s = S();
s.storyLang = 'Auto';
Object.assign(s.scan, { chat: false, persona: true, world: true, card: true });
const result = await scanInputs();
assert.equal(result.storyLang, '');
assert.ok(result.chunks.length > 1);
assert.match(result.chunks.join(''), /Persona Reader.*Card Speaker.*World/s);
assert.doesNotMatch(result.chunks.join(''), /Story sample|Recent story/);
s.storyLang = 'Japanese';
assert.equal((await scanInputs()).storyLang, 'Japanese');
Object.defineProperty(c, 'chat', { value: [{ mes: 'OLDER' }, { mes: '他不知道该怎么回答。' }, { mes: 'SYSTEM', is_system: true }] });
s.storyLang = 'Auto';
Object.assign(s.scan, { chat: true, chatCount: 1, world: false, card: false, persona: false });
const active = await scanInputs();
assert.match(active.storyLang, /^Chinese/);
assert.match(active.chunks.join(''), /他不知道/);
assert.doesNotMatch(active.chunks.join(''), /OLDER|SYSTEM/);
