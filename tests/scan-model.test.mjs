import assert from 'node:assert/strict';
import { parseScan, scanRoute } from '../lib/scan.js';
import { S } from '../src/core.js';
import { runScan } from '../src/book.js';

const bad = '{"voices":[{"name":"A","style":"}{ ,] \\"hi\\""} {"name":"B"},],"glossary":[]}';
assert.throws(() => JSON.parse(bad), SyntaxError);
const fixed = parseScan(bad);
assert.deepEqual(fixed.voices.map(v => v.name), ['A', 'B']);
assert.equal(fixed.voices[0].style, '}{ ,] "hi"');
assert.equal(fixed.partial, false);
assert.deepEqual(parseScan('{"glossary":[{"src":"A","spellings":["a" "b"]}]}').glossary[0].spellings, ['a','b']);
const cut = parseScan('{"voices":[{"name":"A"}],"glossary":[{"src":"a","dst":"가"},{"src":"b');
assert.equal(cut.partial, true);
assert.equal(cut.voices.length, 1);
assert.equal(cut.glossary.length, 1);
assert.throws(() => parseScan('{"voices":[{"name":"A'), /JSON/);
assert.throws(() => parseScan('{"voices":{}}'), /JSON/);

let used;
const reply = '{"voices":[],"glossary":[]}';
const c = {
    extensionSettings: {}, characterId: 0, chatId: 'one',
    characters: [{ name:'A', avatar:'a', description:'A' }],
    substituteParams: t => t, saveSettingsDebounced() {}, getRequestHeaders: () => ({}),
    ConnectionManagerRequestService: { async sendRequest(id) { used = id; return reply; } },
};
globalThis.SillyTavern = { getContext: () => c };
globalThis.toastr = { success() {} };
const s = S();
Object.assign(s.scan, { card:true, chat:false });
Object.assign(s, { apiMode:'profile', profileId:'translator' });
s.proxy.key = 'translation-only';
assert.equal(s.scan.modelMode, 'same');
await runScan();
assert.equal(used, 'translator');
s.scan.modelMode = 'profile';
assert.throws(() => scanRoute(s), /프로필/);
s.scan.profileId = 'collector';
await runScan();
assert.equal(used, 'collector');
s.scan.modelMode = 'proxy';
assert.throws(() => scanRoute(s), /주소/);
Object.assign(s.scanProxy, { url:'https://example.com/v1', key:'scan-only', model:'collector-model' });
globalThis.fetch = async (_, { body }) => {
    used = JSON.parse(body);
    return { ok:true, json:async () => ({ choices:[{ message:{ content:reply } }] }) };
};
await runScan();
assert.equal(used.model, 'collector-model');
assert.equal(used.proxy_password, 'scan-only');
assert.equal(s.profileId, 'translator');
assert.equal(s.proxy.key, 'translation-only');
assert.equal(s.apiMode, 'profile');
