import assert from 'node:assert/strict';
import { S, versionsOf, methodLabel, translateSlots, storeTranslation, buildMessages } from '../src/core.js';
import { runScan, scanMaterial, mergeBook } from '../src/book.js';
import { assemble } from '../lib/segment.js';

const cache = new Map(), calls = [];
const c = {
    extensionSettings: {}, chat: [], characterId: 0, characters: [{ name: 'A', avatar: 'a' }],
    saveSettingsDebounced() {},
    generateRaw: async ({ prompt }) => {
        calls.push(prompt);
        return '그래.\n\n그렇군.';
    },
};
globalThis.SillyTavern = { getContext: () => c, libs: { localforage: { createInstance: () => ({
    getItem: async key => cache.get(key), setItem: async (key, v) => cache.set(key, v),
}) } } };
const s = Object.assign(S(), { apiMode: 'main', skipSameLang: false });
assert.equal(s.wholeText, true);
const options = { from: 'English', to: 'Korean', nuance: 3 };
const source = 'Right.\n\nRight.';
const res = await translateSlots(source, options);
assert.equal(res.method, "whole");
assert.equal(calls.length, 1);
assert.match(calls[0].at(-1).content, /<segments>\nRight\.\n\nRight\.\n<\/segments>/);
assert.doesNotMatch(calls[0][0].content, /\[#1\]/);
assert.deepEqual(res.out, ['그래.', '그렇군.']);
assert.deepEqual((await translateSlots(source, options)).out, res.out);
assert.equal(calls.length, 1);
const message = { mes: source };
storeTranslation(message, assemble(res.seg, res.out));
assert.equal(message.mes, source);
assert.equal(message.extra.display_text, '그래.\n\n그렇군.');
c.chat.push(message);
const context = () => buildMessages({ ...options, source: 'Next', mesId: 1, batchBodies: ['Next'], passage: true })[0].content;
assert.match(context(), /그렇군/);
s.contextOn = false;
assert.doesNotMatch(context(), /그렇군/);
let n = 0;
c.generateRaw = async ({ prompt }) => {
    assert.equal(prompt.at(-1).content.includes('[#1]'), n > 0);
    return n++ ? '[#1] 가\n[#2] 나' : '합쳐진 문장';
};
const retry = await translateSlots('One\nTwo', options);
assert.equal(retry.method, 'retry');
assert.equal((await translateSlots('One\nTwo', options)).method, 'retry');
assert.deepEqual(retry.out, ['가', '나']);
assert.equal(n, 2);

Object.assign(s.scan, { chat: true, chatCount: 1, chunkSize: 2000 });
c.chat = [{ name: 'A', mes: 'START' + 'x'.repeat(16000) + 'END' }];
const material = await scanMaterial();
assert.match(material.join(''), /START.*END/s);
assert.ok(material.every(x => x.length <= 2000));
Object.assign(s.scan, { chat: false, card: true, kind: 'voices' });
c.characters[0].description = 'She speaks formally to Lee.\n' + 'x'.repeat(1960) + '\nOnly her brother gets a nickname.';
n = 0;
c.generateRaw = async ({ prompt }) => {
    assert.doesNotMatch(prompt[1].content, /Recent story|START/);
    assert.match(prompt[0].content, /negation, exceptions/);
    return JSON.stringify({ voices: [{ name: 'A', style: n++ ? '동생만 별명으로 부른다.' : '리에게 존댓말.' }] });
};
await runScan(() => {}, () => {});
const book = s.books['c:a'];
assert.equal(n, 2);
assert.equal(book.voices[0].style, '리에게 존댓말.\n동생만 별명으로 부른다.');
const session = { written: new Map(), limit: 220 };
const data = { voices: [{ name: 'A', style: '추가' }] };
mergeBook(book, data, false, session);
assert.doesNotMatch(book.voices[0].style, /추가/);
session.written.set(book.voices[0], book.voices[0].style);
book.voices[0].style = '직접 수정';
mergeBook(book, data, false, session);
assert.equal(book.voices[0].style, '직접 수정');

const record = { mes: 'Hello' };
storeTranslation(record, '안녕');
assert.equal(methodLabel(versionsOf(record)[0].method), '방식 미기록');
for (const method of ['whole', 'numbered']) storeTranslation(record, '안녕', { method, keepPrev: true });
assert.deepEqual(versionsOf(record).map(v => v.method), ['numbered', 'whole', undefined]);
c.generateRaw = async ({ prompt }) => {
    assert.match(prompt.at(-1).content, /\[#1\] Hello/);
    return '[#1] 안녕';
};
assert.equal((await translateSlots('Hello', { ...options, wholeText: false, fresh: true })).method, 'numbered');
assert.equal((await translateSlots('Hello', { ...options, only: [0], fresh: true })).method, 'paragraph');
assert.equal(s.wholeText, true);
