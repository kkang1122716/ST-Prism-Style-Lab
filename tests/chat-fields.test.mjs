import assert from 'node:assert/strict';
import { S, MODULE, chatFields, chatPinned, pinChatField, save, notesOn, storyLangOf, buildMessages } from '../src/core.js';
let saves = 0;
const store = new Map(), a = {}, b = {};
const c = {
    extensionSettings: {}, chatId: 'a', chatMetadata: a, chat: [],
    saveMetadataDebounced() { saves++; }, saveSettingsDebounced() {},
    accountStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) },
};
globalThis.SillyTavern = { getContext: () => c };
const base = S();
const changes = { storyLang: 'Japanese', viewLang: 'English', notes: false, noteLevel: 'thorough',
    pairDialogue: true, contextOn: false, classicRead: false, wholeText: false };
for (const key of Object.keys(chatFields)) {
    const old = base[key];
    assert.equal(pinChatField(key, true), true);
    assert.equal(S()[key], old);
    S()[key] = changes[key];
    assert.equal(S()[key], changes[key]);
    assert.equal(c.extensionSettings[MODULE][key], old);
}
assert.equal(saves, 16);
assert.equal(notesOn(), false);
assert.equal(storyLangOf('hello'), 'Japanese');
assert.equal(pinChatField('proxy', true), false);
assert.deepEqual(a.prism_lab_options, changes);
save();
await new Promise(resolve => setTimeout(resolve, 210));
assert.equal(JSON.parse([...store.values()][0]).storyLang, 'English');
c.chatMetadata = b; c.chatId = 'b';
assert.equal(S().pairDialogue, false);
assert.equal(notesOn(), true);
S().storyLang = 'Auto';
c.chatMetadata = JSON.parse(JSON.stringify(a)); c.chatId = 'a';
assert.equal(S().storyLang, 'Japanese');
pinChatField('storyLang', false);
assert.equal(S().storyLang, 'Auto');
assert.equal(chatPinned('viewLang'), true);
for (const key of Object.keys(chatFields)) pinChatField(key, false);
assert.equal(c.chatMetadata.prism_lab_options, undefined);
assert.equal(S(), base);
c.chatMetadata = { prism_lab_options: { storyLang: 'random', proxy: 'bad', notes: 'false', viewLang: 'Auto' } };
assert.equal(S().proxy, base.proxy);
assert.equal(S().viewLang, 'Korean');
assert.equal(notesOn(), true);
c.chatId = '';
assert.equal(pinChatField('notes', true), false);

c.chatMetadata = {};
c.chatId = 'third';
pinChatField('storyLang', true);
pinChatField('notes', true);
pinChatField('noteLevel', true);
S().storyLang = 'Japanese';
S().noteLevel = 'thorough';
const prompt = () => buildMessages({ source: 'こんにちは', from: storyLangOf('こんにちは'),
    to: S().viewLang, batchBodies: ['こんにちは'], nuance: 3 })[0].content;
assert.match(prompt(), /Japanese → Korean/);
assert.match(prompt(), /낯선 한자어/);
S().notes = false;
assert.doesNotMatch(prompt(), /낯선 한자어/);
assert.equal(base.notes, true);
