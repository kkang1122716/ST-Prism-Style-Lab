import assert from 'node:assert/strict';
import { rolePriorities, taskBody, taskRules } from '../lib/directive.js';
import { buildSystem, buildMergeSystem, buildPolishSystem } from '../lib/prompt.js';
import { resolveStyle } from '../lib/styles.js';
import { S, translateSlots } from '../src/core.js';

function checkRules(prompt, target, source) {
    assert.equal(prompt.split(rolePriorities).length, 2);
    assert.equal(prompt.split(taskBody(target, source)).length, 2);
    assert.ok(prompt.indexOf(rolePriorities) < prompt.indexOf('## 1. Reading'));
}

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
        checkRules(system, lang, from);
        assert.doesNotMatch(system, /only words that exist in a standard dictionary/);
    }
}
for (const s of systems) {
    checkRules(s, to, from);
    assert.ok(s.startsWith(rolePriorities));
    assert.match(s, /# Style[\s\S]*original meaning\.[\s\S]*## 1\. Reading/);
    assert.doesNotMatch(s, /original wording|Preserve each speaker’s voice|Choose equivalent idioms/);
    assert.match(s, /분석질하다/);
    assert.match(s, /그랬잖아/);
    assert.match(s, /recurring wording/);
    assert.match(s, /Translate the entire passage/);
}
console.log('Balanced and martial share rules, separate cache entries and preserve the same source.');

for (const [source, count, label] of [
    ['English', 6, 'English'], ['Chinese (Simplified)', 4, 'Chinese'],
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
        checkRules(prompt, 'Korean', source);
        assert.equal((prompt.match(/^Source: /gm) || []).length, count);
        assert.match(prompt, /# Final Check[\s\S]*# Task Boundaries/);
        assert.equal(prompt.split('# Output format (mandatory)').length, 2);
    }
}

const layered = {
    langPrompts: { Korean: 'COMMON {{nuance}}', 'English>Korean': 'EXTRA {{nuance}}' },
    promptModes: { 'English>Korean': 'append' },
};
const make = () => buildSystem({ settings: layered, sourceLang: 'English', targetLang: 'Korean', text: 'Hello' });
assert.match(make(), /COMMON [\s\S]*EXTRA/);
assert.equal(make().match(/Express every detail/g).length, 1);
layered.promptModes.Korean = 'append';
assert.match(make(), /Translate from English into Korean[\s\S]*COMMON [\s\S]*EXTRA/);
layered.promptModes['English>Korean'] = 'replace';
assert.doesNotMatch(make(), /COMMON/);
assert.match(make(), /EXTRA/);
assert.match(taskRules('Korean', 'Chinese (Traditional)'), /没得商量.*양보 못 한다.*压下去大半/);
assert.doesNotMatch(taskRules('Korean', 'English'), /没得商量/);

const english = taskRules('Korean', 'English');
assert.match(english, /양쪽 모두 해요체/);
assert.match(english, /간 보고 있던 건 너야/);
assert.match(english, /생략된 목적어와 미완결 어미/);
assert.match(english, /원문에 그에 견줄 욕설/);
assert.doesNotMatch(taskRules('Korean', 'Japanese'), /간 보고 있던 건 너야/);
