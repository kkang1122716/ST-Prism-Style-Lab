import assert from 'node:assert/strict';
import { mergeBook } from '../src/book.js';
import { mergeTerms, compactGlossary, scanTerms, matchingTerms } from '../lib/glossary.js';
import { buildScanSystem, characterGuidance } from '../lib/prompt.js';

const names = { src: '赵云, 趙雲, Zhao Yun', dst: '조운' };
const full = { src: '赵子龙', dst: '조자룡' };
const courtesy = { src: '子龙', dst: '자룡' };
const title = { src: '赵将军', dst: '조 장군' };
const rows = [names, full, courtesy, title];
const old = [{ src: '赵云, 趙雲, Zhao Yun, 赵子龙, 子龙, 赵将军', dst: '조운' }];
assert.deepEqual(mergeTerms(old, rows, true).glossary, rows);
assert.deepEqual(mergeTerms(rows, rows, true), { glossary: rows, added: 0, updated: 0 });
assert.deepEqual(mergeTerms(old, [title], false).glossary, old);
assert.deepEqual(mergeTerms(old, [title], true).glossary, [
    title, { src: '赵云, 趙雲, Zhao Yun, 赵子龙, 子龙', dst: '조운' },
]);
assert.deepEqual(mergeTerms([names], [{ src: '赵云, 子龙', dst: '자룡' }], false).glossary, [names, courtesy]);
const shared = [names, { src: '云', dst: names.dst }];
assert.deepEqual(mergeTerms([names], shared, false).glossary, shared);
assert.equal(compactGlossary(shared).merged, 0);
assert.equal(compactGlossary(rows, new Set([1, 2])).merged, 0);
assert.equal(compactGlossary([...shared, { src: 'Zhaoyun', dst: names.dst }], new Set([0, 2])).glossary[1].src, '云');

const collected = scanTerms([
    { src: '赵云', spellings: ['趙雲', 'Zhao Yun', '赵子龙', '子龙', '赵将军', '云'], dst: '조운' },
    full, courtesy, title, ...old,
]);
assert.deepEqual(collected, { terms: rows, skipped: 1 });
assert.deepEqual(scanTerms([{ src: '赵云', spellings: ['趙雲', '赵公', '赵子龙', 'Zhao Yun'], dst: '조운' }]).terms, [names]);
assert.match(characterGuidance({
    settings: {}, text: '走吧。', speaker: '赵云',
    book: { voices: [{ name: '조운', style: '목소리' }], glossary: rows },
}), /목소리/);
for (const custom of ['', 'User collection prompt']) {
    const prompt = buildScanSystem('Korean', custom, 'Chinese');
    assert.match(prompt, /"spellings":\[\]/);
    assert.match(prompt, /Voice aliases must never determine/);
    assert.doesNotMatch(prompt, /"src": "公台, 公臺"/);
}
assert.deepEqual(matchingTerms(rows, '赵子龙').map(t => t.src), ['赵子龙']);
assert.deepEqual(matchingTerms(rows, '子龙 赵子龙').map(t => t.src), ['赵子龙', '子龙']);
const book = { voices: [], glossary: [], examples: [] };
mergeBook(book, { voices: [
    { name: '赵云', aliases: '赵将军, 子龙, 将军', style: '말투 1' },
    { name: '马超', aliases: '马将军, 将军', style: '말투 2' },
], glossary: rows }, false);
assert.equal(book.voices.length, 2);
const prompt = characterGuidance({ settings: {}, text: '子龙！', book });
assert.match(prompt, /말투 1/);
assert.match(prompt, /子龙 → 자룡/);
assert.doesNotMatch(prompt, /조운|말투 2|赵将军/);
console.log('Scan variants, selected grouping, speaker lookup, exact terms and split imports passed');
