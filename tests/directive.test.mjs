import assert from 'node:assert/strict';
import { taskRules } from '../lib/directive.js';
import { buildSystem, buildMergeSystem, buildPolishSystem } from '../lib/prompt.js';
import { resolveStyle } from '../lib/styles.js';
import { S, translateSlots } from '../src/core.js';

const calls = [], cache = new Map();
const c = {
    chat: [], extensionSettings: {},
    generateRaw: async ({ prompt }) => {
        calls.push(prompt);
        return '[#1] 그는 손목을 돌렸다.';
    },
};
globalThis.SillyTavern = { getContext: () => c, libs: { localforage: { createInstance: () => ({
    getItem: async key => cache.get(key), setItem: async (key, v) => cache.set(key, v),
}) } } };
const settings = Object.assign(S(), { apiMode: 'main', skipSameLang: false, cacheOn: true });
const text = '他转了转手腕。';
const from = 'Chinese (Simplified)', to = 'Korean';
for (const nuance of ['balanced', 'martial', 'balanced', 'martial']) {
    await translateSlots(text, { from, to, nuance });
}
assert.equal(calls.length, 2);
assert.deepEqual(calls[0].at(-1), calls[1].at(-1));
const systems = calls.map(p => p[0].content);
assert.notEqual(systems[0], systems[1]);
const common = systems.map((s, i) => {
    const style = resolveStyle(settings, ['balanced', 'martial'][i]).text;
    assert.ok(s.includes(style));
    return s.replace(style, '');
});
assert.equal(common[0], common[1]);

for (const lang of ['Korean', 'Japanese', 'English']) {
    const rules = taskRules(lang);
    assert.equal(rules.match(/^## \d+\./gm).length, 14);
    assert.equal(rules.includes('손모가지'), lang === 'Korean');
    for (const system of [
        buildSystem({ settings: { langPrompts: { [lang]: 'My style' } }, sourceLang: from, targetLang: lang, text }),
        buildMergeSystem(lang), buildPolishSystem(lang, from),
    ]) {
        assert.equal(system.split(rules).length, 2);
        assert.doesNotMatch(system, /only words that exist in a standard dictionary/);
    }
}
for (const s of systems) {
    assert.ok(s.includes(taskRules(to)));
    assert.match(s, /분석질하다/);
    assert.match(s, /그랬잖아/);
    assert.match(s, /echoed wording/);
    assert.match(s, /One input line = one output line/);
}
console.log('Balanced and martial share rules, separate cache entries and preserve the same source.');
