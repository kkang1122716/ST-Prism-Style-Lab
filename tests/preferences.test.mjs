import assert from 'node:assert/strict';
import { S, save, MODULE } from '../src/core.js';
const store = new Map();
const ctx = {
    extensionSettings: {}, saveSettingsDebounced() {},
    accountStorage: { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) },
};
globalThis.SillyTavern = { getContext: () => ctx };
const prefs = S();
Object.assign(prefs, { pairDialogue: true, styleChoice: 'martial', storyLang: 'Auto', autoTranslate: true });
prefs.scan.voiceDepth = 'detailed';
prefs.langPrompts.Korean = 'Reader preference';
prefs.proxy.key = 'private-secret';
prefs.scanProxy.key = 'private-secret-scan';
prefs.books.private = 'private-book';
save();
await new Promise(resolve => setTimeout(resolve, 220));
assert.doesNotMatch([...store.values()].join(), /private-secret|private-book/);
ctx.extensionSettings = {};
assert.equal(S().pairDialogue, true);
assert.equal(S().styleChoice, 'martial');
assert.equal(S().autoTranslate, true);
assert.equal(S().scan.voiceDepth, 'detailed');
assert.equal(S().langPrompts.Korean, 'Reader preference');
ctx.extensionSettings = { [MODULE]: { pairDialogue: false } };
assert.equal(S().pairDialogue, false);
assert.equal(S().storyLang, 'Auto');
ctx.extensionSettings = {};
store.clear();
assert.equal(S().storyLang, 'English');
