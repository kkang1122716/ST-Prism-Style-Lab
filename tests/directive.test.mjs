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
    const rules = taskRules(lang, from);
    assert.equal(rules.match(/^## \d+\./gm).length, 8);
    assert.equal(rules.includes('손모가지'), lang === 'Korean');
    for (const system of [
        buildSystem({ settings: { langPrompts: { [lang]: 'My style' } }, sourceLang: from, targetLang: lang, text }),
        buildMergeSystem(lang, '', '', from), buildPolishSystem(lang, from),
    ]) {
        assert.equal(system.split(rules).length, 2);
        assert.doesNotMatch(system, /only words that exist in a standard dictionary/);
    }
}
for (const s of systems) {
    assert.ok(s.includes(taskRules(to, from)));
    assert.match(s, /분석질하다/);
    assert.match(s, /그랬잖아/);
    assert.match(s, /recurring wording/);
    assert.match(s, /One input line = one output line/);
}
console.log('Balanced and martial share rules, separate cache entries and preserve the same source.');

for (const [source, count, label] of [
    ['English', 5, 'English'], ['Chinese (Simplified)', 4, 'Chinese'],
    ['Chinese (Traditional)', 4, 'Chinese'], ['Japanese', 4, 'Japanese'],
    ['French', 0], ['Auto', 0],
]) {
    const rules = taskRules('Korean', source);
    assert.equal((rules.match(/^Source: /gm) || []).length, count);
    assert.deepEqual(rules.match(/^## \w+ → Korean/gm) || [], count ? ['## ' + label + ' → Korean'] : []);
    assert.equal((rules.match(/^\| .* \/ .* \|/gm) || []).length, 5);
    assert.doesNotMatch(rules, /Output format|\[#1\]/);
    assert.match(rules, /not its word order or word-for-word correspondence/);
    if (label === 'Chinese') {
        assert.match(rules, /꼭 찐빵처럼 부었구나/);
        assert.match(rules, /지금의 반응과 지난번의 행동/);
    }
    for (const target of ['English', 'Japanese', 'Chinese (Traditional)']) {
        assert.doesNotMatch(taskRules(target, source), /[가-힣]|Translation Examples/);
    }
    for (const prompt of [
        buildSystem({ settings, sourceLang: source, targetLang: 'Korean', text }),
        buildMergeSystem('Korean', '', '', source), buildPolishSystem('Korean', source),
    ]) {
        assert.equal(prompt.split(rules).length, 2);
        assert.equal(prompt.split('# Output format (mandatory)').length, 2);
    }
}
