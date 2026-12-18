import assert from 'node:assert/strict';
import { resolveStyle, builtins, packStyle, importStyle, legacy, fidelity } from '../lib/styles.js';
import { buildSystem, buildPolishSystem, buildMergeSystem } from '../lib/prompt.js';
import { expandedLines } from '../lib/check.js';
import { S, currentStyle, versionsOf, translateMessage } from '../src/core.js';

const old = { nuance: 4, proxy: { key: 'never-export' }, autoTranslate: true };
const context = {
    extensionSettings: { prism_translator: old }, chatMetadata: {}, chat: [{ name: 'A', mes: 'He said, "Hi."', extra: {} }],
    saveChat: async () => {}, getRequestHeaders: () => ({}),
};
const cache = new Map();
globalThis.SillyTavern = { getContext: () => context, libs: { localforage: { createInstance: () => ({
    getItem: async k => cache.get(k), setItem: async (k, v) => cache.set(k, v),
}) } } };
globalThis.toastr = { info() {}, warning() {}, error: console.error };
const s = S();
assert.deepEqual([1,2,3,4,5].map(legacy), ['literal','close','balanced','fluent','local']);
assert.equal(currentStyle().name, '자연스럽게');
assert.equal(s.proxy.key, '');
assert.equal(s.autoTranslate, false);
assert.equal(old.autoTranslate, true);
assert.equal(old.proxy.key, 'never-export');
context.chatMetadata.prism_lab_style = 'literary';
assert.equal(currentStyle().name, '순문학');
const instructions = Object.keys(builtins).map(id => resolveStyle(s, id).text);
assert.equal(new Set(instructions).size, instructions.length);
assert.equal(resolveStyle(s, 'balanced').text.split('\n').length, 4);
assert.match(resolveStyle(s, 'local').text, /Use a familiar equivalent/);
assert.match(resolveStyle({ keywords: { dialogue: { base: ['custom', 'Custom voice'] } } }, 'balanced').text, /Custom voice/);
const recipe = { name: '예시', picks: { narration: 'custom' }, note: 'Retain pauses.' };
s.keywords.narration = { custom: ['간결', 'Use spare prose.'] };
const data = packStyle(s, recipe);
const dest = { recipes: {}, keywords: {} };
assert.ok(!JSON.stringify(data).includes('proxy'));
assert.throws(() => importStyle(dest, { ...data, entries: { ...data.entries, idioms: [] } }, 'bad'));
assert.deepEqual(dest, { recipes: {}, keywords: {} });
importStyle(dest, data, 'saved');
assert.deepEqual(resolveStyle(dest, 'saved'), resolveStyle(s, recipe));
const prompt = buildSystem({ settings: { ...s, langPrompts: { Korean: 'My rules' } }, sourceLang: 'English', targetLang: 'Korean', nuance: recipe, text: 'Hi' });
assert.ok(prompt.includes('Use spare prose.') && !prompt.includes('Match the original narrative voice'));
for (const p of [prompt, buildPolishSystem('Korean'), buildMergeSystem('Korean')]) assert.ok(p.includes(fidelity));
assert.deepEqual(expandedLines(['He said, "Hi."'], ['“안녕.” 그의 목소리가 매우 떨리며 조용한 방 안에 길게 울려 퍼졌다.']), [0]);
assert.deepEqual(expandedLines(['He said, "Hi."'], ['그는 “안녕”이라고 말했다.']), []);
console.log('Style migration, six slots, overrides, JSON, fidelity and length checks passed');

let calls = 0;
Object.assign(s, { apiMode: 'proxy', skipSameLang: false, contextOn: false });
s.proxy = { provider: 'openai', url: 'https://test.invalid/v1', model: 'fake', key: '' };
globalThis.fetch = async (_, { body }) => {
    calls++;
    const system = JSON.parse(body).messages[0].content;
    assert.ok(system.includes(fidelity));
    return { ok: true, json: async () => ({ choices: [{ message: { content: '[#1] 그는 “안녕”이라고 말했다.' } }] }) };
};
assert.ok(await translateMessage(0));
assert.ok(await translateMessage(0));
assert.equal(calls, 1);
assert.ok(await translateMessage(0, { nuance: 'noir', redo: true }));
assert.deepEqual(versionsOf(context.chat[0]).map(v => v.style.name), ['하드보일드', '순문학']);
assert.equal(currentStyle().name, '순문학');
s.keywords.narration.literary = ['문학적', 'New instruction'];
assert.ok(await translateMessage(0));
assert.equal(calls, 3);
console.log('Cache isolation, same-output comparison and one-off retry passed');

const requests = [];
context.chat[0] = { name: 'A', mes: '<STAT>\nLocation: 山村\nSanity: 71\n</STAT>\n他说: 好。', extra: {} };
globalThis.fetch = async (_, { body }) => {
    requests.push(JSON.parse(body));
    return { ok: true, json: async () => ({ choices: [{ message: { content: '[#1] 위치: 산촌\n[#2] 그가 말했다: 좋아.' } }] }) };
};
for (const nuance of ['balanced', 'martial', 'local']) {
    assert.ok(await translateMessage(0, { nuance, redo: true }));
    assert.equal(context.chat[0].extra.display_text, '<STAT>\nLocation: 산촌\nSanity: 71\n</STAT>\n그가 말했다: 좋아.');
}
assert.equal(requests.length, 3);
assert.equal(new Set(requests.map(r => r.messages[0].content)).size, 3);
for (const { messages, ...config } of requests) {
    assert.doesNotMatch(messages.at(-1).content, /Sanity/);
    assert.equal(messages.at(-1).content, requests[0].messages.at(-1).content);
    assert.deepEqual(config, Object.fromEntries(Object.entries(requests[0]).filter(([k]) => k !== 'messages')));
}

const flowingMartial = resolveStyle({}, { picks: {
    expression: 'base', narration: 'flowing', vocabulary: 'han',
    dialogue: 'wuxia', rhythm: 'base', idioms: 'base',
} }).text;
assert.match(flowingMartial, /smooth transitions/);
assert.match(flowingMartial, /speaker’s voice notes.*bluntness, contempt and profanity/);
assert.doesNotMatch(flowingMartial, /firm refusal/);
assert.doesNotMatch(resolveStyle({}, 'balanced').text, /spoken wuxia dialogue/);
