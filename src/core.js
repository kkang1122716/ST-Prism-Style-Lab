import { previewDraft, inspectDraft } from '../lib/recovery.js';
import { trace } from '../lib/trace.js';
import { directionalTerms } from '../lib/book-terms.js';
import { taskRules } from '../lib/directive.js';
import { legacy, resolveStyle, library } from '../lib/styles.js';
// Core: settings, the character book, the translation pipeline and per-message state.
//
// Storage policy
// - The translation of a message lives in message.extra.display_text, SillyTavern's own
//   field. ST renders it with or without this extension, so translations survive even if
//   Prism is removed.
// - message.extra.prism = { h, n, alt?, p? } marks a translation as Prism's: h = hash of the
//   source it belongs to, n = nuance used, alt = older versions kept for comparison,
//   p = 1 when only some paragraphs were translated.
// - A passage or line cache in IndexedDB (lib/cache.js) avoids paying twice for the same line.

import { hash, segmentize, assemble, extractBodies, numbered, parseNumbered, tidy, batches, suspicious, acceptLine, statusBody, fixedStatus } from '../lib/segment.js';
import { characterGuidance, buildSystem, buildUser, presetMessages, promptFor, splitWords, pairKey, LANGS, LANG_LABEL, termSources, buildPolishSystem, buildPolishUser } from '../lib/prompt.js';
import { callModel, cancelledError } from '../lib/api.js';
import { isInLanguage, detectLanguage, sameLanguage } from '../lib/lang.js';
import { cacheGet, cacheSetMany } from '../lib/cache.js';
import { supplementTimeNotes, extractNotes, attachNotes, stripMarks, textWithoutNotes, toMarked } from '../lib/notes.js';
import { expandedLines, shortLines, sameSize } from '../lib/check.js';

export const MODULE = 'prism_style_lab';
export const ctx = () => SillyTavern.getContext();

export const DEFAULTS = Object.freeze({
    enabled: true,
    // when to translate
    autoTranslate: true,
    autoGreeting: false,
    translateUser: false,
    skipSameLang: true,
    retranslateOnEdit: true,
    viewLang: 'Korean',
    storyLang: 'English',
    // style
    keywords: {}, recipes: {},
    contextOn: true,
    contextCount: 2,
    keepWords: '',
    readerNotes: '',
    scanPrompt: '',
    noteLevel: 'normal',
    notes: true,                // translator's notes (역주) under the lines that need them
    notePlace: 'end',           // 'end': numbered across the message and listed at its end; 'line': under each line
    classicRead: true,          // classical idioms and verses: read aloud in hanja sound, meaning in a note
    // reading
    uiFontSize: 12, uiCaptionSize: 11, wholeText: true,
    uiTheme: 'glass',           // settings panel look: glass | soft | flat
    uiMode: 'auto',             // settings panel brightness: auto (follows the SillyTavern theme) | light | dark
    tapOriginal: true,
    origMode: 'below',          // below | bubble | replace
    paraActions: true,          // retranslate / edit buttons under a tapped paragraph
    paraTapTranslate: true,     // tap an untranslated paragraph -> "translate this paragraph" chip
    // buttons
    btnPlace: 'menu',           // menu | bar
    btns: { tr: true, redo: true, versions: true, edit: true },
    inputButton: true,
    settingsButton: false,
    launcher: { collect: false, style: false, prompt: false, model: false, store: false },
    // model
    apiMode: 'main',
    profileId: '',
    profileTemperature: '',
    proxy: { provider: 'openai', url: '', key: '', model: '', temperature: 0.4 },
    maxTokens: 4000,
    concurrency: 2,
    batchChars: 5000,           // characters per request; 0 = send each message in one request
    // prompt
    promptMode: 'translator',   // translator | preset
    langPrompts: {},
    promptModes: {},
    pairDialogue: false,
    // book
    useBook: true,
    learnEdits: true,           // lines fixed in the editor are kept and sent as examples of preferred wording
    scanProxy: { provider: 'openai', url: '', key: '', model: '', temperature: 0.4 },
    scan: { kind: 'both', modelMode: 'same', profileId: '', chunkSize: 8000, voiceDepth: 'balanced', chat: true, chatCount: 20, persona: false, card: false, world: false, worldBooks: [], worldMode: 'all', worldPicked: {} },
    books: {},
    // storage
    keepVersions: 3,
    polish: false,              // 다듬기 단계 (experimental): a second request rewords lines that read as translated
    clearAltOnMerge: true,
    mergePrefer: '',            // how the AI picks between versions: '' | 'natural' | 'literal'
    cacheOn: true,
    cacheMax: 3000,
});

// Account-scoped fallback for extension updates that lose the settings entry.
// Do not duplicate credentials, connection URLs, or character books.
const backupKey = MODULE + '.preferences.v1';
const preferenceKeys = [...Object.keys(DEFAULTS), 'styleChoice'].filter(k => k !== 'books' && k !== 'proxy' && k !== 'scanProxy');
function readPreferences(storage) {
    try {
        const data = JSON.parse(storage?.getItem?.(backupKey) || 'null');
        if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    } catch { /* unavailable or old account storage */ }
    return null;
}

function snapshot(storage, settings) {
    if (!storage?.setItem) return;
    try {
        const prefs = {};
        for (const k of preferenceKeys) prefs[k] = settings[k];
        const raw = JSON.stringify(prefs);
        if (storage.getItem(backupKey) !== raw) storage.setItem(backupKey, raw);
    } catch { /* regular SillyTavern settings remain authoritative */ }
}

const scheduled = new WeakMap();
// SillyTavern replaces the settings object when loading another profile.
const initialized = new WeakSet();
function globalSettings() {
    const { extensionSettings: all, accountStorage } = ctx();
    if (initialized.has(all[MODULE])) return all[MODULE];
    const prefs = readPreferences(accountStorage);
    if (!all[MODULE]) {
        // Seed once. Keep credentials in the original extension only.
        const previous = all.prism_translator;
        const copy = previous ? structuredClone(previous) : structuredClone(DEFAULTS);
        if (copy.proxy) copy.proxy.key = '';
        if (copy.scanProxy) copy.scanProxy.key = '';
        copy.autoTranslate = copy.autoGreeting = copy.clearAltOnMerge = false;
        all[MODULE] = copy;
        if (prefs) {
            for (const key of preferenceKeys) if (Object.hasOwn(prefs, key)) copy[key] = prefs[key];
        }
    }
    const s = all[MODULE];
    if (prefs?.styleChoice && !Object.hasOwn(s, 'styleChoice')) s.styleChoice = prefs.styleChoice;
    for (const [k, v] of Object.entries(DEFAULTS)) {
        if (!Object.hasOwn(s, k)) s[k] = (preferenceKeys.includes(k) ? prefs?.[k] : null) ?? structuredClone(v);
        if (v && typeof v === 'object' && !Array.isArray(v) && k !== 'books' && k !== 'langPrompts') {
            for (const [k2, v2] of Object.entries(v)) if (!Object.hasOwn(s[k], k2)) s[k][k2] = structuredClone(v2);
        }
    }
    if (Object.hasOwn(s, 'scanMessages')) { s.scan.chatCount = s.scanMessages; delete s.scanMessages; }
    s.styleChoice ??= legacy(s.nuance);
    initialized.add(s);
    snapshot(accountStorage, s);
    return s;
}

