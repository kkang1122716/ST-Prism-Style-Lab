import { cleanTerms } from '../lib/book-terms.js';
import { popupSurface, confirmPanel } from './surface.js';
// The voice & glossary manager: per-character voices, glossary, examples and story
// background, collecting them from cards, world info and chat, and import / export.

import { VOICE_DEPTHS, voiceDepthRule, buildScanSystem, scanGuide, scanFormat, voiceNames } from '../lib/prompt.js';
import { compactGlossary, mergeTerms, scanTerms } from '../lib/glossary.js';
import { scanRoute, parseScan } from '../lib/scan.js';
import { packScan } from '../lib/segment.js';
import { detectLanguage, proseOnly } from '../lib/lang.js';
import { callModel, listProfiles } from '../lib/api.js';
import { ctx, S, save, esc, bookOwner, getBook } from './core.js';

function knownBooks() {
    const c = ctx();
    const names = typeof c.getWorldInfoNames === 'function' ? c.getWorldInfoNames() : [];
    const group = c.groups?.find(g => g.id === c.groupId);
    const chars = c.groupId ? (c.characters || []).filter(ch => group?.members?.includes(ch.avatar)) : [c.characters?.[c.characterId]];
    const linked = new Set(chars.map(ch => ch?.data?.extensions?.world).filter(Boolean));
    const chatBook = c.chatMetadata?.world_info;
    return [...new Set([...linked, chatBook, ...names].filter(Boolean))].map(name =>
        ({ name, tag: linked.has(name) ? '캐릭터' : name === chatBook ? '채팅' : '' }));
}

const scope = () => JSON.stringify([bookOwner()?.key, ctx().chatId, knownBooks().filter(b => b.tag).map(b => b.name)]);

// Keep manual choices while working in one chat, including an intentionally
// empty selection. Never reuse an unscoped selection from an earlier version.
export function syncWorld() {
    const sc = S().scan;
    const id = scope();
    if (sc.worldScope === id) return;
    sc.worldScope = id;
    sc.worldBooks = knownBooks().filter(b => b.tag).map(b => b.name);
    sc.worldPicked = {};
    sc.worldMode = 'all';
}

function narrative(text) {
    return proseOnly(String(text || '').replace(/<(status|stat|state)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' '));
}

function recentStory() {
    return (ctx().chat || []).filter(m => !m.is_user && !m.is_system && m.mes)
        .slice(-5).map(m => narrative(m.mes)).join('\n');
}

async function worldEntries(name) {
    const data = await ctx().loadWorldInfo?.(name);
    return Object.values(data?.entries || {})
        .filter(e => !e.disable && String(e.content || '').trim())
        .map(e => ({ uid: String(e.uid), title: e.comment || (e.key || []).join(', ') || `#${e.uid}`, content: e.content }));
}

const SCAN_SIZES = [2000, 5000, 8000, 12000, 20000, 30000, 50000];
const scanSize = sc => SCAN_SIZES.includes(Number(sc.chunkSize)) ? Number(sc.chunkSize) : 8000;

