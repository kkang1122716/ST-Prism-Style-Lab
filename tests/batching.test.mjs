import assert from 'node:assert/strict';
import { S, requestGroups, translateSlots, translationTargets } from '../src/core.js';

const calls = [];
const context = {
    extensionSettings: {}, chat: [],
    generateRaw: async ({ prompt }) => {
        const lines = prompt.at(-1).content.split('\n').filter(line => /^\[#\d+\] /.test(line));
        calls.push(lines);
        return lines.join('\n');
    },
};
globalThis.SillyTavern = { getContext: () => context };
const s = S();
assert.equal(s.uiFontSize, 12);
assert.equal(s.uiCaptionSize, 11);
s.cacheOn = false;
s.wholeText = false;

async function check(text, limit, expected) {
    calls.length = 0;
    s.batchChars = limit;
    const { bodies, targets } = translationTargets(text, 'Korean');
    const preview = requestGroups(bodies, targets);
    assert.deepEqual(preview.map(g => g.length), expected);
    const result = await translateSlots(text, { from: 'English', to: 'Korean', nuance: 3 });
    assert.equal(result.missing, 0);
    assert.deepEqual(calls.map(g => g.length), expected);
    assert.deepEqual(calls.flat().map(line => line.replace(/^\[#\d+\] /, '')), targets.map(i => bodies[i]));
}

const source = ['a'.repeat(4962), '이미 한국어인 문장', 'b'.repeat(1006)].join('\n\n');
await check(source, 5000, [1, 1]);
await check(source, 10000, [2]);
await check('이미 한국어인 문장', 5000, []);
const manyLines = Array.from({ length: 64 }, (_, i) => 'line ' + i).join('\n');
await check(manyLines, 5000, [63, 1]);
await check(manyLines, 0, [64]);
console.log('Preview matches translation calls for size, language and line limits');