// Only translation preferences can travel with an exported chat. Never read
// connection settings, credentials or arbitrary object keys from its metadata.
export const chatFields = Object.freeze({
    storyLang: '이야기 언어', viewLang: '보는 언어', notes: '역주 달기', noteLevel: '역주 상세도',
    pairDialogue: '대사 원문 병기', classicRead: '고전 한자음', contextOn: '앞 번역 참고', wholeText: '본문 전체 번역',
});

function validField(key, value) {
    if (!Object.hasOwn(chatFields, key)) return false;
    if (key === 'storyLang' || key === 'viewLang') return LANGS.includes(value) || (key === 'storyLang' && value === 'Auto');
    if (key === 'noteLevel') return ['normal', 'detailed', 'thorough'].includes(value);
    return typeof value === 'boolean';
}

function chatValues() {
    const values = ctx().chatMetadata?.prism_lab_options;
    return values && typeof values === 'object' && !Array.isArray(values) && inChat() ? values : null;
}

function pinned(values, key) {
    return !!values && Object.hasOwn(values, key) && validField(key, values[key]);
}
export const chatPinned = key => pinned(chatValues(), key);

function saveOptions(c) {
    if (c.saveMetadataDebounced) c.saveMetadataDebounced();
    else c.saveMetadata?.();
}

export function pinChatField(key, enabled) {
    const c = ctx(), md = c.chatMetadata;
    if (!inChat() || !md || !Object.hasOwn(chatFields, key)) return false;
    const values = chatValues() || {};
    if (enabled) values[key] = S()[key];
    else delete values[key];
    if (Object.keys(values).length) md.prism_lab_options = values;
    else delete md.prism_lab_options;
    saveOptions(c);
    return true;
}

// Keep the underlying account settings intact, including when save() snapshots them.
const views = new WeakMap();
export function S() {
    const base = globalSettings(), values = chatValues();
    if (!values) return base;
    const cached = views.get(values);
    if (cached?.base === base) return cached.view;
    const view = new Proxy(base, {
        get(target, key) {
            return pinned(values, key) ? values[key] : target[key];
        },
        set(target, key, value) {
            if (!pinned(values, key)) return Reflect.set(target, key, value);
            if (validField(key, value) && values[key] !== value && values === chatValues()) {
                values[key] = value;
                saveOptions(ctx());
            }
            return true;
        },
    });
    views.set(values, { base, view });
    return view;
}

export function activeChoice() {
    const id = ctx().chatMetadata?.prism_lab_style ?? S().styleChoice;
    if (id?.picks && typeof id.picks === 'object') return { name: '사용자 설정', picks: id.picks, note: typeof id.note === 'string' ? id.note : '' };
    return typeof id === 'string' && Object.hasOwn(library(S()), id) ? id : 'balanced';
}
export const currentStyle = () => resolveStyle(S(), activeChoice());
export function save() {
    const c = ctx(), settings = globalSettings();
    c.saveSettingsDebounced();
    if (!c.accountStorage) return;
    clearTimeout(scheduled.get(settings));
    scheduled.set(settings, setTimeout(() => {
        if (ctx().extensionSettings[MODULE] === settings) snapshot(c.accountStorage, settings);
    }, 180));
}

/* ---------------- per-chat auto translation ---------------- */

/** This chat's own auto-translation choice: true / false, or null to follow the setting. */
export function chatAuto() {
    const v = ctx().chatMetadata?.prism_lab_auto;
    return v === true || v === false ? v : null;
}
/** Set (true / false) or clear (null) this chat's own choice. Saved with the chat. */
export function setChatAuto(v) {
    const c = ctx();
    const md = c.chatMetadata;
    if (!md) return false;
    if (v === true || v === false) md.prism_lab_auto = v; else delete md.prism_lab_auto;
    (c.saveMetadataDebounced || c.saveMetadata)?.();
    return true;
}
/** Is a chat open (a place to keep a per-chat choice)? */
export const inChat = () => { const c = ctx(); return !!(c.chatId ?? c.getCurrentChatId?.()); };
/** Does this chat translate new AI messages by itself? */
export const autoOn = () => chatAuto() ?? !!S().autoTranslate;
/** May a changed message be translated again by itself? Never in a chat switched to manual. */
export const editRetranslate = (m) => {
    const s = S();
    return !!(s.enabled && s.retranslateOnEdit && chatAuto() !== false && m && (!m.is_user || s.translateUser));
};
export const esc = (t) => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------------- concurrency ---------------- */

let running = 0;
const queue = [];
export async function withSlot(fn) {
    const s = S();
    // The 'main' route goes through generateRaw, which keeps global state: one at a time.
    const max = s.apiMode === 'main' ? 1 : Math.max(1, Math.min(6, Number(s.concurrency) || 2));
    while (running >= max) await new Promise(r => queue.push(r));
    running++;
    try { return await fn(); } finally { running--; queue.shift()?.(); }
}

/* ---------------- book (voices + glossary), per character or group ---------------- */

export function bookOwner() {
    const c = ctx();
    if (c.groupId) {
        const g = c.groups?.find(x => x.id === c.groupId);
        return { key: `g:${c.groupId}`, name: g?.name || '그룹' };
    }
    const ch = c.characters?.[c.characterId];
    return ch ? { key: `c:${ch.avatar}`, name: ch.name } : null;
}

export function getBook(create = false) {
    const owner = bookOwner();
    if (!owner) return null;
    const s = S();
    if (!s.books[owner.key] && create) s.books[owner.key] = { name: owner.name, voices: [], glossary: [] };
    const b = s.books[owner.key];
    if (b) { b.voices ??= []; b.glossary ??= []; b.examples ??= []; b.setting ??= ''; b.name = owner.name; }
    return b || null;
}

/* ---------------- message state ---------------- */

/** mesId -> AbortController of the running translation (ctrl.source = the text it translates). */
export const jobs = new Map();

/** Abort reasons that need no "cancelled" message: the work was replaced or its chat closed. */
export const QUIET_ABORT = new Set(['superseded', 'chat-changed']);

/** Cancel the translation running on a message, if any. */
export function cancelMessage(id, reason = 'user') {
    const job = jobs.get(Number(id));
    if (!job) return false;
    job.abort(reason);
    jobs.delete(Number(id));
    // A replaced run hands its progress bar to the new run; after a chat switch the DOM is gone.
    if (!QUIET_ABORT.has(reason)) hooks.onIdle?.(Number(id));
    return true;
}

/** Cancel every running translation (chat switch, "stop all"). */
export function cancelAll(reason = 'user') {
    for (const id of [...jobs.keys()]) cancelMessage(id, reason);
}

