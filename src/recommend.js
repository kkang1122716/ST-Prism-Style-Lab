// A recommendation belongs to a particular message and set of translations.
// Closing the popup only detaches its view. Never write a pick to the chat here.
import { acceptLine, batches, extractBodies, hash, suspicious, tidy } from '../lib/segment.js';
import { withoutNotes } from '../lib/notes.js';
import { buildMergeSystem, buildMergeUser, characterGuidance } from '../lib/prompt.js';
import { callModel } from '../lib/api.js';
import { ctx, S, getBook, storyLangOf, versionsOf, withSlot } from './core.js';

const sessions = new WeakMap();

export function reviewMatches(m, state) {
    if (!m || m.mes !== state.source) return false;
    const current = versionsOf(m);
    return current.length === state.texts.length && current.every((v, i) => v.t === state.texts[i] && v.method === state.methods?.[i]);
}

export function reviewFor(m, seg) {
    const saved = sessions.get(m);
    if (saved && reviewMatches(m, saved)) return saved;
    sessions.delete(m);
    const all = versionsOf(m);
    const versions = all.map(v => ({ ...v, b: extractBodies(seg, v.t) })).filter(v => v.b);
    const items = [];
    seg.slots.forEach(({ body: source }, k) => {
        const full = new Map();
        for (const v of versions) {
            const body = v.b[k] && withoutNotes(v.b[k]);
            if (body && !full.has(body)) full.set(body, v.b[k]);
        }
        if (full.size < 2) return;
        // Blind the version order, including the currently applied translation.
        // Keep local model letters separate from the popup's version letters.
        const candidates = [...full.keys()].sort((a, b) => {
            const x = hash(source + '\n' + a), y = hash(source + '\n' + b);
            return x < y ? -1 : x > y ? 1 : 0;
        });
        items.push({ k, source, candidates, full });
    });
    return {
        source: m.mes, texts: all.map(v => v.t), methods: all.map(v => v.method), versions, items,
        chosen: versions[0]?.b.slice() || seg.slots.map(x => x.body),
        manual: new Set(), editing: new Map(), showSame: false, newNuance: '',
        ai: {}, run: null, view: null,
    };
}

export function reviewGroups(state) {
    const missing = state.items.filter(it => !state.ai[it.k]);
    const items = missing.length ? missing : state.items;
    return batches(items.map(it => it.source + it.candidates.join('')), 6000, 30)
        .map(indices => indices.map(i => items[i]));
}

// A model may return a candidate letter instead of the requested full text.
// Never display that letter, a missing line or a broken tag as a recommendation.
export function readPicks(raw, group) {
    const result = {};
    const seen = new Set();
    for (const line of tidy(raw).split(/\r?\n/)) {
        const match = line.match(/^\s*(?:[-*]\s*)?\[#\s*(\d+)\s*\]\s*(.+?)\s*$/);
        if (!match) continue;
        const item = group[Number(match[1]) - 1];
        if (!item) continue;
        const { k, source, full, candidates } = item;
        if (seen.has(k)) { delete result[k]; continue; }
        seen.add(k);
        let value = match[2].trim();
        if (!full.has(value)) {
            const label = value.match(/^(?:\(([A-Z])\)|([A-Z])[.)]?)$/i);
            if (label) value = candidates[(label[1] || label[2]).toUpperCase().charCodeAt(0) - 65];
            else value = value.replace(/^\([A-Z]\)\s*/i, '');
        }
        if (!value || value.includes('[#')) continue;
        if (full.has(value)) { result[k] = full.get(value); continue; }
        if (value === source || /^(?:NONE$|SOURCE\s*[:：]|\[#|\[\^\d+\])/i.test(value) || suspicious(source, value)) continue;
        const accepted = acceptLine(source, value);
        if (accepted) result[k] = accepted;
    }
    return result;
}

export async function recommend(id, m, state) {
    if (state.run?.running) return;
    if (ctx().chat[id] !== m || !reviewMatches(m, state)) {
        toastr.warning('번역본이 바뀌었어요. 모아보기를 다시 열어 주세요.', 'Prism');
        return;
    }
    const groups = reviewGroups(state);
    if (!groups.length) return;
    const s = S();
    const guide = characterGuidance({ settings: s, book: getBook(), text: m.mes, speaker: m.name });
    const system = buildMergeSystem(s.viewLang, s.mergePrefer, guide, storyLangOf(m.mes));
    const run = { running: true, done: 0, total: groups.length, error: '' };
    // A full rerun replaces the recommendation badges. On failed lines the
    // previous selected text is still available, but must not count as a new pick.
    if (Object.keys(state.ai).length === state.items.length) state.ai = {};
    state.run = run;
    sessions.set(m, state);
    const valid = () => sessions.get(m) === state && ctx().chat[id] === m && reviewMatches(m, state);
    state.view?.render();
    const picks = {};
    await Promise.all(groups.map(group => withSlot(async () => {
        if (!valid()) return;
        try {
            const user = buildMergeUser(group.map((it, i) => ({ id: i + 1, source: it.source, candidates: it.candidates })));
            const raw = await callModel(s, [{ role: 'system', content: system }, { role: 'user', content: user }]);
            Object.assign(picks, readPicks(raw, group));
        } catch (error) {
            run.error ||= String(error.message || error);
        } finally {
            run.done++;
            state.view?.progress();
        }
    })));
    run.running = false;
    if (!valid()) {
        if (sessions.get(m) === state) sessions.delete(m);
        if (state.view) {
            state.view.render();
            toastr.warning('메시지나 번역본이 바뀌어 추천 결과를 버렸어요.', 'Prism');
        }
        return;
    }

    for (const [key, value] of Object.entries(picks)) {
        const k = Number(key);
        state.ai[k] = value;
        if (!state.manual.has(k) && !state.editing.has(k)) state.chosen[k] = value;
    }
    const count = Object.keys(picks).length;
    const requested = groups.flat().length;
    state.view?.render();
    const next = state.view ? '확인 후 적용을 눌러 주세요.' : '번역본 모아보기에서 확인하고 적용하세요.';
    if (!count) toastr.error(run.error || '추천 답변에서 사용할 수 있는 문단을 찾지 못했어요. 기존 선택을 유지했어요.', 'Prism');
    else if (count < requested) toastr.warning(`이번 요청에서 ${count}/${requested}개 문단을 추천했어요. ${next}`, 'Prism');
    else toastr.success(`메시지 #${id} · AI 추천 완료. ${next}`, 'Prism');
}
