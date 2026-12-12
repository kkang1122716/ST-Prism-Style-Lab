import assert from 'node:assert/strict';
import { S, storeTranslation } from '../src/core.js';
import { segmentize } from '../lib/segment.js';
import { readPicks, recommend, reviewFor, reviewGroups, reviewMatches } from '../src/recommend.js';

const notices = [];
globalThis.toastr = Object.fromEntries(['info', 'success', 'warning', 'error'].map(kind =>
    [kind, message => notices.push({ kind, message })]));
const context = { extensionSettings: {}, chat: [] };
globalThis.SillyTavern = { getContext: () => context };
Object.assign(S(), { keepVersions: 5, apiMode: 'main', mergePrefer: 'literal' });
const note = '<sup>[1]</sup><br><small>[1] 역주 설명</small>';
const join = values => values.join('\n\n');
function example(n, reverse = false) {
    const lines = Array.from({ length: n }, (_, i) => 'Source paragraph ' + i);
    const m = { mes: join([...lines, 'Last paragraph']) };
    const a = join([...lines.map((_, i) => '현재 문단 ' + i), '같은 번역']);
    const b = join([...lines.map((_, i) => '다른 문단 ' + i + (i ? '' : note)), '같은 번역' + note]);
    for (const t of reverse ? [a, b] : [b, a]) storeTranslation(m, t, { keepPrev: true });
    const seg = segmentize(m.mes);
    return { m, seg, state: reviewFor(m, seg), a, b };
}
const longReview = { items: Array.from({ length: 32 }, (_, k) => ({
    k, source: 'x'.repeat(129), candidates: ['a'.repeat(150), 'b'.repeat(k === 31 ? 153 : 150)],
})), ai: {} };
assert.deepEqual(reviewGroups(longReview).map(group => group.length), [13, 13, 6]);
const { m, seg, state, a } = example(31);
context.chat = [m];
assert.deepEqual(reviewGroups(state).map(g => g.length), [30, 1]);
assert.deepEqual(state.items.map(it => it.candidates), example(31, true).state.items.map(it => it.candidates));
assert.ok(state.items.some(it => it.candidates[0].startsWith('다른')));
const first = state.items[0];
const letter = first.candidates[0] === '다른 문단 0' ? 'A' : 'B';
assert.equal(readPicks('[#1] (' + letter + ')', [first])[0], '다른 문단 0' + note);
assert.deepEqual(readPicks('[#1] A\n[#1] B\n[#2] NONE\n[#3] (Z)\n[#4] <b>문장</b>\n[#5] A [#6] B', state.items), {});
assert.deepEqual(readPicks('[#1] 조합한 문장', state.items), { 0: '조합한 문장' });

const prompts = [];
let release;
const gate = new Promise(resolve => { release = resolve; });
context.generateRaw = async ({ prompt }) => {
    prompts.push(prompt);
    await gate;
    return prompts.length === 1 ? '[#1] 다른 문단 0\n[#2] 다른 문단 1' : '[#1] 다른 문단 30';
};
state.chosen[0] = '직접 쓴 문장';
state.manual.add(0);
const task = recommend(0, m, state);
assert.equal(reviewFor(m, seg), state);
await recommend(0, m, state);
let rendered = 0;
const progress = [];
state.view = { render: () => rendered++, progress: () => progress.push(state.run.done) };
release();
await task;
assert.equal(prompts.length, 2);
assert.doesNotMatch(JSON.stringify(prompts), /직접 쓴 문장|역주 설명|Last paragraph/);
assert.match(prompts[0][0].content, /sentence order/);
assert.equal(rendered, 1);
assert.deepEqual(progress, [1, 2]);
assert.equal(notices.at(-1).kind, 'warning');
assert.equal(state.chosen[0], '직접 쓴 문장');
assert.equal(state.ai[0], '다른 문단 0' + note);
assert.equal(state.chosen[30], '다른 문단 30');
assert.equal(m.extra.display_text, a);
assert.equal(reviewFor(m, seg), state);
assert.deepEqual(reviewGroups(state).map(g => g.length), [28]);

state.view = null;
context.generateRaw = async ({ prompt }) => {
    prompts.push(prompt);
    return Array.from({ length: 28 }, (_, i) => '[#' + (i + 1) + '] (B)').join('\n');
};
await recommend(0, m, state);
assert.equal(prompts.length, 3);
assert.equal(prompts.at(-1).at(-1).content.split('\n')[0], '[#1] SOURCE: Source paragraph 2');
assert.equal(notices.at(-1).kind, 'success');
assert.equal(Object.keys(state.ai).length, 31);
const before = state.chosen.slice();
context.generateRaw = async () => '응답 형식 오류';
await recommend(0, m, state);
assert.deepEqual(state.ai, {});
assert.deepEqual(state.chosen, before);
assert.equal(notices.at(-1).kind, 'error');

let calls = 0;
context.generateRaw = async () => {
    calls++;
    storeTranslation(m, a + ' 변경', { keepPrev: true });
    return '[#1] A';
};
await recommend(0, m, state);
assert.equal(calls, 1);
assert.equal(reviewMatches(m, state), false);
assert.notEqual(reviewFor(m, seg), state);
assert.deepEqual(state.ai, {});
console.log('Background review, blind ordering, notes, partial retries, bad responses and invalidation passed');