// Keep the source identity on continuations of a long card or world entry.
function packSources(parts, size) {
    const pieces = parts.flatMap(part => {
        if (part.length <= size) return [part];
        const header = part.match(/^### [^\n]+\n(?:\[[^\n]*\]\n)?/)?.[0];
        if (!header || header.length > size / 2) return [part];
        return packScan([part.slice(header.length)], size - header.length).map(body => header + body);
    });
    return packScan(pieces, size);
}

export async function scanMaterial() {
    return (await scanInputs()).chunks;
}

export async function scanInputs() {
    const c = ctx();
    const s = S();
    syncWorld();
    const sc = structuredClone(s.scan);
    // Snapshot the allowed messages before awaiting world-info reads.
    const count = sc.chat ? Math.max(0, Math.trunc(Number(sc.chatCount) || 0)) : 0;
    const messages = count ? c.chat.filter(m => !m.is_system && m.mes).slice(-count)
        .map(({ name, mes, is_user }) => ({ name, mes, is_user })) : [];
    const sample = messages.filter(m => !m.is_user).slice(-5).map(m => narrative(m.mes)).join('\n');
    const storyLang = (sample && detectLanguage(sample, 5)) || (s.storyLang === 'Auto' ? '' : s.storyLang);
    const sub = value => {
        const text = String(value || '');
        // Full macro expansion can read chat history through e.g. {{lastMessage}}.
        if (!count) return text.replace(/\{\{\s*(user|char)\s*\}\}/gi, (token, key) =>
            (key.toLowerCase() === 'user' ? c.name1 : c.name2) || token);
        try { return c.substituteParams(text); } catch { return text; }
    };
    const parts = [];
    if (sc.persona) {
        const persona = String(c.powerUserSettings?.persona_description ?? c.getCharacterCardFields?.()?.persona ?? '').trim();
        if (persona) parts.push(`### User persona: ${c.name1 || 'User'}\n${sub(persona)}`);
        else toastr.warning('현재 유저 페르소나에 설명이 없어 건너뛰었어요.', 'Prism');
    }
    if (sc.card) {
        let chars = [];
        if (c.groupId) {
            const g = c.groups?.find(x => x.id === c.groupId);
            chars = (g?.members || []).map(a => c.characters.find(ch => ch.avatar === a)).filter(Boolean);
        } else if (c.characters?.[c.characterId]) chars = [c.characters[c.characterId]];
        for (const ch of chars) {
            for (const [field, value] of [
                ['Description', ch.description], ['Personality', ch.personality], ['Scenario', ch.scenario],
                ['Opening message', ch.first_mes], ['Dialogue samples', ch.mes_example],
            ]) {
                const text = sub(value);
                if (text.trim()) parts.push(`### Character card: ${ch.name} [${field}]\n${text}`);
            }
        }
    }
    if (sc.world) {
        for (const name of sc.worldBooks || []) {
            let entries = await worldEntries(name);
            if (sc.worldMode === 'pick') {
                const picked = new Set(sc.worldPicked?.[name] || []);
                entries = entries.filter(e => picked.has(e.uid));
            }
            for (const e of entries) parts.push(`### World info: ${name}\n[${e.title}]\n${sub(e.content)}`);
        }
    }
    if (messages.length) {
        const recent = messages.map(m => `${m.name}: ${m.mes}`).join('\n\n');
        parts.push(`### Recent story\n${recent}`);
    }
    return { chunks: packSources(parts, scanSize(sc)), storyLang };
}


// Only enrich notes written by this run. Keep existing and manually edited voices intact.
function combineVoice(a, b, session) {
    const sections = [new Set(), new Set()];
    for (const value of [a, b]) {
        const parts = value.replace(/\[(?:CHARACTER CORE|핵심 특징)\]/, '').split(/\[(?:DIALOGUE EXAMPLES|대화 예시)\]/);
        parts.slice(0, 2).forEach((part, i) => part.split(/\n+/).map(x => x.trim()).filter(Boolean).forEach(x => sections[i].add(x)));
    }
    const korean = [a, b].some(x => x.includes('[핵심 특징]'));
    let text = korean ? '[핵심 특징]' : a.includes('[CHARACTER CORE]') ? '[CHARACTER CORE]' : '';
    for (const [i, lines] of sections.entries()) {
        let heading = i ? (korean ? '\n\n[대화 예시]' : '\n[DIALOGUE EXAMPLES]') : '';
        let count = 0;
        // Later fragments may contain real dialogue. Retain that evidence first.
        const inferred = line => Number(/^(?:[-*]\s*)?\[(?:추정|Inferred)\]/i.test(line));
        for (const line of [...lines].sort((x, y) => inferred(x) - inferred(y))) {
            const next = (text + heading + '\n' + line).trim();
            if (i && count >= 4) { session.clipped = true; break; }
            if (next.length <= Math.max(session.limit, a.length)) { count++; text = next; heading = ''; }
            else session.clipped = true;
        }
    }
    return text;
}

export function mergeBook(book, data, overwrite, session) {
    let added = 0, updated = 0;
    const t = (x) => String(x ?? '').trim();
    const setting = t(data.setting).slice(0, 500);
    if (setting && (!t(book.setting) || overwrite) && setting !== t(book.setting)) { book.setting = setting; updated++; }
    for (const e of data.examples || []) {
        if (!t(e.src) || !t(e.dst) || book.examples.some(x => x.src === t(e.src))) continue;
        book.examples.push({ src: t(e.src), dst: t(e.dst), from: t(e.from), to: t(e.to), at: Number(e.at) || 0 });
        added++;
    }
    for (const v of data.voices || []) {
        const name = t(v.name);
        if (!name) continue;
        const names = new Set(voiceNames({ name, aliases: v.aliases }).map(n => n.toLowerCase()));
        // Two unrelated speakers can share a title. Prefer an exact name and
        // only use an unambiguous name-to-alias link, never an alias-to-alias link.
        const matches = book.voices.filter(x => names.has(t(x.name).toLowerCase()) ||
            voiceNames(x).some(n => n.toLowerCase() === name.toLowerCase()));
        const hit = matches.find(x => t(x.name).toLowerCase() === name.toLowerCase())
            || (matches.length === 1 ? matches[0] : null);
        if (!hit) {
            const row = { name, aliases: t(v.aliases), style: t(v.style), words: t(v.words) };
            book.voices.push(row);
            session?.written.set(row, row.style);
            added++;
            continue;
        }
        // Always learn new names for a known character: it is how the translator finds them.
        const known = new Set(voiceNames(hit).map(n => n.toLowerCase()));
        const fresh = [name, ...t(v.aliases).split(/[,，、]/)].map(t).filter(n => n && !known.has(n.toLowerCase()));
        if (fresh.length) { hit.aliases = [t(hit.aliases), ...fresh].filter(Boolean).join(', '); updated++; }
        if (!overwrite && t(v.style) && (!t(hit.style) || session?.written.get(hit) === hit.style)) {
            const next = !t(hit.style) ? t(v.style) : combineVoice(hit.style, t(v.style), session);
            if (next !== hit.style) { hit.style = next; session?.written.set(hit, next); updated++; }
        }
        if (overwrite) { hit.style = t(v.style) || hit.style; hit.words = t(v.words) || hit.words; updated++; }
    }
    const result = mergeTerms(book.glossary, data.glossary || [], overwrite);
    book.glossary = result.glossary;
    return { added: added + result.added, updated: updated + result.updated };
}

const KINDS = { voices: '말투만', terms: '용어만', both: '둘 다' };
const scanKind = sc => Object.hasOwn(KINDS, sc.kind) ? sc.kind : 'both';

export async function runScan(progress = () => {}, notify = (level, message, title) => toastr[level](message, title)) {
    const s = S();
    if (!bookOwner()) { notify('info', '캐릭터 채팅에서 쓸 수 있어요.', 'Prism'); return false; }
    if (!s.scan.chat && !s.scan.card && !s.scan.persona && !s.scan.world) { notify('info', '수집할 출처를 하나 이상 골라 주세요.', 'Prism'); return false; }
    syncWorld();
    const id = scope();
    const target = s.viewLang;
    const stale = () => {
        if (scope() === id && target === S().viewLang) return false;
        notify('warning', '채팅이나 수집 대상이 바뀌어 남은 수집을 중단했어요.', 'Prism');
        return true;
    };
    const kind = scanKind(s.scan);
    const route = scanRoute(s);
    const depth = s.scan.voiceDepth;
    const session = { written: new Map(), limit: { concise: 100, balanced: 220, detailed: 500 }[depth] || 220 };
    const maxTokens = Number(s.scan.outputTokens) || Math.max(8000, Number(s.maxTokens) || 0);
    const { chunks, storyLang } = await scanInputs();
    if (stale()) return false;
    if (!chunks.length) { notify('info', '고른 출처에 읽을 내용이 없어요.', 'Prism'); return false; }
    const system = buildScanSystem(target, s.scanPrompt, storyLang, depth, kind);
    let added = 0, saved = 0, skipped = 0;
    const failures = [], partial = [];
    for (const [i, text] of chunks.entries()) {
        if (stale()) return false;
        progress(`${i + 1}/${chunks.length} · ${text.length.toLocaleString('ko-KR')}자 수집 중 · ${saved}회 저장`);
        try {
            const reply = await callModel(route, [{ role: 'system', content: system }, { role: 'user', content: text }], { maxTokens });
            if (stale()) return false;
            const data = parseScan(reply, kind);
            const result = scanTerms(data.glossary);
            skipped += result.skipped;
            const book = getBook(true);
            const voices = [...book.voices, ...(data.voices || [])];
            const glossary = cleanTerms(result.terms, { target, story: narrative(text), voices, collecting: true });
            added += mergeBook(book, { ...data, glossary }, false, session).added;
            save();
            saved++;
            if (data.partial) partial.push(i + 1);
        } catch (e) {
            if (e.name === 'AbortError') {
                notify('info', `수집을 중단했어요. 완료한 ${saved}회 결과는 저장했어요.`, 'Prism');
                return false;
            }
            failures.push(`${i + 1}회 · ${String(e.message || e)}`);
        }
    }
    if (failures.length) {
        const message = `${chunks.length}회 중 ${saved}회 저장 · 실패 ${failures.join(', ')}`;
        if (!saved) { notify('error', message, '수집 실패'); return false; }
        notify('warning', message, '일부 수집 실패');
    }
    if (session.clipped) notify('warning', '말투 분량을 넘어 일부 단서를 합치지 못했어요. 상대별 말투를 확인해 주세요.', '분할 수집');
    if (skipped) notify('warning', `원문 표기가 섞였거나 비어 있는 용어 ${skipped}줄은 저장하지 않았어요.`, 'Prism');
    if (partial.length) notify('warning', `${partial.join(', ')}회차의 JSON 응답이 끊겨 완성된 항목만 저장했어요. 한 번에 보낼 자료 분량을 줄여 보세요.`, '일부 수집');
    if (!failures.length && !partial.length) notify('success', `새 항목 ${added}개를 모았어요.`, 'Prism');
    return true;
}

function scanModelFields(s) {
    const { modelMode, profileId } = s.scan;
    const options = (items, selected) => items.map(([value, label]) =>
        `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`).join('');
    let fields = '';
    if (modelMode === 'profile') {
        const profiles = listProfiles().map(p => [String(p.id), p.name + (p.model ? ' · ' + p.model : '')]);
        fields = `<label class="pz-field"><span>수집용 연결 프로필</span>
            <select class="text_pole" name="pz_scan_profile"><option value="">프로필 선택</option>${options(profiles, profileId)}</select></label>`;
    } else if (modelMode === 'proxy') {
        const proxy = s.scanProxy;
        fields = `<label class="pz-field"><span>API 형식</span>
            <select class="text_pole" data-scan-proxy="provider">${options([['openai','OpenAI 호환'],['claude','Claude'],['makersuite','Gemini (AI Studio)']], proxy.provider)}</select></label>
            <label class="pz-field"><span>주소</span><input class="text_pole" data-scan-proxy="url" placeholder="https://example.com/v1" value="${esc(proxy.url)}"></label>
            <label class="pz-field"><span>키 / 비밀번호</span><input class="text_pole" type="password" data-scan-proxy="key" autocomplete="off"></label>
            <label class="pz-field"><span>모델명</span><input class="text_pole" data-scan-proxy="model" value="${esc(proxy.model)}"></label>
            <label class="pz-field"><span>온도</span><input class="text_pole" type="number" min="0" max="2" step="0.1" data-scan-proxy="temperature" value="${esc(proxy.temperature)}"></label>`;
    }
    return `<label class="pz-field"><span>수집 모델</span>
        <select class="text_pole" name="pz_scan_model">${options([['same','번역 모델과 같게'],['profile','프로필에서 고르기'],['proxy','직접 입력']], modelMode)}</select></label>${fields}`;
}

let scanning = false;

export async function openBook(host, onChange = () => {}, initialTab = 'voices') {
    const c = ctx();
    let owner = bookOwner();
    if (!owner) { host.textContent = '캐릭터 채팅을 열면 관리할 수 있어요.'; return; }
    const s = S();
    const sc = s.scan;
    syncWorld();
    let generation = 0, activeScope = scope();
    const view = { tab: initialTab, filter: '', entries: {}, busy: false, sel: new Set(), last: null };
    const clearSel = () => { view.sel = new Set(); view.last = null; };
    // Bar above a list: select all shown, delete the selected, delete everything.
    const selBar = (shown, total) => `
        <div class="pz-row-inline pz-selbar">
          <label class="pz-selall"><input type="checkbox" data-selall ${shown.length && shown.every(i => view.sel.has(i)) ? 'checked' : ''}><span>전체 선택</span></label>
          <small class="pz-selhint">Shift를 누르고 고르면 범위로 골라요</small>
          <button class="menu_button" data-seldel ${view.sel.size ? '' : 'disabled'}><i class="fa-solid fa-trash-can"></i> 선택 삭제 <b class="pz-selcount">${view.sel.size}</b></button>
          <button class="menu_button" data-delall ${total ? '' : 'disabled'}><i class="fa-solid fa-dumpster"></i> 전체 삭제</button>
        </div>`;
    const selBox = (i) => `<input type="checkbox" class="pz-sel" data-sel="${i}" ${view.sel.has(i) ? 'checked' : ''} title="선택">`;
    /** Indices of the rows the current tab shows, in screen order. */
    const shownRows = () => [...root.querySelectorAll('.pz-sel')].map(x => Number(x.dataset.sel));
    const root = popupSurface('book');
    host.replaceChildren(root);
    const left = new Promise(resolve => host.addEventListener('leave', () => {
        root.remove();
        resolve();
    }, { once: true }));

    const render = async () => {
        const version = ++generation;
        const kind = scanKind(sc);
        const scroll = root.dataset.bookTab === view.tab ? root.querySelector('.pz-book-scroll')?.scrollTop || 0 : 0;
        const current = bookOwner();
        if (!current) { host.dispatchEvent(new Event('leave')); return; }
        if (scope() !== activeScope || owner.key !== current.key) {
            activeScope = scope();
            syncWorld();
            view.filter = '';
            view.entries = {};
            clearSel();
        }
        owner = current;
        const b = getBook(true);
        let body = '';
        if (view.tab === 'voices') {
            body = `<button class="menu_button pz-wide" data-add="voice"><i class="fa-solid fa-plus"></i> 말투 추가</button>`
                + '<details class="pz-book-help"><summary>말투와 호칭 안내</summary><div class="pz-note">다른 이름은 이 인물의 말투를 찾을 때 써요. 호칭마다 어떻게 옮길지는 용어 탭에서 정해요.</div></details>'
                + selBar(b.voices.map((_, i) => i), b.voices.length)
                + (b.voices.length ? b.voices.map((v, i) => `
                <div class="pz-vcard" data-i="${i}">
                  <div class="pz-row-inline">${selBox(i)}<input class="text_pole" data-v="name" placeholder="이름 (원문 표기 그대로)" value="${esc(v.name)}">
                  <button class="menu_button pz-icon" data-del="voice" data-i="${i}" title="삭제"><i class="fa-solid fa-trash-can"></i></button></div>
                  <input class="text_pole" data-v="aliases" placeholder="다른 이름 (자, 호칭, 번역 이름 등, 쉼표로)" value="${esc(v.aliases || '')}">
                  <textarea class="text_pole" rows="8" data-v="style" placeholder="말투 (반말/존댓말, 어미, 1인칭 등)">${esc(v.style)}</textarea>
                  <input class="text_pole" data-v="words" placeholder="자주 쓰는 말" value="${esc(v.words || '')}">
                </div>`).join('') : '<div class="pz-empty">아직 없어요.</div>');
        } else if (view.tab === 'terms') {
            const f = view.filter.toLowerCase();
            const list = b.glossary.map((g, i) => ({ g, i })).filter(({ g }) => !f || g.src.toLowerCase().includes(f) || g.dst.toLowerCase().includes(f));
            body = `<div class="pz-row-inline pz-term-tools"><input class="text_pole pz-filter" placeholder="검색" value="${esc(view.filter)}">
                <button class="menu_button" data-add="term"><i class="fa-solid fa-plus"></i> 추가</button>
                <button class="menu_button" data-compact title="같은 이름의 다른 표기만 선택해 주세요"><i class="fa-solid fa-compress"></i> 선택한 표기 합치기</button>
                <button class="menu_button" data-clean>원문 정리</button></div>
                <details class="pz-book-help"><summary>표기 묶기와 원문 정리 안내</summary><div class="pz-note">같은 이름의 다른 표기만 쉼표로 묶어요(陈宫, 陳宮, Chen Gong → 진궁). 같은 인물이라도 본명·자·호칭은 줄을 나눠 주세요(陈宫 → 진궁, 陈公台 → 진공대, 公台 → 공대). 원문 정리는 번역과 같은 표기를 빼고 최근 본문에서 확인한 이름을 보완해요.</div></details>`
                + selBar(list.map(x => x.i), b.glossary.length)
                + (list.length ? list.map(({ g, i }) => `
                <div class="pz-term" data-i="${i}">
                  ${selBox(i)}<input class="text_pole" data-g="src" placeholder="원문 (여러 표기는 쉼표로)" value="${esc(g.src)}">
                  <i class="fa-solid fa-arrow-right pz-arrow"></i>
                  <input class="text_pole" data-g="dst" placeholder="번역" value="${esc(g.dst)}">
                  <button class="menu_button pz-icon" data-del="term" data-i="${i}" title="삭제"><i class="fa-solid fa-trash-can"></i></button>
                </div>`).join('') : `<div class="pz-empty">${f ? '검색 결과가 없어요.' : '아직 없어요.'}</div>`);
        } else if (view.tab === 'examples') {
            body = `<details class="pz-book-help"><summary>예시 사용 안내</summary><div class="pz-note">손수정 창에서 내가 고친 줄이 여기 모여요. 번역할 때 이번 메시지와 인물·용어·글자가 많이 겹치는 예시를 최대 4개 골라 보내서, 내가 좋아하는 말투를 따르게 해요. 맞지 않는 예시는 고치거나 지워 주세요.${s.learnEdits === false ? ' <b>지금은 설정에서 꺼져 있어요.</b>' : ''}</div></details>`
                + selBar(b.examples.map((_, i) => i), b.examples.length)
                + (b.examples.length ? b.examples.map((e, i) => `
                <div class="pz-ex" data-i="${i}">
                  ${selBox(i)}<textarea class="text_pole" rows="1" data-x="src" placeholder="원문">${esc(e.src)}</textarea>
                  <button class="menu_button pz-icon" data-del="example" data-i="${i}" title="삭제"><i class="fa-solid fa-trash-can"></i></button>
                  <textarea class="text_pole" rows="2" data-x="dst" placeholder="내가 고친 번역">${esc(e.dst)}</textarea>
                </div>`).join('') : '<div class="pz-empty">아직 없어요. 메시지 버튼의 “손수정”으로 번역을 고치면 모여요.</div>');
        } else {
            const depth = Object.hasOwn(VOICE_DEPTHS, sc.voiceDepth) ? sc.voiceDepth : 'balanced';
            const mode = VOICE_DEPTHS[depth];
            const books = knownBooks();
            const entryList = async (name) => {
                view.entries[name] ??= await worldEntries(name).catch(() => []);
                const picked = new Set(sc.worldPicked?.[name] || []);
                return view.entries[name].length ? view.entries[name].map(e => `
                    <label class="pz-entry"><input type="checkbox" data-entry="${esc(e.uid)}" data-book="${esc(name)}" ${picked.has(e.uid) ? 'checked' : ''}>
                    <span><b>${esc(e.title)}</b><small>${esc(String(e.content).slice(0, 90))}</small></span></label>`).join('') : '<div class="pz-empty">켜진 항목이 없어요.</div>';
            };
            let worldHtml = '';
            if (sc.world) {
                worldHtml = `<div class="pz-sub">읽을 월드인포</div>`
                    + (books.length ? `<div class="pz-books">${books.map(bk => `<label><input type="checkbox" data-wbook="${esc(bk.name)}" ${sc.worldBooks.includes(bk.name) ? 'checked' : ''}><span>${esc(bk.name)}${bk.tag ? `<em>${bk.tag}</em>` : ''}</span></label>`).join('')}</div>` : '<div class="pz-empty">월드인포가 없어요.</div>')
                    + `<div class="pz-seg pz-seg-sm"><label><input type="radio" name="pz_wmode" value="all" ${sc.worldMode !== 'pick' ? 'checked' : ''}><span>항목 전체</span></label><label><input type="radio" name="pz_wmode" value="pick" ${sc.worldMode === 'pick' ? 'checked' : ''}><span>고른 항목만</span></label></div>`;
                if (sc.worldMode === 'pick') {
                    for (const name of sc.worldBooks) worldHtml += `<div class="pz-sub">${esc(name)}</div><div class="pz-entries">${await entryList(name)}</div>`;
                }
            }
            body = `
                <div class="pz-scan-grid">
                <section class="pz-scan-card">
                <b>수집 대상</b>
                <div class="pz-seg">${Object.entries(KINDS).map(([id, label]) => `<label><input type="radio" name="pz_kind" value="${id}" ${kind === id ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div>
                ${scanModelFields(s)}
                ${kind === 'terms' ? '' : `
                <div class="pz-sub">말투 수집 분량</div>
                <div class="pz-seg">${Object.entries(VOICE_DEPTHS).map(([key, item]) => `<label><input type="radio" name="pz_voice_depth" value="${key}" ${depth === key ? 'checked' : ''}><span>${item.label}</span></label>`).join('')}</div>
                <div class="pz-note">인물당 약 ${mode.size}자 · ${mode.examples}</div>
                ${depth === 'concise' ? '' : '<div class="pz-note">실제 대사가 부족하면 성격과 관계를 바탕으로 예시를 만들어요. 각 예시에는 상대나 상황을 적어요.</div>'}
                <div class="pz-note">기존 말투는 유지해요. 다시 수집하려면 설명을 비워 두세요.</div>`}
                <label class="pz-field"><span>한 번에 보낼 자료 분량</span>
                    <select class="text_pole" name="pz_scan_size">${SCAN_SIZES.map(n => `<option value="${n}" ${scanSize(sc) === n ? 'selected' : ''}>${n.toLocaleString('ko-KR')}자${n === 8000 ? ' (기본)' : ''}</option>`).join('')}</select>
                </label>
                <label class="pz-field"><span>회당 최대 응답 토큰</span>
                    <select class="text_pole" name="pz_scan_tokens">${[0, 2000, 4000, 8000, 16000, 32000].map(n => `<option value="${n}" ${(Number(sc.outputTokens) || 0) === n ? 'selected' : ''}>${n ? n.toLocaleString('ko-KR') : '자동 (최소 8,000)'}</option>`).join('')}</select>
                </label>
                <div class="pz-note">매회 저장해요. 분량을 줄이면 호출 횟수와 비용이 늘 수 있어요.</div>
                </section>
                <div class="pz-source-column"><section class="pz-scan-card">
                <b>참고할 자료</b>
                <label class="pz-tog"><span class="pz-tog-text">최근 대화<small>끄면 이름 표기와 언어 판별에도 대화를 쓰지 않아요.</small></span><input type="checkbox" data-scan="chat" ${sc.chat ? 'checked' : ''}><i class="pz-tog-ui"></i></label>
                ${sc.chat ? `<label class="pz-field pz-inline-field"><span>읽을 메시지 수</span><input class="text_pole" type="number" min="1" data-scan-n value="${Number(sc.chatCount) || 20}"></label>` : ''}
                <label class="pz-tog"><span class="pz-tog-text">유저 페르소나<small>현재 선택한 내 이름과 페르소나 설명을 모델에 보내요.</small></span><input type="checkbox" data-scan="persona" ${sc.persona ? 'checked' : ''}><i class="pz-tog-ui"></i></label>
                <label class="pz-tog"><span class="pz-tog-text">캐릭터 설명<small>설명·성격·시나리오·첫 메시지·예시 대화</small></span><input type="checkbox" data-scan="card" ${sc.card ? 'checked' : ''}><i class="pz-tog-ui"></i></label>
                <label class="pz-tog"><span class="pz-tog-text">월드인포</span><input type="checkbox" data-scan="world" ${sc.world ? 'checked' : ''}><i class="pz-tog-ui"></i></label>
                ${worldHtml}
                </section>
                <details class="pz-fixed pz-scan-prompt" ${view.scanOpen ? 'open' : ''}>
                  <summary>수집 프롬프트 <em>${String(s.scanPrompt || '').trim() ? '직접 씀' : '기본값'}</em></summary>
                  <div class="pz-note">무엇을 모으고 어떤 모양으로 적을지 정해요. {{target_lang}} 자리에 감상 언어가 들어가요. 칸을 비우면 기본값을 써요.</div>
                  <textarea class="text_pole pz-scan-text" rows="12" data-scan-prompt>${esc(String(s.scanPrompt || '').trim() || scanGuide(kind))}</textarea>
                  <button class="menu_button" data-scan-reset><i class="fa-solid fa-rotate-left"></i> 기본값으로</button>
                  ${kind === 'terms' ? '' : `<div class="pz-sub">선택한 말투 분량 지침</div><pre class="pz-fixed-text">${esc(voiceDepthRule(depth, s.viewLang))}</pre>`}
                  <div class="pz-sub">답 형식 (고정: 확장이 읽는 모양이라 바꿀 수 없어요)</div><pre class="pz-fixed-text">${esc(scanFormat(kind).replace('{{story_rule}}', '- (이야기 언어: 선택한 대화에서 감지하거나 설정한 언어로 이름과 용어를 적으라는 줄이 여기 들어가요)'))}</pre>
                </details></div></div>`;
        }
        if (generation !== version) return;
        root.dataset.bookTab = view.tab;
        root.innerHTML = `
            <div class="pz-library-head"><div><small>PRISM</small><b>${esc(owner.name)} · 말투와 용어</b></div></div>
            <div class="pz-seg pz-tabs3">
              <label><input type="radio" name="pz_btab" value="voices" ${view.tab === 'voices' ? 'checked' : ''}><span>말투 ${b.voices.length}</span></label>
              <label><input type="radio" name="pz_btab" value="terms" ${view.tab === 'terms' ? 'checked' : ''}><span>용어 ${b.glossary.length}</span></label>
              <label><input type="radio" name="pz_btab" value="examples" ${view.tab === 'examples' ? 'checked' : ''}><span>예시 ${b.examples.length}</span></label>
              <label><input type="radio" name="pz_btab" value="scan" ${view.tab === 'scan' ? 'checked' : ''}><span><i class="fa-solid fa-wand-magic-sparkles"></i> 수집</span></label>
            </div>
            <div class="pz-book-scroll">
            ${view.status ? `<div role="status" class="pz-scan-status">${esc(view.status)}</div>` : ''}
            <details class="pz-backstory" ${view.background ? 'open' : ''}><summary>이야기 배경 <small>${esc(b.setting || '설정하기')}</small></summary>
            <label class="pz-field pz-setting"><span>시대와 장소, 분위기</span>
              <input class="text_pole" data-setting placeholder="예: 후한 말 중국, 전란 중, 예스러운 문체" value="${esc(b.setting || '')}"></label></details>
            <div class="pz-book-body">${body}</div></div>
            ${view.tab === 'scan' ? `<button type="button" class="pz-go" ${view.busy ? 'disabled' : ''}>${view.busy ? '수집 중…' : KINDS[kind] + ' 수집'}</button>` : ''}`;
        root.querySelector('.pz-book-scroll').scrollTop = scroll;
        const key = root.querySelector('[data-scan-proxy="key"]');
        if (key) key.value = s.scanProxy.key;
    };

    root.addEventListener('change', async (ev) => {
        const t = ev.target;
        if (t.name === 'pz_btab') { view.status = ''; view.tab = t.value; clearSel(); await render(); return; }
        if (t.dataset.scan) { sc[t.dataset.scan] = t.checked; save(); await render(); return; }
        if (t.dataset.wbook) {
            const set = new Set(sc.worldBooks); if (t.checked) set.add(t.dataset.wbook); else { set.delete(t.dataset.wbook); delete sc.worldPicked[t.dataset.wbook]; }
            sc.worldBooks = [...set]; save(); await render(); return;
        }
        if (t.name === 'pz_kind') { sc.kind = t.value; save(); await render(); return; }
        if (t.name === 'pz_scan_model') { sc.modelMode = t.value; save(); await render(); return; }
        if (t.name === 'pz_scan_profile') { sc.profileId = t.value; save(); return; }
        if (t.name === 'pz_scan_tokens') { sc.outputTokens = Number(t.value); save(); return; }
        if (t.name === 'pz_scan_size') { sc.chunkSize = Number(t.value); save(); return; }
        if (t.name === 'pz_voice_depth') { sc.voiceDepth = t.value; save(); await render(); return; }
        if (t.name === 'pz_wmode') { sc.worldMode = t.value; save(); await render(); return; }
        if (t.dataset.entry) {
            const list = new Set(sc.worldPicked[t.dataset.book] || []);
            if (t.checked) list.add(t.dataset.entry); else list.delete(t.dataset.entry);
            sc.worldPicked[t.dataset.book] = [...list]; save();
        }
    });
    // <details> toggle does not bubble: listen while capturing to keep the prompt box open across redraws
    root.addEventListener('toggle', (ev) => { if (ev.target.matches?.('.pz-backstory')) view.background = ev.target.open; if (ev.target.matches?.('.pz-scan-prompt')) view.scanOpen = ev.target.open; }, true);
    root.addEventListener('input', (ev) => {
        const t = ev.target;
        const field = t.dataset.scanProxy;
        if (field && Object.hasOwn(s.scanProxy, field)) {
            s.scanProxy[field] = field === 'temperature' ? Number(t.value) : t.value;
            save();
            return;
        }
        const b = getBook(true);
        if (t.matches('.pz-filter')) {
            view.filter = t.value;
            clearSel();
            render().then(() => { const f = root.querySelector('.pz-filter'); f?.focus(); f?.setSelectionRange(f.value.length, f.value.length); });
            return;
        }
        if (t.dataset.scanN !== undefined) { sc.chatCount = Number(t.value) || 20; save(); return; }
        if (t.dataset.scanPrompt !== undefined) { view.scanOpen = true; s.scanPrompt = t.value.trim() === scanGuide(scanKind(sc)).trim() ? '' : t.value; save(); return; }
        if (t.dataset.v) { const i = Number(t.closest('.pz-vcard').dataset.i); if (b.voices[i]) { b.voices[i][t.dataset.v] = t.value; save(); } }
        if (t.dataset.g) { const i = Number(t.closest('.pz-term').dataset.i); if (b.glossary[i]) { b.glossary[i][t.dataset.g] = t.value; save(); } }
        if (t.dataset.x) { const i = Number(t.closest('.pz-ex').dataset.i); if (b.examples[i]) { b.examples[i][t.dataset.x] = t.value; save(); } }
        if (t.dataset.setting !== undefined) { b.setting = t.value; root.querySelector('.pz-backstory small').textContent = t.value || '설정하기'; save(); }
    });
    root.addEventListener('click', (ev) => {
        const box = ev.target.closest('.pz-sel, [data-selall]');
        if (!box) return;
        const rows = shownRows();
        if (box.matches('[data-selall]')) {
            rows.forEach(i => (box.checked ? view.sel.add(i) : view.sel.delete(i)));
            view.last = null;
        } else {
            const i = Number(box.dataset.sel);
            const a = rows.indexOf(view.last), z = rows.indexOf(i);
            if (ev.shiftKey && a >= 0 && z >= 0) {
                // Range: everything between the last box and this one takes this box's state.
                for (const k of rows.slice(Math.min(a, z), Math.max(a, z) + 1)) box.checked ? view.sel.add(k) : view.sel.delete(k);
                window.getSelection?.()?.removeAllRanges();
            } else if (box.checked) view.sel.add(i); else view.sel.delete(i);
            view.last = i;
        }
        // Update the boxes and the bar in place, so the list does not jump.
        root.querySelectorAll('.pz-sel').forEach(x => { x.checked = view.sel.has(Number(x.dataset.sel)); });
        const all = root.querySelector('[data-selall]');
        if (all) all.checked = rows.length > 0 && rows.every(k => view.sel.has(k));
        const del = root.querySelector('[data-seldel]');
        if (del) { del.disabled = !view.sel.size; del.querySelector('.pz-selcount').textContent = view.sel.size; }
    });
    const ask = text => confirmPanel(text);
    root.addEventListener('click', async (ev) => {
        const t = ev.target.closest('button');
        if (!t) return;
        const b = getBook(true);
        // The list the current tab edits: book key and its name in messages.
        const [key, what] = { terms: ['glossary', '용어'], examples: ['examples', '예시'] }[view.tab] || ['voices', '말투'];
        const list = b[key];
        if (t.dataset.seldel !== undefined) {
            if (!view.sel.size || !(await ask(`고른 ${what} ${view.sel.size}개를 지울까요? 되돌릴 수 없어요.`))) return;
            if (getBook() !== b) return;
            b[key] = list.filter((_, i) => !view.sel.has(i));
            clearSel(); save(); onChange(); await render(); return;
        }
        if (t.dataset.delall !== undefined) {
            if (!list.length || !(await ask(`${what} ${list.length}개를 모두 지울까요? 되돌릴 수 없어요.`))) return;
            if (getBook() !== b) return;
            b[key] = [];
            clearSel(); save(); onChange(); await render(); return;
        }
        // Adding, deleting one row or merging moves the rows: start the selection over.
        if (t.dataset.add || t.dataset.del) clearSel();
        if (t.dataset.add === 'voice') b.voices.unshift({ name: '', aliases: '', style: '', words: '' });
        else if (t.dataset.add === 'term') { view.filter = ''; b.glossary.unshift({ src: '', dst: '' }); }
        else if (t.dataset.del === 'voice') b.voices.splice(Number(t.dataset.i), 1);
        else if (t.dataset.del === 'term') b.glossary.splice(Number(t.dataset.i), 1);
        else if (t.dataset.del === 'example') b.examples.splice(Number(t.dataset.i), 1);
        else if (t.dataset.scanReset !== undefined) { s.scanPrompt = ''; view.scanOpen = true; }
        else if (t.dataset.clean !== undefined) {
            const before = b.glossary;
            const cleaned = cleanTerms(before, { target: s.viewLang, voices: b.voices, story: recentStory() });
            if (JSON.stringify(cleaned) === JSON.stringify(before)) { toastr.info('정리할 표기가 없어요.', 'Prism'); return; }
            if (!await ask('번역과 같은 원문 표기와 그 결과 비는 줄을 지우고 최근 본문에서 확인되는 이름의 한자 표기를 보완할까요?')) return;
            if (b !== getBook()) return;
            b.glossary = cleaned;
            clearSel();
        }
        else if (t.dataset.compact !== undefined) {
            const { glossary, merged } = compactGlossary(b.glossary, view.sel);
            if (!merged) { toastr.info('번역이 같은 표기를 두 줄 이상 선택해 주세요.', 'Prism'); return; }
            clearSel();
            b.glossary = glossary;
            toastr.info(`${merged + 1}줄을 한 줄로 합쳤어요.`, 'Prism');
        }
        else if (t.matches('.pz-go')) {
            if (view.busy) return;
            if (scanning) return toastr.info('이미 수집 중이에요.', 'Prism');
            scanning = true;
            const resultTab = scanKind(sc) === 'terms' ? 'terms' : 'voices';
            view.busy = true;
            view.status = '';
            root.querySelector('.pz-scan-status')?.remove();
            t.disabled = true;
            t.textContent = '수집 중…';
            const progress = message => {
                const btn = root.querySelector('.pz-go');
                if (btn) btn.textContent = message;
            };
            const notify = (level, message, title) => {
                if (!root.isConnected) return toastr[level](message, title);
                view.status = [view.status, message].filter(Boolean).join(' ');
            };
            try {
                if (await runScan(progress, notify)) {
                    view.tab = resultTab; view.filter = ''; clearSel();
                }
            } catch (e) { notify('error', String(e.message || e), '수집 실패'); }
            finally { scanning = false; view.busy = false; root.querySelector('.pz-book-scroll')?.scrollTo(0, 0); }
        } else return;
        save();
        onChange();
        await render();
    });

    const refresh = () => { view.entries = {}; return render(); };
    const events = ['CHAT_CHANGED', 'CHARACTER_EDITED', 'WORLDINFO_UPDATED', 'WORLDINFO_SETTINGS_UPDATED', 'GROUP_UPDATED']
        .map(k => c.event_types?.[k]).filter(Boolean);
    for (const event of events) c.eventSource?.on(event, refresh);
    try {
        await render();
        if (!bookOwner()) return;
        await left;
    } finally {
        root.remove();
        for (const event of events) c.eventSource?.off(event, refresh);
    }
    const b = getBook();
    if (b && owner.key === bookOwner()?.key) {
        b.voices = b.voices.filter(v => v.name.trim() || v.style.trim());
        b.glossary = b.glossary.filter(g => g.src.trim() || g.dst.trim());
        b.examples = b.examples.filter(e => String(e.src || '').trim() && String(e.dst || '').trim());
        save();
    }
    onChange();
}

export function exportBook() {
    const book = getBook();
    if (!book || (!book.voices.length && !book.glossary.length && !book.examples.length && !book.setting)) { toastr.info('내보낼 항목이 없어요.', 'Prism'); return; }
    const data = {
        format: 'prism-book', version: 1, name: book.name, exportedAt: new Date().toISOString(), setting: book.setting || '',
        voices: book.voices.filter(v => v.name?.trim()).map(v => ({ name: v.name.trim(), aliases: v.aliases || '', style: v.style || '', words: v.words || '' })),
        glossary: book.glossary.filter(g => g.src?.trim() && g.dst?.trim()).map(g => ({ src: g.src.trim(), dst: g.dst.trim() })),
        examples: book.examples.filter(e => e.src && e.dst).map(e => ({ src: e.src, dst: e.dst, from: e.from || '', to: e.to || '', at: e.at || 0 })),
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = `prism-book-${(book.name || 'book').replace(/[\\/:*?"<>|]+/g, '_')}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function parseBookFile(text) {
    const d = JSON.parse(String(text).replace(/^﻿/, ''));
    const str = (x, max = 4000) => (typeof x === 'string' ? x.slice(0, max) : '');
    let voices, glossary, examples = [], setting = '';
    if (d?.format === 'prism-book') { voices = d.voices; glossary = d.glossary; examples = Array.isArray(d.examples) ? d.examples : []; setting = d.setting; }
    else if (d?.format === 'interpres-book') { voices = (d.voiceCards || []).map(v => ({ name: v.name, style: v.style })); glossary = d.glossary; }
    else throw new Error('Prism(또는 Interpres) 말투·용어 파일이 아니에요.');
    if (!Array.isArray(voices ?? []) || !Array.isArray(glossary ?? [])) throw new Error('파일 형식이 잘못되었어요.');
    return {
        voices: (voices || []).slice(0, 2000).map(v => ({ name: str(v?.name, 200), aliases: str(v?.aliases, 1000), style: str(v?.style), words: str(v?.words, 1000) })),
        glossary: (glossary || []).slice(0, 20000).map(g => ({ src: str(g?.src, 500), dst: str(g?.dst, 500) })),
        examples: examples.slice(0, 500).map(e => ({ src: str(e?.src, 2000), dst: str(e?.dst, 2000), from: str(e?.from, 40), to: str(e?.to, 40), at: Number(e?.at) || 0 })),
        setting: str(setting, 500),
    };
}

export async function importBook(file, onChange = () => {}) {
    if (!file) return;
    if (!bookOwner()) { toastr.info('캐릭터 채팅에서 가져올 수 있어요.', 'Prism'); return; }
    const importOwner = bookOwner().key;
    if (file.size > 5 * 1024 * 1024) { toastr.error('5MB 이하 파일만 가져올 수 있어요.', 'Prism'); return; }
    try {
        const data = parseBookFile(await file.text());
        const c = ctx();
        const r = await confirmPanel('같은 항목이 이미 있으면?', '갱신하면 같은 표기를 다시 묶고 번역과 일치하는 원문 표기를 지워요. 새 항목만 가져오면 기존 번역을 유지해요.', '갱신', '새 항목만');
        if (r === null || r === undefined) return;
        if (importOwner !== bookOwner()?.key) { toastr.warning('캐릭터가 바뀌어 가져오기를 중단했어요.', 'Prism'); return; }
        const book = getBook(true);
        const overwrite = r === c.POPUP_RESULT.AFFIRMATIVE;
        if (overwrite) {
            // Replacing a translated term also clears obsolete self-mappings
            // for that label. Do not touch unrelated or manually reversed rows.
            const labels = new Set(data.glossary.filter(g => g.src && g.dst && g.src !== g.dst).map(g => g.dst));
            book.glossary = book.glossary.flatMap(g => labels.has(g.dst) ? cleanTerms([g]) : [g]);
        }
        const { added, updated } = mergeBook(book, data, overwrite);
        save();
        onChange();
        toastr.success(`추가 ${added}개 · 갱신 ${updated}개`, '가져오기 완료');
    } catch (e) {
        toastr.error(String(e.message || e), '가져오기 실패');
    }
}
