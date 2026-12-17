import assert from 'node:assert/strict';
import { S, translateSlots, alignPassage } from '../src/core.js';

// Pure alignment: paragraphs with matching line counts are kept, the rest are left empty.
const parts = ['Date: 大燕127年', '\nTime: 戌时三刻', '\n\nWhisper: 呼吸平稳，但脉搏跳得像受惊的麻雀。', '\n\n萧清衍闭上眼。', '\n"你走吧。"', '\n她没有动。'];
assert.deepEqual(
    alignPassage(parts, 'Date: 대연 127년\nTime: 술시 삼각\n\nWhisper: 숨은 고른데 맥박은 놀란 참새처럼 뛰는구나.\n\n소청연은 눈을 감았다.\n"가거라."\n그가 낮게 말했다.\n그녀는 움직이지 않았다.'),
    ['Date: 대연 127년', 'Time: 술시 삼각', 'Whisper: 숨은 고른데 맥박은 놀란 참새처럼 뛰는구나.', null, null, null],
    'a paragraph with an extra line is requested again');
const p2 = ['一段很长的叙述文字在这里。', '\n\n第二段也是叙述。', '\n\n"对白。"', '\n\n最后一段结尾文字。'];
assert.deepEqual(alignPassage(p2, '여기에 아주 긴 서술 문장이 있다.\n\n두 번째 문단도 서술이다.\n"대사."\n\n마지막 문단의 끝 문장.'),
    ['여기에 아주 긴 서술 문장이 있다.', null, null, '마지막 문단의 끝 문장.'], 'two paragraphs merged');
assert.deepEqual(alignPassage(p2, '여기에 아주 긴 서술 문장이 있다.\n\n"대사."\n\n마지막 문단의 끝 문장.'),
    [null, null, '"대사."', '마지막 문단의 끝 문장.'], 'a dropped paragraph leaves its ambiguous neighbour out');
assert.deepEqual(alignPassage(['Short.', '\n\nAnother.'], '완전히 다른 형식의 한 줄'), [null, null]);
assert.deepEqual(alignPassage(['"Hi."', '\n\nShe left.'], '그녀가 떠났다.\n\n"안녕."'), [null, null], 'shapes must agree');

// Whole-passage request with one extra line: kept lines are used, the rest asked again by number.
const c = { extensionSettings: {}, chat: [], characterId: 0, characters: [{ name: 'A', avatar: 'a' }], saveSettingsDebounced() {} };
globalThis.SillyTavern = { getContext: () => c };
Object.assign(S(), { apiMode: 'main', skipSameLang: false, wholeText: true, cacheOn: false });
const source = 'First paragraph is here.\n\nShe closed her eyes.\nHe said nothing.';
const prompts = [];
c.generateRaw = async ({ prompt }) => {
    prompts.push(prompt.at(-1).content);
    return prompts.length === 1
        ? '첫 문단이 여기 있다.\n\n그녀는 눈을 감았다.\n그리고 잠시 뒤,\n그는 아무 말도 하지 않았다.'
        : '[#1] 그녀는 눈을 감았다.\n[#2] 그는 아무 말도 하지 않았다.';
};
const auto = await translateSlots(source, { from: 'English', to: 'Korean', nuance: 3, automatic: true });
assert.equal(prompts.length, 2, 'one small retry after a partial match');
assert.match(prompts[1], /\[#1\] She closed her eyes\.\n\[#2\] He said nothing\./);
assert.doesNotMatch(prompts[1], /First paragraph/);
assert.deepEqual(auto.out, ['첫 문단이 여기 있다.', '그녀는 눈을 감았다.', '그는 아무 말도 하지 않았다.']);

// Nothing matches: an automatic request is still not repeated.
prompts.length = 0;
c.generateRaw = async ({ prompt }) => { prompts.push(prompt); return '하나\n둘\n셋\n넷\n다섯'; };
await assert.rejects(translateSlots('Alpha one.\n\nBeta two.', { from: 'English', to: 'Korean', nuance: 3, automatic: true }));
assert.equal(prompts.length, 1);

// A stored reply can be applied without a new whole request.
prompts.length = 0;
c.generateRaw = async ({ prompt }) => { prompts.push(prompt.at(-1).content); return '[#1] 그녀는 눈을 감았다.\n[#2] 그는 말이 없었다.'; };
const reused = await translateSlots(source, { from: 'English', to: 'Korean', nuance: 3, automatic: true, wholeText: true,
    reuse: '첫 문단이 여기 있다.\n\n그녀는 눈을 감았다.\n그리고\n그는 아무 말도 하지 않았다.' });
assert.equal(prompts.length, 1);
assert.doesNotMatch(prompts[0], /First paragraph/);
assert.deepEqual(reused.out, ['첫 문단이 여기 있다.', '그녀는 눈을 감았다.', '그는 말이 없었다.']);

// The whole-passage request states how many lines to return.
const { buildUser, formatRules } = await import('../lib/prompt.js');
assert.match(buildUser('A\nB\n\nC', '', true), /It has 3 lines, not counting blank lines; your translation must have exactly 3 lines too\./);
assert.doesNotMatch(buildUser('[#1] A\n[#2] B', ''), /It has/);
assert.match(formatRules(false, true), /Never join two source lines into one or break one into two/);
assert.doesNotMatch(formatRules(false, true), /continuous prose/);
