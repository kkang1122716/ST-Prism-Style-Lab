import assert from 'node:assert/strict';
import { S, translateSlots } from '../src/core.js';
import { noteRules, NOTES_RULES } from '../lib/prompt.js';
import { supplementTimeNotes, withoutNotes } from '../lib/notes.js';

const prompts = [], cache = new Map();
const ctx = {
    chat: [], extensionSettings: {},
    generateRaw: async ({prompt}) => {
        prompts.push(prompt[0].content);
        return '축시에 일각을 기다렸다.\n축시에 다시 왔다.';
    },
};
globalThis.SillyTavern = { getContext: () => ctx, libs: { localforage: { createInstance: () => ({
    getItem: async key => cache.get(key), setItem: async (key, value) => cache.set(key, value),
}) } } };
const s = Object.assign(S(), {apiMode:'main', cacheOn:true});
const source = '丑时等了一刻钟。\n丑時又來了。';
const run = async () => (await translateSlots(source, {from:'Chinese (Simplified)', to:'Korean', nuance:3})).out;
assert.equal(s.noteLevel, 'normal');
assert.equal(noteRules('normal', 'Korean'), NOTES_RULES);
assert.doesNotMatch(noteRules('thorough', 'Japanese'), /한자어|축시/);
const normal = await run();
assert.doesNotMatch(normal.join(''), /<sup>/);
s.noteLevel = 'detailed';
const detailed = await run();
assert.match(prompts.at(-1), /축시·일각/);
assert.match(detailed[0], /오전 1시.*15분/);
assert.doesNotMatch(detailed[1], /<sup>/);
assert.deepEqual(detailed.map(withoutNotes), normal);
s.noteLevel = 'thorough';
const thorough = await run();
assert.match(prompts.at(-1), /낯선 한자어/);
assert.doesNotMatch(thorough[1], /<sup>/);
assert.deepEqual(await run(), thorough);
assert.equal(prompts.length, 3);
s.notes = false;
assert.deepEqual(await run(), normal);
assert.doesNotMatch(prompts.at(-1), /Translator's notes/);
assert.equal(prompts.length, 4);
assert.deepEqual(supplementTimeNotes(['一刻'], ['일각']), ['일각']);
const existing = '축시<sup>[1]</sup>다.<br><small>[1] 모델의 설명</small>';
assert.deepEqual(supplementTimeNotes(['丑时'], [existing]), [existing]);
assert.deepEqual(supplementTimeNotes(['丑时'], ['<v n="축시">안녕</v>']), ['<v n="축시">안녕</v>']);

const terms = supplementTimeNotes(['子時，掌门人运起轻功。', '酉时县令见了捕快。', '隐者'], ['자시에 장문인이 경공을 펼쳤다.', '유시에 현령이 포쾌를 만났다.', '은자']);
assert.match(terms[0], /밤 11시.*문파.*무공/);
assert.match(terms[1], /오후 5시부터 7시.*지방관.*범인/);
assert.equal(terms[2], '은자');
for (const level of ['normal','detailed','thorough']) {
    assert.match(noteRules(level, 'Korean'), /first occurrence in the entire message/);
    assert.doesNotMatch(noteRules(level, 'Korean'), /Mark every occurrence|나올 때마다/);
}
const silver = () => supplementTimeNotes(['银子和银子', '銀子', '银子和丹田'], ['은자와 은자', '은자', '은자와 단전']);
for (const turn of [silver(), silver()]) {
    assert.equal(turn.join('').match(/은자\(銀子\)/g).length, 1);
    assert.match(turn[2], /단전<sup>/);
    assert.deepEqual(turn.map(withoutNotes), ['은자와 은자', '은자', '은자와 단전']);
}
assert.equal(supplementTimeNotes(['银子','銀子'], ['은자<sup>[1]</sup><br><small>[1] 은화</small>', '은자'])[1], '은자');