// Bound duplicate protection to recent responses in the active chat, even without the translation cache.
const autoAttempts = new Set();
// A late stream finalizer can replace every field used in attemptKey.
// Keep unsettled sends by slot until success or chat teardown.
const unsettled = new Map();
/** The reply that could not be matched to the message, only while the message still has that text. */
/** Why the last paid automatic request left no translation, while the message still has that text. */
export const failedBecause = (id, mes) => {
    const ticket = unsettled.get(Number(id));
    return ticket?.why && (mes === undefined || ticket.source === mes || ticket.changedTo === mes) ? ticket.why : '';
};
// Never reuse a mismatched translation as input for the new text.
export function changedPreview(id, m) {
    const ticket = unsettled.get(Number(id));
    return ticket?.preview && ticket.changedTo === m?.mes && ticket.swipe === (m.swipe_id ?? 0)
        && ticket.name === m.name && ticket.user === m.is_user ? ticket.preview : '';
}

// The model receives only slot bodies. Reassemble with the current surrounding
// layout, but never transfer words across changed text, list labels or fields.
export function samePassage(a, b) {
    return a.slots.length === b.slots.length && a.slots.every((slot, i) => {
        const next = b.slots[i];
        return slot.body === next.body && slot.status === next.status && slot.pre.trim() === next.pre.trim();
    });
}

export const rejectedReply = (id, mes) => {
    const ticket = unsettled.get(Number(id));
    return ticket?.reply && (mes === undefined || ticket.source === mes) ? ticket.reply : '';
};
export function recoveryFor(id, m, checkOnly = false) {
    const ticket = unsettled.get(id);
    if (!ticket || !m || ticket.swipe !== (m.swipe_id ?? 0) || ticket.name !== m.name ||
        ticket.user !== m.is_user || ticket.date !== m.send_date || m.is_system || m.extra?.display_text) return null;
    const changed = !!changedPreview(id, m);
    const draft = changed ? ticket.draft : ticket.source === m.mes && (ticket.reply || ticket.raw);
    if (!draft) return null;
    if (checkOnly) return true;
    const seg = segmentize(m.mes);
    const targets = changed ? seg.slots.map((_, k) => k).filter(k => !fixedStatus(seg.slots[k])) : ticket.targets;
    if (!targets?.length) return null;
    const source = m.mes;
    const check = value => inspectDraft(seg, targets, value);
    return {
        changed, draft, check, original: targets.map(k => seg.slots[k].body).join('\n'),
        async apply(value) {
            const result = check(value);
            if (result.error || jobs.has(id) || unsettled.get(id) !== ticket || ctx().chat[id] !== m ||
                m.mes !== source || m.extra?.display_text || m.is_system || ticket.swipe !== (m.swipe_id ?? 0) ||
                ticket.name !== m.name || ticket.user !== m.is_user || ticket.date !== m.send_date) return false;
            storeTranslation(m, result.text, { method: 'recovered', style: ticket.style });
            unsettled.delete(id);
            trace('local-applied', id);
            hooks.onDone?.(id, true);
            await saveChatSoon();
            return true;
        },
    };
}

const attemptKey = (id, m) => hash(JSON.stringify([id, m.swipe_id ?? 0, m.send_date, m.name, m.is_user, m.mes]));
export const attemptedAuto = (id, m) => unsettled.has(Number(id)) || autoAttempts.has(attemptKey(id, m));
export const clearAttempts = () => { autoAttempts.clear(); unsettled.clear(); };
/** Forget an automatic send whose source was only a provisional stream, so the final text can be sent once. */
export const releaseAttempt = id => unsettled.delete(Number(id));

const sourceHashes = new WeakMap();
/** Prism's marker, only if it still belongs to the message's current text. */
export function prismOf(m) {
    const p = m?.extra?.prism;
    if (!p) return null;
    let cached = sourceHashes.get(m);
    if (!cached || cached.text !== m.mes) {
        cached = { text: m.mes, hash: hash(m.mes) };
        sourceHashes.set(m, cached);
    }
    return p.h === cached.hash ? p : null;
}
/** Translated by Prism, and still matching the source. */
export const isOurs = (m) => !!(m?.extra?.display_text && prismOf(m));
/** Shows a translation that someone else (another extension) made. Never touched automatically. */
export const isForeign = (m) => !!(m?.extra?.display_text && !m.extra.prism);
/** Prism translated an older version of the text. */
export const isStale = (m) => !!(m?.extra?.prism && !prismOf(m));

export function methodLabel(method) {
    return ({ whole: '전체 번역', numbered: '줄 번호 번역', retry: '전체 → 줄 번호 재시도',
        paragraph: '문단 재번역', merged: '선택·편집', recovered: '직접 검토 후 적용', legacy: '방식 미기록' })[method] || '방식 미기록';
}

export function versionsOf(m) {
    const p = prismOf(m);
    if (!p || !m.extra.display_text) return [];
    const kind = (k) => ({ draft: ' · 초벌', polished: ' · 다듬음', edited: ' · 손수정' }[k] || '');
    return [{ t: m.extra.display_text, n: p.n, style: p.style, method: p.method, label: `현재${kind(p.k)}` },
        ...(p.alt || []).map((a, i) => ({ t: a.t, n: a.n, style: a.style, method: a.method, label: `이전 ${i + 1}${kind(a.k)}` }))];
}

/** Translated bodies of the current translation, aligned with segmentize(m.mes). */
export function currentBodies(m, seg = segmentize(m.mes)) {
    return (isOurs(m) && extractBodies(seg, m.extra.display_text)) || seg.slots.map(x => x.body);
}

/**
 * Store a new translation, keeping the previous one as an older version when asked.
 * @param {object} m chat message
 * @param {string} text new display text
 * @param {{ n?: number, keepPrev?: boolean, partial?: boolean, kind?: ''|'draft'|'polished', minKeep?: number }} opt
 *   kind marks a draft and its polished version (다듬기 단계); minKeep keeps at least that many
 *   older versions whatever the setting, so a draft is never dropped by its own polishing.
 */
export function storeTranslation(m, text, { n = 0, style, keepPrev = false, partial = false, kind = '', method, minKeep = 0 } = {}) {
    const s = S();
    const old = prismOf(m);
    const prev = old && m.extra.display_text ? { t: m.extra.display_text, n: old.n, style: old.style, method: old.method, ...(old.k ? { k: old.k } : {}) } : null;
    const keep = Math.max(minKeep, (Number(s.keepVersions) || 1) - 1);
    let alt = keepPrev ? [...(prev ? [prev] : []), ...(old?.alt || [])] : (old?.alt || []);
    alt = alt.filter((a, i, arr) => (a.t !== text || a.style?.key !== style?.key || a.method !== method) && arr.findIndex(b => b.t === a.t && b.style?.key === a.style?.key && b.method === a.method) === i).slice(0, keep);
    m.extra ??= {};
    m.extra.display_text = text;
    const p = { h: hash(m.mes), n };
    if (method) p.method = method;
    if (style) p.style = style;
    if (alt.length) p.alt = alt;
    if (partial) p.p = 1;
    if (kind) p.k = kind;
    // Lines that look too short for their source (something may be missing): shown with a mark.
    const seg = segmentize(m.mes);
    const sources = seg.slots.map(x => x.body), outputs = extractBodies(seg, text) || [];
    const short = shortLines(sources, outputs);
    const long = expandedLines(sources, outputs);
    if (long.length) p.long = long;
    if (short.length) p.s = short;
    m.extra.prism = p;
}

export function dropTranslation(m) {
    if (!m?.extra) return;
    delete m.extra.display_text;
    delete m.extra.prism;
}

