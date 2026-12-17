import assert from 'node:assert/strict';
import { resetAutoQueue } from '../src/chat.js';
import { hooks, storeTranslation } from '../src/core.js';

const m = { mes: 'Good morning.' };
const box = {
    textContent: m.mes, firstChild: {}, querySelector: () => null,
    set innerHTML(value) { this.textContent = value; this.firstChild = {}; },
};
let original = false, editing = false, observer;
const node = {
    classList: { contains: k => original && k === 'pz-orig-view', toggle() {} },
    matches: () => original,
    querySelector: k => k === '.mes_text' ? box : k === '.pz-btn' || editing,
};
globalThis.$ = () => ({ 0: node, length: 1, hasClass: () => original });
globalThis.MutationObserver = class {
    constructor(check) { this.check = check; observer = this; }
    observe() { this.active = true; }
    disconnect() { this.active = false; }
};
const c = {
    chat: [m], extensionSettings: {}, messageFormatting: t => t,
    updateMessageBlock(id, message, options) {
        if (options?.rerenderMessage !== false) box.innerHTML = message.extra.display_text;
    },
};
globalThis.SillyTavern = { getContext: () => c };
storeTranslation(m, '좋은 아침.');
hooks.onDone(0, true);
assert.equal(box.textContent, '좋은 아침.');
box.innerHTML = m.mes;
observer.check();
assert.equal(box.textContent, '좋은 아침.');
box.innerHTML = 'Interactive card';
observer.check();
assert.equal(box.textContent, 'Interactive card');
original = true;
box.innerHTML = m.mes;
observer.check();
assert.equal(box.textContent, m.mes);
assert.equal(observer.active, false);
original = false;
hooks.onDone(0, true);
editing = true;
box.innerHTML = 'Edit in progress';
observer.check();
assert.equal(box.textContent, 'Edit in progress');
assert.equal(observer.active, false);
editing = false;
hooks.onDone(0, true);
resetAutoQueue();
assert.equal(observer.active, false);

// A late stream finalizer can replace both the record and the DOM.
let saves = 0;
c.saveChat = async () => { saves++; };
hooks.onDone(0, true);
const clone = c.chat[0] = { mes: m.mes, extra: {} };
box.innerHTML = clone.mes;
observer.check();
assert.equal(box.textContent, '좋은 아침.');
assert.equal(clone.extra.display_text, '좋은 아침.');
assert.equal(saves, 1);
clone.extra.display_text = '다른 번역';
observer.check();
assert.equal(observer.active, false);
assert.equal(clone.extra.display_text, '다른 번역');
resetAutoQueue();
