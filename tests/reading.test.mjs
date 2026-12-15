import assert from 'node:assert/strict';
import { S, storeTranslation, isOurs } from '../src/core.js';
import { originalHtml, slotsOfBlock } from '../src/chat.js';
import { scanMaterial } from '../src/book.js';

const c = {
    extensionSettings: {}, chat: [{ mes: 'sample story' }], name1: 'Reader',
    powerUserSettings: { persona_description: 'Speaks formally.' },
    substituteParams: text => text,
};
globalThis.SillyTavern = { getContext: () => c };
const sc = S().scan;
assert.equal(sc.persona, false);
assert.doesNotMatch((await scanMaterial()).join(''), /Speaks formally/);
Object.assign(sc, { persona: true, chat: false });
assert.deepEqual(await scanMaterial(), ['### User persona: Reader\nSpeaks formally.']);
delete c.powerUserSettings;
c.getCharacterCardFields = () => ({ persona: 'Backup description' });
assert.match((await scanMaterial())[0], /Backup description/);
console.log('Persona opt-in, fallback and source isolation passed');

function paragraph(value) {
    return { firstChild: { nodeType: 3, data: value }, closest: () => null };
}
const message = { mes: 'A｜"First line."\n\nB｜"Second line."' };
storeTranslation(message, '가｜"...첫 문장."\n\n나｜"다음 문장."');
const block = paragraph('가｜“ …▶첫 문장.”');
assert.equal(originalHtml(message, 0, block, null), 'A｜&quot;First line.&quot;');
assert.deepEqual(slotsOfBlock(message, block), [0]);
assert.deepEqual(slotsOfBlock(message, paragraph('가｜"...첫 문장." 나｜"다음 문장."')), [0, 1]);
assert.equal(originalHtml(message, 0, paragraph('unrelated widget'), null), null);
storeTranslation(message, '같음\n\n같음');
assert.deepEqual(slotsOfBlock(message, paragraph('같음')), []);
assert.equal(isOurs(message), true);
message.mes += ' edited';
assert.equal(isOurs(message), false);
console.log('Original lookup, paragraph targeting, ambiguity and edit invalidation passed');

const { dialoguePairs } = await import('../src/chat.js');
assert.deepEqual(dialoguePairs({ body: 'He said, "Hello."' }, '그가 말했다. “안녕.”'), [{ source: '"Hello."', target: '“안녕.”' }]);
assert.deepEqual(dialoguePairs({ body: '「你好」' }, '안녕'), [{ source: '「你好」', target: '안녕' }]);
assert.deepEqual(dialoguePairs({ body: '「你好」', status: true }, '“안녕”'), []);
assert.equal(dialoguePairs({ body: '「はい」「いいえ」' }, '“네.” “아니요.”').length, 2);