/* ---------------- request building ---------------- */

/**
 * Hash of the instructions that can change how this line is translated: glossary terms it
 * mentions, the character voices, words to keep and reader requests. Part of the cache key,
 * so editing the book or those fields is not hidden by cached lines.
 */
function cacheKeyFor(from, to, nuance, notes, speaker, noteLevel) {
    // Freeze the chat-specific inputs once, before any background writes.
    const s = S();
    const b = s.useBook !== false ? getBook() : null;
    const terms = directionalTerms(b?.glossary, from, to).filter(g => g.dst).flatMap(g =>
        termSources(g).map(x => ({ source: x.toLowerCase(), pair: `${x}=${g.dst.trim()}` })));
    const voices = (b?.voices || []).filter(v => v.name).map(v => `${v.name}:${v.aliases || ''}:${v.style || ''}:${v.words || ''}`).join('\n');
    const keep = splitWords(s.keepWords);
    const reader = String(s.readerNotes || '').trim(), setting = String(b?.setting || '').trim();
    const prefix = `${hash(taskRules(to, from))}|${hash(speaker)}|${from}|${to}|${nuance?.key ?? hash(resolveStyle(s, nuance).text)}|${notes ? ({ detailed: 'nd', thorough: 'nt' }[noteLevel] || 'n') : ''}${s.classicRead ? 'c' : ''}|${hash(promptFor(s, to, from))}`;
    return body => {
        const low = String(body).toLowerCase();
        const matches = terms.filter(t => low.includes(t.source)).map(t => t.pair);
        const kept = keep.filter(w => low.includes(w.toLowerCase()));
        // Retire cached lines made with the old alias/term instructions only.
        if (matches.length || voices) matches.unshift('exact-forms-v2');
        const tag = hash([matches.join('\n'), voices, kept.join('\n'), reader, setting].join('\u0001'));
        return hash(`${prefix}|${tag}|${body}`);
    };
}

/** Translator's notes are on unless turned off in settings. */
export const notesOn = () => S().notes !== false;

export async function rememberBodies(from, to, nuance, sources, bodies, { notes = notesOn(), speaker, noteLevel = S().noteLevel } = {}) {
    const s = S();
    if (!s.cacheOn || !sources.length) return;
    const keyFor = cacheKeyFor(from, to, nuance, notes, speaker, noteLevel);
    const entries = new Map();
    for (let k = 0; k < sources.length; k++) {
        if (bodies[k] && bodies[k] !== sources[k]) entries.set(keyFor(sources[k]), bodies[k]);
    }
    if (entries.size) await cacheSetMany(entries, Number(s.cacheMax) || 3000);
}

/** Size of one request: characters and lines per batch. 0 characters = no splitting. */
export function batchLimits() {
    const n = Number(S().batchChars);
    if (n === 0) return { chars: Infinity, count: Infinity };
    const chars = Number.isFinite(n) && n > 0 ? Math.max(1000, n) : 5000;
    return { chars, count: Math.max(60, Math.round(chars / 80)) };
}

/** Earlier Prism translations in this chat, sent as reference for a consistent voice. */
function contextFor(id) {
    const s = S();
    if (!s.contextOn || !(Number(s.contextCount) > 0) || !Number.isInteger(id)) return [];
    const out = [];
    const chat = ctx().chat;
    for (let i = id - 1; i >= 0 && out.length < Number(s.contextCount); i--) {
        const m = chat[i];
        if (!m || m.is_system || !isOurs(m)) continue;
        // Notes are for the reader only: the reference passages go without them.
        out.unshift({ src: String(m.mes).slice(-1500), dst: textWithoutNotes(m.extra.display_text).slice(-1500) });
    }
    return out;
}

/**
 * The exact messages sent to the model for one batch.
 * @returns {{role:string, content:string}[]}
 */
export function buildMessages({ source, from, to, nuance, speaker, mesId, batchBodies, passage = false, notes = notesOn(), noteLevel = S().noteLevel }) {
    const s = S();
    const context = contextFor(mesId);
    const system = buildSystem({
        settings: s, sourceLang: from, targetLang: to, nuance, book: getBook(), text: source, speaker,
        context, notes, passage, noteLevel,
    });
    const msgs = s.promptMode === 'preset' ? presetMessages(ctx()) : [];
    const presetChars = msgs.reduce((n, x) => n + x.content.length, 0);
    msgs.push({ role: 'system', content: system });
    msgs.push({ role: 'user', content: buildUser(passage ? batchBodies.join('') : numbered(batchBodies), speaker, passage) });
    // Sizes only, so two requests for the same message can be compared in the diagnostics.
    trace('prompt-chars', mesId, msgs.reduce((n, x) => n + x.content.length, 0));
    trace('prompt-reference', mesId, context.length);
    trace('prompt-reference-chars', mesId, context.reduce((n, x) => n + x.src.length + x.dst.length, 0));
    if (presetChars) trace('prompt-preset-chars', mesId, presetChars);
    return msgs;
}

/* ---------------- story language ---------------- */

const label = (l) => LANG_LABEL[l] || l;

/**
 * The story language to translate a text from: the setting, or under 자동 감지 the language
 * the text is written in, so the prompt of that language pair is used. 'Auto' when unclear.
 */
export function storyLangOf(text) {
    const s = S();
    if (s.storyLang !== 'Auto') return s.storyLang;
    let d = detectLanguage(text);
    if (d && d.startsWith('Chinese')) {
        // Simplified and traditional are hard to tell apart: use the one that has a prompt.
        const has = (l) => !!String(s.langPrompts?.[pairKey(l, s.viewLang)] || '').trim();
        const simp = has('Chinese (Simplified)'), trad = has('Chinese (Traditional)');
        if (simp !== trad) d = simp ? 'Chinese (Simplified)' : 'Chinese (Traditional)';
        else if (d === 'Chinese') d = 'Chinese (Simplified)';
    }
    return d && !sameLanguage(d, s.viewLang) ? d : 'Auto';
}

const warnedLang = new Set();
/**
 * The story language is fixed but this message reads like another language: say so once per
 * chat and language. Clicking the notice switches the story language and retranslates.
 */
function checkStoryLang(id, text) {
    const s = S();
    if (s.storyLang === 'Auto') return;
    const d = detectLanguage(text, 40);
    if (!d || sameLanguage(d, s.storyLang) || sameLanguage(d, s.viewLang)) return;
    const c = ctx();
    const key = `${c.chatId ?? c.getCurrentChatId?.() ?? ''}|${s.storyLang}|${d}`;
    if (warnedLang.has(key)) return;
    warnedLang.add(key);
    const target = d === 'Chinese' ? 'Chinese (Simplified)' : d;
    toastr.info(`이 메시지는 ${label(target)}로 보이는데, 이야기 언어는 ${label(s.storyLang)}로 되어 있어요. `
        + `이 알림을 누르면 이야기 언어를 ${label(target)}로 바꾸고 이 메시지를 다시 번역해요. `
        + '이야기 언어를 “자동 감지”로 두면 메시지마다 맞는 프롬프트를 골라요.', 'Prism', {
        timeOut: 15000, extendedTimeOut: 5000, closeButton: true,
        onclick: () => {
            if (key !== `${ctx().chatId ?? ctx().getCurrentChatId?.() ?? ''}|${S().storyLang}|${d}`) return;
            S().storyLang = target;
            save();
            hooks.onSettingsChanged?.();
            translateMessage(id, { redo: true });
        },
    });
}

