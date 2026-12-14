import assert from 'node:assert/strict';
import { mergeBook, scanMaterial, syncWorld } from '../src/book.js';
import { S } from '../src/core.js';
import { cleanTerms, directionalTerms } from '../lib/book-terms.js';
import { buildSystem } from '../lib/prompt.js';

const c = {
    extensionSettings: {}, chatId: 'a', chat: [], characterId: 0,
    characters: ['A', 'B'].map(name => ({ name, avatar: name, data: {extensions:{world:name}} })),
    getWorldInfoNames: () => ['A','B','other'],
    loadWorldInfo: async name => ({entries: {1:{uid:1,content:'Material '+name}}}),
};
globalThis.SillyTavern = {getContext: () => c};
const sc = S().scan;
Object.assign(sc, { world:true, chat:false, worldBooks:['other'], worldMode:'pick', worldPicked:{other:['1']} });
syncWorld();
assert.deepEqual(sc.worldBooks,['A']);
sc.worldBooks = [];
syncWorld();
assert.deepEqual(sc.worldBooks,[]);
sc.worldBooks = ['other'];
sc.worldPicked = {other:['1']};
c.characterId = 1;
assert.match((await scanMaterial()).join(''), /Material B/);
assert.deepEqual(sc.worldPicked,{});
assert.deepEqual(sc.worldBooks,['B']);
c.characters[1].data.extensions.world = 'other';
c.chatMetadata = {world_info:'chat book'};
syncWorld();
assert.deepEqual(sc.worldBooks,['other','chat book']);
c.chatMetadata = {};
c.groupId = 'g';
c.groups = [{id:'g',members:['A','B']}];
syncWorld();
assert.deepEqual(sc.worldBooks,['A','other']);

const voices = [{name:'조자룡',aliases:'趙子龍, 자룡'}];
const rows = [{src:'조자룡, Zhao Zilong, 趙子龍',dst:'조자룡'}, {src:'자룡',dst:'자룡'}];
const opts = {target:'Korean',voices,collecting:true};
const glossary = cleanTerms(rows,{...opts,story:'趙子龍笑了。子龍！'});
assert.deepEqual(glossary,[{src:'趙子龍, Zhao Zilong',dst:'조자룡'},{src:'子龍',dst:'자룡'}]);
assert.equal(cleanTerms(rows,{...opts,story:'趙子龍笑了。'}).length,1);
assert.deepEqual(cleanTerms(glossary,{...opts,story:'趙子龍笑了。子龍！'}),glossary);
assert.deepEqual(cleanTerms([{src:'조자룡',dst:'趙子龍'}],{target:'Chinese',collecting:true}),[{src:'조자룡',dst:'趙子龍'}]);
assert.equal(directionalTerms([...glossary,{src:'別稱',dst:'자룡'}],'Korean','Chinese').length,1);
const system = (sourceLang,targetLang,text) => buildSystem({sourceLang,targetLang,text,settings:{},book:{voices,glossary}});
assert.match(system('Korean','Chinese (Simplified)','자룡'), /자룡 → 子龍/);
assert.match(system('Korean','English','조자룡'), /조자룡 → Zhao Zilong/);
assert.match(system('Chinese','Korean','子龍'), /子龍 → 자룡/);
assert.match(system('Chinese','Korean','子龍'), /Chinese prose into Korean/);
assert.doesNotMatch(system('English','Korean','Hi'), /Chinese prose into Korean/);
console.log('World selection, independent given names and directional glossary passed');

const profiles = { glossary: [], voices: [{ name: 'Alex', style: '직접 작성' }, { name: 'Lee', style: '' }] };
mergeBook(profiles, { voices: [{ name: 'Alex', style: '대체' }, { name: 'Lee', style: '새로 수집' }] }, false);
assert.deepEqual(profiles.voices.map(v => v.style), ['직접 작성', '새로 수집']);