/* ---------------- translation pipeline ---------------- */

/** A reply with no segment tags that reads like a refusal or an apology. */
export function looksLikeRefusal(text) {
    return /\b(I can(?:not|'t)|I'm (?:sorry|unable)|I am (?:sorry|unable)|I won't|cannot (?:assist|help|translate)|as an AI)\b|죄송|도와드릴 수 없|번역할 수 없|申し訳|できません|抱歉|无法/i.test(String(text));
}

// Preview and execution use the same language filter and slot boundaries.
export function translationTargets(source, to, only) {
    const seg = segmentize(source);
    const bodies = seg.slots.map(x => x.body);
    let targets = (only ?? bodies.map((_, k) => k)).filter(k => k >= 0 && k < bodies.length && !fixedStatus(seg.slots[k]));
    let same = 0;

    if (S().skipSameLang) {
        // A line too short to judge (an image, a name, "응.") follows the whole message.
        const whole = isInLanguage(source, to);
        targets = targets.filter(k => {
            const v = isInLanguage(bodies[k], to);
            if (v === true || (v === null && whole === true)) { same++; return false; }
            return true;
        });
    }
    return { seg, bodies, targets, same };
}

export function passageBodies(seg, indices) {
    return indices.map((k, i) => {
        const gap = i ? seg.slots[k].line - seg.slots[indices[i - 1]].line : 0;
        return '\n'.repeat(Math.min(2, gap)) + seg.slots[k].body;
    });
}

// Only join a wrapped line when blank paragraph boundaries isolate it.
export function unwrapPassage(parts, reply) {
    const groups = text => text.trim().split(/\r?\n(?:[ \t]*\r?\n)+/).map(p => p.split(/\r?\n/).map(x => x.trim()));
    const source = groups(parts.join('')), target = groups(reply);
    if (source.length < 2 || source.length !== target.length) return null;
    const lines = [];
    for (const [i, block] of target.entries()) {
        if (block.length === source[i].length) lines.push(...block);
        else if (source[i].length === 1 && block.length === 2 && !block.some(x => /^(?:<|\[|#|```)/.test(x))) lines.push(block.join(' '));
        else return null;
    }
    return lines;
}

// When a whole-passage reply has a different line count, keep the paragraphs that can be paired
// with confidence and leave the rest empty, so only those lines are requested again.
// Blank lines split both texts into paragraphs. A paragraph is kept when its line count matches
// (or one line was wrapped onto two), its length fits the reply's overall ratio, and, if a
// paragraph was added or dropped, no other placement scores nearly as well.
function lineShape(t) {
    const key = t.match(/^([A-Za-z][A-Za-z _-]{0,24})\s*[:：]/);
    if (key) return 'k:' + key[1].trim().toLowerCase();
    const tag = t.match(/^<\s*\/?\s*([A-Za-z][\w-]*)/);
    if (tag) return 't:' + tag[1].toLowerCase();
    if (/^[“"「『‘'«〈《]/.test(t)) return 'q';
    if (/^[*_]/.test(t)) return 'm';
    if (/^\[/.test(t)) return 'b';
    if (/^#/.test(t)) return 'h';
    if (/^[-•·]\s/.test(t)) return 'l';
    if (/^```/.test(t)) return 'c';
    return 'p';
}
const visibleSize = t => [...String(t).replace(/\s+/g, '')].length;

// Pair a with b in order. Returns, for each item of a, the index in b or -1.
// A pair is kept only when every other placement of that item scores at least `margin` lower.
function pairInOrder(a, b, score, skip = -2.5, margin = 1.5) {
    const n = a.length, k = b.length;
    const grid = () => Array.from({ length: n + 1 }, () => new Array(k + 1).fill(-Infinity));
    const F = grid(), B = grid();
    F[0][0] = 0;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= k; j++) {
        const f = F[i][j];
        if (f === -Infinity) continue;
        if (i < n) F[i + 1][j] = Math.max(F[i + 1][j], f + skip);
        if (j < k) F[i][j + 1] = Math.max(F[i][j + 1], f + skip);
        if (i < n && j < k) F[i + 1][j + 1] = Math.max(F[i + 1][j + 1], f + score(i, j));
    }
    B[n][k] = 0;
    for (let i = n; i >= 0; i--) for (let j = k; j >= 0; j--) {
        if (i === n && j === k) continue;
        let v = -Infinity;
        if (i < n) v = Math.max(v, skip + B[i + 1][j]);
        if (j < k) v = Math.max(v, skip + B[i][j + 1]);
        if (i < n && j < k) v = Math.max(v, score(i, j) + B[i + 1][j + 1]);
        B[i][j] = v;
    }
    return a.map((_, i) => {
        const options = [];
        for (let j = 0; j <= k; j++) {
            if (F[i][j] === -Infinity) continue;
            options.push({ v: F[i][j] + skip + B[i + 1][j], at: -1 });
            if (j < k) options.push({ v: F[i][j] + score(i, j) + B[i + 1][j + 1], at: j });
        }
        options.sort((x, y) => y.v - x.v);
        const best = options[0];
        if (!best || best.at < 0) return -1;
        const rival = options.find(o => o.at !== best.at);
        return !rival || best.v - rival.v >= margin ? best.at : -1;
    });
}

export function alignPassage(parts, reply) {
    const result = new Array(parts.length).fill(null);
    const src = [];
    parts.forEach((p, i) => {
        const lead = p.match(/^\n*/)[0].length;
        if (!src.length || lead >= 2) src.push([]);
        src.at(-1).push({ i, text: p.slice(lead).trim() });
    });
    if (src.some(block => block.some(x => !x.text || x.text.includes('\n')))) return result;
    const tgt = String(reply).trim().split(/\r?\n(?:[ \t]*\r?\n)+/).map(b => b.split(/\r?\n/).map(x => x.trim()).filter(Boolean)).filter(b => b.length);
    if (!src.length || !tgt.length) return result;
    const total = list => list.reduce((a, block) => a + block.reduce((c, x) => c + visibleSize(x.text ?? x), 0), 0);
    const ratio = Math.max(0.05, total(tgt) / Math.max(1, total(src)));
    const fit = (s, t) => {
        const lines = s.length === t.length ? t
            : s.length === 1 && t.length === 2 && t.every(x => lineShape(x) === 'p' || x === t[0]) ? [t.join(' ')] : null;
        if (!lines) return null;
        const want = ratio * visibleSize(s.map(x => x.text).join('')), got = visibleSize(lines.join(''));
        const drift = Math.abs(Math.log((got + 4) / (want + 4)));
        if (drift > Math.log(2)) return null;
        const off = (x, j) => Math.abs(Math.log((visibleSize(x) + 4) / (ratio * visibleSize(s[j].text) + 4))) > Math.log(2.5);
        if (lines.some((x, j) => lineShape(x) !== lineShape(s[j].text) || off(x, j))) return null;
        return { lines, drift };
    };
    const score = (i, j) => {
        const f = fit(src[i], tgt[j]);
        if (f) return 3 - 3 * f.drift;
        const lengths = Math.abs(Math.log((visibleSize(tgt[j].join('')) + 4) / (ratio * visibleSize(src[i].map(x => x.text).join('')) + 4)));
        return -1 - 3 * lengths;                  // still a likely partner, but its lines cannot be used
    };
    const paired = src.length === tgt.length ? src.map((_, i) => i) : pairInOrder(src, tgt, score);
    paired.forEach((j, i) => {
        const f = j >= 0 && fit(src[i], tgt[j]);
        if (f) src[i].forEach((x, n) => { result[x.i] = f.lines[n]; });
    });
    return result;
}

export function requestGroups(bodies, targets, passage = S().wholeText) {
    if (passage) return targets.length ? [targets] : [];
    const lim = batchLimits();
    return batches(targets.map(k => bodies[k]), lim.chars, lim.count).map(g => g.map(j => targets[j]));
}

/**
 * Translate the slots of a text. Earlier translations of the same text are never sent, so
 * every run is independent.
 * @param {string} source
 * @param {object} o
 * @param {number[]} [o.only] slot indices to translate (default: all)
 * @param {boolean} [o.fresh] ignore the cache (retranslation)
 * @param {boolean} [o.notes] ask for translator's notes (default: the setting)
 * @returns {Promise<{ seg, out: (string|null)[], sent: number, same: number, missing: number }>}
 */
export async function translateSlots(source, { from, to, nuance, speaker, mesId, signal, onStep, only, automatic = false, dispatch, onMismatch, onPassage, wholeText = S().wholeText, fresh = false, notes = notesOn(), noteLevel = S().noteLevel, canRetry = () => true, reuse = null } = {}) {
    const s = S();
    const { seg, bodies, same, targets: eligible } = translationTargets(source, to, only);
    const out = new Array(bodies.length).fill(null);
    const supplement = values => notes && to === 'Korean' && ['detailed', 'thorough'].includes(noteLevel)
        ? supplementTimeNotes(bodies, values) : values;
    const passage = wholeText && !only;
    let method = only ? 'paragraph' : passage ? 'whole' : 'numbered';
    // Two identical lines can have different speakers or meanings within one passage.
    const passageKey = passage && s.cacheOn && eligible.length
        ? cacheKeyFor(from, to, nuance, notes, speaker, noteLevel)('passage-v1:' + hash(JSON.stringify([eligible, contextFor(mesId)])) + ':' + source)
        : null;
    let targets = eligible;
    if (passageKey && !fresh) {
        const cached = await cacheGet(passageKey);
        if (cached) {
            try {
                const record = JSON.parse(cached);
                const values = Array.isArray(record) ? record : record?.values;
                if (Array.isArray(values) && values.length === bodies.length &&
                    eligible.every(k => typeof values[k] === 'string' && statusBody(seg.slots[k], values[k]))) {
                    onStep?.(0, 0);
                    return { seg, method: record.method || 'legacy', out: supplement(values), sent: 0, same, missing: 0 };
                }
            } catch { /* A malformed entry is a cache miss. */ }
        }
    } else if (!passage && s.cacheOn && !fresh) {
        const left = [];
        const keyFor = cacheKeyFor(from, to, nuance, notes, speaker, noteLevel);
        for (const k of targets) {
            const hit = statusBody(seg.slots[k], await cacheGet(keyFor(bodies[k])));
            if (hit) out[k] = hit; else left.push(k);
        }
        targets = left;
    }

    const groups = requestGroups(bodies, targets, passage);
    let done = 0;
    let refusal = '';
    onStep?.(0, groups.length);
    await Promise.all(groups.map(idx => withSlot(async () => {
        if (signal?.aborted) throw cancelledError();
        const ask = async (list, whole = false, retry = false) => {
            const sub = list.map(k => bodies[k]);
            if (retry && !canRetry()) return;
            trace('expected', mesId, sub.length);
            const raw = whole && reuse != null && !retry ? tidy(reuse) : tidy(await callModel(s, buildMessages({ source, from, to, nuance, speaker, mesId, batchBodies: whole ? passageBodies(seg, list) : sub, passage: whole, notes, noteLevel }), { signal, onSend: () => dispatch?.(retry ? 'retry' : whole ? 'whole' : 'numbered'), withPreset: s.promptMode === 'preset' }));
            if (whole) onPassage?.(raw, list);
            // Note lines ("[^1] ...") come after the segments; take them out before reading the tags.
            const { text: reply, notes: noteMap } = extractNotes(raw);
            trace('reply', mesId, reply.split(/\r?\n/).filter(x => x.trim()).length);
            const map = parseNumbered(reply, sub.length);
            if (whole && !map.size) {
                let lines = reply.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
                if (lines.length !== sub.length) {
                    const fixed = lines.length === sub.length + 1 && unwrapPassage(passageBodies(seg, list), reply);
                    if (fixed && fixed.length === sub.length) {
                        trace('unwrapped', mesId);
                        lines = fixed;
                    } else {
                        trace('line-mismatch', mesId);
                        onMismatch?.(raw);
                        // Keep the paragraphs that still line up; only the others are requested again.
                        const aligned = alignPassage(passageBodies(seg, list), reply);
                        const kept = aligned.filter(Boolean).length;
                        if (kept) {
                            trace('aligned', mesId, kept);
                            aligned.forEach((line, i) => { if (line) map.set(i + 1, line); });
                            recovered = true;
                        }
                    }
                }
                if (lines.length === sub.length && (lines.length > 1 || !looksLikeRefusal(reply) || /^[“「『"*]/.test(sub[0]))) {
                    lines.forEach((line, i) => map.set(i + 1, line));
                }
            }
            if (!map.size && sub.length === 1 && reply && !reply.includes('\n') && !looksLikeRefusal(reply)) map.set(1, reply);
            if (!map.size) refusal = reply;
            list.forEach((k, j) => {
                const v = statusBody(seg.slots[k], map.get(j + 1));
                // Lines that lost a {{macro}} or an HTML tag are retried once, then left as the source.
                // ('main' goes through generateRaw, which turns {{user}} etc. into names before sending.)
                const ok = v && !suspicious(bodies[k], stripMarks(v)) ? acceptLine(bodies[k], v, { macros: s.apiMode !== 'main' }) : null;
                if (ok) out[k] = notes ? attachNotes(ok, noteMap) : stripMarks(ok);
            });
        };
        let recovered = false;
        await ask(idx, passage);
        const missing = idx.filter(k => !out[k]);
        // After a partial match, asking again for the few unmatched lines costs little and is what
        // a user would do by hand; a reply that matched nothing is still not retried automatically.
        const retryMissing = missing.length && canRetry() && (!automatic || (recovered && missing.length < idx.length));
        if (missing.length) trace(retryMissing ? 'missing' : 'auto-retry-blocked', mesId, missing.length);
        if (retryMissing) {
            if (passage) method = 'retry';
            for (const group of requestGroups(bodies, missing, false)) await ask(group, false, true);
        }
        onStep?.(++done, groups.length);
    })));

    const sent = groups.flat();
    if (automatic && sent.length && sent.every(k => !out[k])) {
        throw new Error('번역 응답을 원문과 맞출 수 없어 추가 요청을 막았어요. 모델 연결에서 진단 기록을 확인하세요.');
    }
    if (sent.length && sent.every(k => !out[k]) && refusal) {
        throw new Error(`모델이 번역 대신 다른 답을 보냈어요: “${refusal.replace(/\s+/g, ' ').slice(0, 80)}…” `
            + '거절이라면 설정 → 프롬프트에서 “내 프리셋도 함께”를 켜거나 다른 모델을 써 보세요.');
    }
    if (passageKey && s.cacheOn && sent.every(k => out[k])) {
        await cacheSetMany(new Map([[passageKey, JSON.stringify({ values: out, method })]]), Number(s.cacheMax) || 3000);
    } else if (!passage) {
        await rememberBodies(from, to, nuance, sent.map(k => bodies[k]), sent.map(k => out[k]), { notes, speaker, noteLevel });
    }
    return { seg, method, out: supplement(out), sent: sent.length, same, missing: sent.filter(k => !out[k]).length };
}

/**
 * 다듬기 단계: send the source and draft of the given lines and take back only the lines the
 * model reworded. A revised line is kept only when its tags, macros and note markers match and
 * its length stays close to the draft, so the pass cannot add or drop content unnoticed.
 * @param {object} seg segmentize() of the source
 * @param {string[]} bodies shown draft lines (notes included)
 * @param {boolean[]} pick which lines to polish
 * @returns {Promise<{ bodies: string[], changed: number }>}
 */
async function polishSlots(seg, bodies, pick, { from, to, signal, style, speaker, dispatch }) {
    const s = S();
    const out = bodies.slice();
    const items = seg.slots.map((slot, k) => ({ k, source: slot.body, ...toMarked(bodies[k]) })).filter(x => pick[x.k]);
    if (!items.length) return { bodies: out, changed: 0 };
    const lim = batchLimits();
    const groups = batches(items.map(it => it.source + it.text), Math.min(lim.chars, 8000), Math.min(lim.count, 40));
    const guide = characterGuidance({ settings: s, book: getBook(), text: seg.lines.join('\n'), speaker, sourceLang: from, targetLang: to });
    const system = buildPolishSystem(to, from, s.readerNotes, guide) + '\n# Preserve the selected style\n' + style.text;
    let changed = 0;
    await Promise.all(groups.map(idx => withSlot(async () => {
        if (signal?.aborted) throw cancelledError();
        const sub = idx.map(i => items[i]);
        const user = buildPolishUser(sub.map((it, j) => ({ id: j + 1, source: it.source, draft: it.text })));
        const reply = tidy(await callModel(s, [{ role: 'system', content: system }, { role: 'user', content: user }], { signal, onSend: () => dispatch('polish') }));
        const map = parseNumbered(reply, 0);
        sub.forEach((it, j) => {
            let v = map.get(j + 1);
            if (!v) return;
            v = v.replace(/^\s*(?:REVISED|DRAFT|FINAL)\s*[:：]\s*/i, '');
            if (/^\s*SOURCE\s*[:：]/i.test(v)) return;
            const marks = (t) => [...String(t).matchAll(/\[\^\s*(\d+)\s*\]/g)].map(x => x[1]).sort().join(',');
            if (marks(v) !== marks(it.text)) return;                       // a note would be lost or invented
            if (suspicious(it.source, stripMarks(v))) return;
            const ok = acceptLine(it.source, v, { macros: s.apiMode !== 'main' });
            if (!ok || stripMarks(ok) === stripMarks(it.text) || !sameSize(it.text, ok)) return;
            out[it.k] = it.notes.size ? attachNotes(ok, it.notes) : ok;
            changed++;
        });
    })));
    return { bodies: out, changed };
}

/**
 * Translate one chat message, or some of its paragraphs.
 * @param {number} id
 * @param {{ redo?: boolean, nuance?: number|string, quiet?: boolean, automatic?: boolean, only?: number[] }} [opt]
 * @returns {Promise<boolean>}
 */
export async function translateMessage(id, { redo = false, nuance, quiet = false, only, wholeText, singleAttempt = false, automatic = false, reuse = null } = {}) {
    id = Number(id);
    const c = ctx();
    const s = S();
    let m = c.chat[id];
    if (!m || m.is_system || !String(m.mes || '').trim()) return false;
    const key = attemptKey(id, m);
    if (automatic && (isOurs(m) || isForeign(m) || attemptedAuto(id, m) || jobs.has(id))) {
        trace('duplicate-blocked', id);
        return false;
    }
    trace(automatic ? 'auto-start' : redo ? 'explicit-redo' : 'manual-start', id);
    const ticket = { date: m.send_date, source: m.mes, swipe: m.swipe_id ?? 0, name: m.name, user: m.is_user };
    const dispatch = phase => {
        trace('send-' + phase, id);
        if (automatic || singleAttempt) {
            unsettled.set(id, ticket);
            if (unsettled.size > 100) unsettled.delete(unsettled.keys().next().value);
            autoAttempts.add(key);
            if (autoAttempts.size > 100) autoAttempts.delete(autoAttempts.values().next().value);
        }
    };
    // A newer request replaces the running one (to cancel, use cancelMessage).
    cancelMessage(id, 'superseded');

    const source = m.mes;
    const used = resolveStyle(s, nuance ?? activeChoice());
    const style = { name: used.name, key: hash(used.text) };
    ticket.style = style;
    const ctrl = new AbortController();
    const chat = c.chat;
    const initialSwipe = m.swipe_id;
    const swipe = initialSwipe ?? 0;
    const identity = [m.name, m.is_user, m.send_date];
    ctrl.source = source;
    jobs.set(id, ctrl);
    const mine = () => jobs.get(id) === ctrl;
    hooks.onBusy?.(id);
    checkStoryLang(id, source);
    try {
        const res = await translateSlots(source, {
            from: storyLangOf(source), to: s.viewLang, nuance: used, speaker: m.name, mesId: id, signal: ctrl.signal,
            onStep: (d, t) => hooks.onProgress?.(id, d, t), only, automatic: automatic || singleAttempt, dispatch, wholeText: reuse != null ? true : wholeText, fresh: redo || reuse != null, reuse,
            canRetry: () => mine() && ctx().chat === chat && chat[id]?.mes === source && (chat[id].swipe_id ?? 0) === swipe,
            onPassage: (raw, targets) => {
                if (mine() && !only && !m.extra?.display_text) {
                    ticket.raw = raw;
                    ticket.targets = targets;
                    unsettled.set(id, ticket);
                    if (unsettled.size > 100) unsettled.delete(unsettled.keys().next().value);
                }
            },
            onMismatch: raw => { if (mine()) ticket.reply = raw; },
        });
        const current = ctx().chat[id];
        if (!mine() || ctx().chat !== chat || !current || (current.swipe_id ?? 0) !== swipe) {
            trace(!mine() ? 'cancelled' : 'chat-or-swipe-changed', id);
            ticket.why = !mine() ? '응답이 오기 전에 번역이 취소되거나 새 요청으로 바뀌었어요.'
                : '응답이 오는 동안 채팅이나 스와이프가 바뀌어서 적용하지 않았어요.';
            return false;
        }
        const appliedSource = current.mes;
        if (appliedSource !== source) {
            const latest = segmentize(appliedSource);
            const sameAuthor = current.name === identity[0] && current.is_user === identity[1]
                && current.send_date === identity[2] && !current.is_system;
            if (!sameAuthor || only || current.extra?.display_text || !samePassage(res.seg, latest)) {
                const first = res.seg.slots.findIndex((slot, i) => slot.body !== latest.slots[i]?.body);
                ticket.why = '응답이 오는 동안 원문이 바뀌어서 적용하지 않았어요.';
                ticket.changedTo = appliedSource;
                if (sameAuthor && !only && res.out.some(Boolean)) {
                    ticket.preview = assemble(res.seg, res.out);
                    ticket.draft = previewDraft(res.seg.slots.flatMap((slot, k) => fixedStatus(slot) ? [] : [res.out[k] || slot.body]));
                }
                trace('source-changed', id);
                if (first >= 0 || latest.slots.length > res.seg.slots.length) {
                    trace('changed-slot', id, first < 0 ? res.seg.slots.length + 1 : first + 1);
                }
                return false;
            }
            res.seg = latest;
            trace('layout-reused', id);
        }
        if (swipe === 0 && current.swipe_id === 0 && initialSwipe == null) trace('first-swipe-initialized', id);
        // Stream finalizers can clone the entry while the translator is waiting.
        if (current !== m) {
            if ((!automatic && !singleAttempt) || current.is_system || current.extra?.display_text ||
                current.name !== identity[0] || current.is_user !== identity[1] || current.send_date !== identity[2]) return false;
            m = current;
        }
        if (!res.seg.slots.length || res.out.every(x => !x)) {
            trace(res.same ? 'skip-language' : 'no-translatable-text', id);
            if (!quiet) {
                if (res.same) toastr.info('이미 보는 언어로 쓰여 있어서 번역하지 않았어요.', 'Prism');
                else if (res.seg.slots.every(fixedStatus)) toastr.info('번역할 문장이 없어요.', 'Prism');
                else toastr.warning('번역 결과를 받지 못했어요. 다시 시도해 주세요.', 'Prism');
            }
            return false;
        }
        const base = only && isOurs(m) ? currentBodies(m, res.seg) : res.seg.slots.map(x => x.body);
        const merged = base.map((b, k) => res.out[k] ?? b);
        const partial = !!only && (!isOurs(m) || !!prismOf(m)?.p);
        trace(res.sent ? 'accepted' : 'cache-hit', id, res.sent);
        const polish = !!s.polish && !automatic && !singleAttempt;
        storeTranslation(m, assemble(res.seg, merged), { n: 3, style, method: res.method, keepPrev: redo || (!!only && isOurs(m)), partial, kind: polish ? 'draft' : '' });
        unsettled.delete(id);
        if (polish) {
            // Show the draft at once, then polish it; the draft stays as an older version to compare.
            hooks.onDraft?.(id, automatic);
            await saveChatSoon();
            const fixed = await polishSlots(res.seg, merged, res.out.map((x, k) => !!x && x !== res.seg.slots[k].body), {
                from: storyLangOf(source), to: s.viewLang, signal: ctrl.signal, style: used, speaker: m.name, dispatch,
            }).catch(e => { if (e?.name === 'AbortError') throw e; console.warn('[Prism] polish', e); return null; });
            if (!mine() || c.chat[id] !== m || m.mes !== appliedSource) return false;
            if (fixed?.changed) storeTranslation(m, assemble(res.seg, fixed.bodies), { n: 3, style, method: res.method, keepPrev: true, partial, kind: 'polished', minKeep: 1 });
            if (!quiet && fixed) toastr.info(fixed.changed ? `${fixed.changed}개 문단을 다듬었어요. 번역본 모아보기에서 초벌과 비교할 수 있어요.` : '다듬을 곳이 없었어요.', 'Prism', { timeOut: 4000 });
            if (!fixed && !quiet) toastr.warning('다듬기 요청이 실패해서 초벌을 그대로 두었어요.', 'Prism');
        }
        trace('display-stored', id);
        hooks.onDone?.(id, automatic);
        await saveChatSoon();
        if (res.missing) toastr.warning(`${res.missing}개 문단은 번역 결과가 없어 원문을 그대로 두었어요.`, 'Prism');
        // Only lines translated in this run: an older mark was already shown.
        const long = (prismOf(m)?.long || []).filter(k => res.out[k]);
        if (long.length) toastr.info(`${long.length}개 문단이 유난히 길어요. 표시한 문단에서 원문에 없는 묘사가 생겼는지 확인하세요.`, 'Prism');
        const short = (prismOf(m)?.s || []).filter(k => res.out[k]);
        if (short.length) toastr.info(`${short.length}개 문단이 원문보다 많이 짧아요. 왼쪽에 줄이 그어진 문단을 눌러 원문과 비교해 보세요.`, 'Prism', { timeOut: 7000 });
        return true;
    } catch (e) {
        trace(e?.name === 'AbortError' ? 'aborted' : 'error', id);
        ticket.why = e?.name === 'AbortError' ? '응답을 기다리는 중에 취소됐어요.' : String(e?.message || e);
        if (e?.name === 'AbortError') {
            if (!quiet && !QUIET_ABORT.has(ctrl.signal.reason)) toastr.info('번역을 취소했어요.', 'Prism');
        } else if (!ctrl.signal.aborted) { console.error('[Prism]', e); toastr.error(String(e.message || e), 'Prism 번역 실패'); }
        return false;
    } finally {
        // Only clean up if this run still owns the slot: a newer run (or a new chat) may own it now.
        if (mine()) { jobs.delete(id); hooks.onIdle?.(id); }
    }
}

/* ---------------- saving ---------------- */

let saving = null;
let saveAgain = false;
/**
 * Save the chat, folding bursts into as few saves as possible: while a save runs, further
 * requests just ask for one more save after it. Used when many messages finish at once.
 */
export function saveChatSoon() {
    if (saving) { saveAgain = true; return saving; }
    saving = (async () => {
        try {
            do { saveAgain = false; await ctx().saveChat(); } while (saveAgain);
        } finally { saving = null; }
    })();
    return saving;
}

/** UI callbacks, filled in by the chat UI module. */
export const hooks = { onBookChanged: null, onBusy: null, onProgress: null, onDraft: null, onDone: null, onIdle: null, onSettingsChanged: null, onChatAuto: null };

/* ---------------- storage helpers ---------------- */

export function forEachExtra(fn) {
    for (const m of ctx().chat) {
        if (m.extra) fn(m.extra);
        for (const sw of m.swipe_info || []) if (sw?.extra) fn(sw.extra);
    }
}

export function storageStats() {
    let tr = 0, alt = 0, count = 0;
    forEachExtra(x => {
        if (x.prism && x.display_text) { tr += x.display_text.length; count++; }
        for (const a of x.prism?.alt || []) alt += a.t.length;
    });
    const kb = (n) => `${(n * 2 / 1024).toFixed(1)}KB`;
    return { count, text: kb(tr), alt: kb(alt) };
}
