import { trace } from '../lib/trace.js';
import { popupSurface, confirmPanel, showPanel } from './surface.js';
import { library } from '../lib/styles.js';
import { currentStyle } from './core.js';
// Everything that happens inside the chat: message buttons, paragraph taps, the version
// picker, the manual editor, input-box translation and SillyTavern event handling.

import { segmentize, assemble, diffWords, plain, tokenize, repairEdit } from '../lib/segment.js';
import { reviewFor, reviewMatches, reviewGroups, recommend } from './recommend.js';
import { toMarked, attachNotes, withoutNotes, gatherFootnotes } from '../lib/notes.js';
import {
    ctx, S, esc, methodLabel, jobs, hooks, isOurs, isForeign, isStale, prismOf, currentBodies,
    storeTranslation, dropTranslation, translateMessage, translateSlots, rememberBodies,
    cancelMessage, cancelAll, recoveryFor, samePassage, changedPreview, rejectedReply, failedBecause, attemptedAuto, releaseAttempt, clearAttempts, saveChatSoon, storyLangOf, getBook, save, autoOn, editRetranslate, chatAuto, setChatAuto, inChat,
} from './core.js';

/* ------------------------------------------------------------------ */
/* Rendering helpers                                                   */
/* ------------------------------------------------------------------ */

const mesEl = (id) => $(`#chat .mes[mesid="${id}"]`);

const decorations = new WeakMap();
export function decorate(id, node = null) {
    const m = ctx().chat[id];
    const el = node ? $(node) : mesEl(id);
    if (!m || !el.length) return;
    const p = prismOf(m);
    const ours = !!(m.extra?.display_text && p);
    const flags = el[0].classList;
    flags.toggle('pz-ours', ours);
    flags.toggle('pz-partial', !!p?.p);
    flags.toggle('pz-foreign', isForeign(m));
    flags.toggle('pz-has-alt', !!p?.alt?.length);
    flags.toggle('pz-busy', jobs.has(Number(id)));
    if (!el[0].querySelector('.pz-btn')) placeButtons(el);
    if (!ours || el.hasClass('pz-orig-view')) return;
    const box = el[0].querySelector('.mes_text');
    if (!box || !box.firstChild) return;
    const { pairDialogue, notePlace } = S();
    const last = decorations.get(box);
    if (last?.first === box.firstChild && last.message === p && last.pairDialogue === pairDialogue
        && last.notePlace === notePlace && last.display === m.extra.display_text) return;
    // Share segmentation between speech and both length checks, only if needed.
    let parsed;
    const read = () => {
        if (!parsed) {
            const seg = segmentize(m.mes);
            parsed = { seg, now: currentBodies(m, seg) };
        }
        return parsed;
    };
    showDialogueSources(box, m, pairDialogue, read);
    gatherFootnotes(box, notePlace === 'line');
    decorations.set(box, { first: box.firstChild, message: p, pairDialogue, notePlace, display: m.extra.display_text });
    markLength(read, p?.s, box, 'pz-short', '원문보다 많이 짧아요. 빠진 내용이 있는지 비교해 보세요.');
    markLength(read, p?.long, box, 'pz-expanded', '번역이 유난히 길어요. 원문에 없는 묘사가 생겼는지 비교해 보세요.');
}

function markLength(read, indices, box, className, title) {
    const flagged = (indices || []).filter(Number.isInteger);
    if (!box || !flagged.length || box.querySelector('.' + className)) return;
    const { seg, now } = read();
    const keys = flagged.filter(k => seg.slots[k]).map(k => slotKeys(seg, now, k)).filter(x => x.a || x.b);
    if (!keys.length) return;
    for (const block of leafBlocks(box)) {
        const shown = blockText(block);
        if (!shown || !keys.some(({ a, b }) => (a && shown.includes(a)) || (b && shown.includes(b)))) continue;
        block.classList.add(className);
        block.title = title;
    }
}

// A host render can precede CHAT_CHANGED. Use the same queue for history
// events and bulk loads, but leave fresh translations and edits synchronous.
let drawRun = 0;
let pending;
function stopDrawing() {
    drawRun++;
    pending?.disconnect();
    pending = null;
}

function drawBatch(els, run) {
    let i = 0;
    const step = () => {
        if (run !== drawRun) return;
        const deadline = performance.now() + 5;
        do {
            const e = els[i++];
            if (e?.isConnected && !e.querySelector('.edit_textarea')) decorate(Number(e.getAttribute('mesid')), e);
        } while (i < els.length && performance.now() < deadline);
        if (i < els.length) setTimeout(step, 0);
    };
    if (els.length) step();
}

function historyObserver(chat) {
    if (!chat || !S().pairDialogue || typeof IntersectionObserver !== 'function') return null;
    if (!pending) {
        const run = drawRun;
        pending = new IntersectionObserver((entries, observer) => {
            if (run !== drawRun) return;
            const ready = [];
            for (const { target, isIntersecting } of entries) {
                if (!isIntersecting) continue;
                observer.unobserve(target);
                ready.push(target);
            }
            drawBatch(ready, run);
        }, { root: chat, rootMargin: '900px 0px' });
    }
    return pending;
}

export function decorateAll() {
    stopDrawing();
    const els = [...document.querySelectorAll('#chat .mes[mesid]')].reverse();
    if (!els.length) return;
    const chat = document.getElementById('chat');
    const observer = historyObserver(chat);
    if (!observer) return drawBatch(els, drawRun);
    // Read geometry before any writes. Pair the visible messages before the
    // next paint, then prefetch neighbours as the reader scrolls.
    const bounds = chat.getBoundingClientRect();
    const bottom = chat.scrollHeight > chat.clientHeight && chat.scrollHeight - chat.clientHeight - chat.scrollTop <= 2;
    const visible = [];
    let above = false;
    for (const e of els) {
        if (above) { observer.observe(e); continue; }
        const rect = e.getBoundingClientRect();
        if (rect.height && rect.bottom < bounds.top) above = true;
        if (rect.height && rect.bottom >= bounds.top && rect.top <= bounds.bottom) visible.push(e);
        else observer.observe(e);
    }
    drawBatch(visible, drawRun);
    if (bottom && visible.length) chat.scrollTop = chat.scrollHeight;
}
// Redraw only affected, mounted messages, newest first. Yield between frames
// and abandon stale work if a room changes or a new translation arrives.
export async function redrawRemoved(chat, changed) {
    const blocks = [...document.querySelectorAll('#chat .mes[mesid]')].reverse();
    let deadline = performance.now() + 7;
    for (const node of blocks) {
        const id = Number(node.getAttribute('mesid'));
        const m = chat[id];
        if (!m || !changed.has(m) || !node.isConnected || m.extra?.display_text || node.querySelector('.edit_textarea')) continue;
        if (ctx().chat !== chat) return;
        rerender(id);
        if (performance.now() >= deadline) {
            await new Promise(resolve => document.hidden ? setTimeout(resolve, 0) : requestAnimationFrame(resolve));
            deadline = performance.now() + 7;
        }
    }
}

export function rerender(id, notify = false) {
    const c = ctx();
    const m = c.chat[id];
    if (!m) return;
    clearOriginal(mesEl(id)[0]);
    c.updateMessageBlock(id, m);
    decorate(id);
    announceRendered(id, m, notify);
}

/**
 * Tell other extensions that the message was drawn again. Scripts that turn a card's HTML
 * code block into a live panel (such as JS-Slash-Runner) do their work on this event; without
 * it the panel stays as raw code after a translation. Prism's own handler leaves a translated
 * message alone, so this does not start another translation.
 */
function announceRendered(id, m, notify = false) {
    const { eventSource, event_types: E } = ctx();
    const type = m.is_user ? E?.USER_MESSAGE_RENDERED : E?.CHARACTER_MESSAGE_RENDERED;
    if (!eventSource?.emit || !type) return;
    const node = mesEl(id)[0];
    if (!node) return;
    // Only card code needs a second render event. Broadcasting plain edits
    // causes other extensions to format the same message all over again.
    if (!notify && !node?.querySelector('.mes_text pre code, .mes_text iframe')) return;
    const original = node.classList.contains('pz-orig-view');
    setTimeout(() => {
        if (!node?.isConnected || ctx().chat[id] !== m || node.classList.contains('pz-orig-view') !== original) return;
        try { void eventSource.emit(type, id); } catch { /* another extension failed */ }
    }, 0);
}

// A late streaming/render listener can put the original back after the host
// has displayed display_text. Guard only fresh automatic results, never history.
const presentations = new Map();

// Late renderers can replace the text node without setting the original-view flag.
function showingSource(node, m) {
    if (!node || !isOurs(m) || node.classList.contains('pz-orig-view')) return false;
    const box = node.querySelector('.mes_text');
    if (!box || box.querySelector('.pz-orig, .pz-swapped, .pz-dialogue-source, iframe, textarea')) return false;
    const shown = dialogueKey(box.textContent);
    return !!shown && shown === dialogueKey(plain(m.mes)) && shown !== dialogueKey(plain(m.extra.display_text));
}

function revealSaved(id) {
    presentations.get(id)?.check();
    const m = ctx().chat[id];
    if (!isOurs(m) || prismOf(m).p) return false;
    rerender(id);
    return true;
}

function presentResult(id, automatic, notify) {
    presentations.get(id)?.stop();
    let m = ctx().chat[id];
    const node = mesEl(id)[0];
    if (!automatic || !isOurs(m) || typeof MutationObserver !== 'function') {
        rerender(id, notify);
        return;
    }
    if (node?.matches('.pz-orig-view') || node?.querySelector('.edit_textarea')) return;
    const source = m.mes, display = m.extra.display_text;
    const prism = m.extra.prism, swipe = m.swipe_id ?? 0, key = chatKey();
    const before = node?.classList.contains('pz-ours') ? null : node?.querySelector('.mes_text')?.textContent;
    // Do not broadcast a second arrival for ordinary automatic translations.
    // announceRendered still handles cards with executable panels.
    rerender(id, false);
    if (display === source) return;

    let observed, timer, restores = 0, recovered = false;
    const observer = new MutationObserver(check);
    const chatNode = globalThis.document?.getElementById?.('chat');
    function observe(el) {
        if (chatNode) observer.observe(chatNode, { childList: true });
        if (el) observer.observe(el, { childList: true, subtree: true, characterData: true });
        observed = el;
    }
    function stop() {
        clearTimeout(timer);
        observer.disconnect();
        presentations.delete(id);
    }
    function check() {
        const el = mesEl(id)[0];
        const current = ctx().chat[id];
        if (!current || chatKey() !== key || current.mes !== source || (current.swipe_id ?? 0) !== swipe ||
            el?.classList.contains('pz-orig-view') || el?.querySelector('.edit_textarea')) return stop();
        if (current !== m) {
            if (current.is_system || current.name !== m.name || current.is_user !== m.is_user ||
                current.send_date !== m.send_date) return stop();
            m = current;
        }
        // Recover only this exact fresh result. Never overwrite another translation.
        if (!m.extra?.display_text && !recovered && (!m.extra?.prism || m.extra.prism === prism)) {
            trace('display-recovered', id);
            recovered = true;
            m.extra ??= {};
            m.extra.prism = prism;
            m.extra.display_text = display;
            void saveChatSoon().catch(e => console.warn('[Prism] 번역 복원 저장 실패', e));
        }
        if (m.extra?.display_text !== display || m.extra.prism !== prism) return stop();
        if (observed !== el) { observer.disconnect(); observe(el); }
        const box = el?.querySelector('.mes_text');
        if (!box) return;
        // Preserve paragraph previews and interactive content inserted by cards.
        if (box.querySelector('.pz-orig, .pz-swapped, .pz-dialogue-source, iframe, textarea')) return;
        const shown = box.textContent;
        if (!shown || (shown !== before && dialogueKey(shown) !== dialogueKey(plain(source)))) return;
        trace('source-redrawn', id);
        if (++restores > 2) return stop();
        observer.disconnect();
        // No render event here: the original listener may be the one that
        // replaced the translation. Do not mutate the message or call the API.
        const c = ctx();
        box.innerHTML = c.messageFormatting(display, m.name, m.is_system, m.is_user, id, {}, false);
        c.updateMessageBlock(id, m, { rerenderMessage: false });
        decorate(id, el);
        observe(el);
    }
    presentations.set(id, { check, stop });
    trace(node ? 'render' : 'dom-not-mounted', id);
    observe(node);
    timer = setTimeout(stop, 10000);
    check();
}

function setProgress(id, done, total) {
    const el = mesEl(id);
    let bar = el.find('.pz-progress');
    if (!bar.length) {
        bar = $('<div class="pz-progress"><span></span></div>');
        el.find('.mes_block .mes_text').before(bar);
    }
    bar.find('span').css('width', `${Math.max(8, total ? (done / total) * 100 : 0)}%`);
}

hooks.onBusy = (id) => decorate(id);
hooks.onProgress = setProgress;
hooks.onDraft = (id, automatic) => presentResult(id, automatic, false);
hooks.onDone = (id, automatic) => presentResult(id, automatic, true);
hooks.onIdle = (id) => { mesEl(id).find('.pz-progress').remove(); decorate(id); };

/* ------------------------------------------------------------------ */
/* Message buttons                                                     */
/* ------------------------------------------------------------------ */

const BUTTONS = [
    { key: 'tr', icon: 'fa-language', title: '번역 / 원문 보기' },
    { key: 'redo', icon: 'fa-repeat', title: '재번역 (새 버전 만들기)' },
    { key: 'versions', icon: 'fa-layer-group', title: '번역본 모아보기 · 좋은 부분 고르기' },
    { key: 'edit', icon: 'fa-pen-nib', title: '번역 손수정' },
];

function buttonsHtml(s) {
    return BUTTONS.filter(b => s.btns?.[b.key] !== false)
        .map(b => `<div title="${b.title} — Prism" data-pz="${b.key}" class="mes_button pz-btn pz-btn-${b.key} fa-solid ${b.icon} interactable" tabindex="0"></div>`)
        .join('');
}

function placeButtons(el, s = S(), html = s.enabled ? buttonsHtml(s) : '') {
    const node = el[0];
    if (!node) return;
    node.querySelectorAll('.pz-btn').forEach(btn => btn.remove());
    if (!html) return;
    node.querySelector(s.btnPlace === 'bar' ? '.mes_buttons' : '.extraMesButtons')?.insertAdjacentHTML('afterbegin', html);
}

export function refreshButtons() {
    const s = S(), html = s.enabled ? buttonsHtml(s) : '';
    if (!s.enabled || s.btns?.tr === false) document.querySelectorAll('#chat .mes.pz-orig-view').forEach(hideOriginal);
    placeButtons($('#message_template .mes'), s, html);
    $('#chat .mes').each((_, e) => placeButtons($(e), s, html));
}

async function reviewReceived(recovery) {
    const root = popupSurface('recover');
    root.innerHTML = `<b>받은 번역 검토 · 무료</b>
        <div>현재 원문과 대조하고 번역을 직접 고칠 수 있어요. 검사와 적용에는 모델을 호출하지 않아요. 뜻과 말투는 직접 확인해 주세요.</div>
        <strong></strong>
        <div class="pz-review-pair">
            <label>현재 원문<textarea readonly rows="9"></textarea></label>
            <label>받은 번역 · 수정 가능<textarea aria-label="이전 응답" rows="9"></textarea></label>
        </div>
        <div role="status"></div>
        <button type="button" class="menu_button pz-wide">형식 다시 검사 · 무료</button>`;
    const [original, draft] = root.querySelectorAll('textarea');
    original.value = recovery.original;
    draft.value = recovery.draft;
    const warning = root.querySelector('strong');
    warning.hidden = !recovery.changed;
    if (recovery.changed) warning.textContent = '요청 후 원문이 바뀌었어요. 변경 전 번역이 지금 내용과 맞는지 확인하세요.';
    const status = root.querySelector('[role=status]');
    const check = () => {
        const result = recovery.check(draft.value);
        status.textContent = result.error || result.message;
        status.classList.toggle('pz-why', !!result.error);
        return !result.error;
    };
    check();
    draft.oninput = () => { status.textContent = '수정됨 · 적용할 때 다시 검사해요.'; };
    root.querySelector('button').onclick = check;
    const yes = ctx().POPUP_RESULT.AFFIRMATIVE;
    const result = await showPanel(ctx(), root, {
        cancelButton: '닫기', altButton: '유료 요청 옵션', okButton: '무료 적용',
        onClosing: ({ result }) => result !== yes || check(),
    });
    if (result === yes) {
        try {
            if (!await recovery.apply(draft.value)) toastr.warning('검토 중 메시지가 바뀌어 적용하지 않았어요.');
        } catch { toastr.error('번역 저장을 확인하지 못했어요.'); }
    }
    return result === 'alt';
}

async function requestFromUI(id, only) {
    const m = ctx().chat[id];
    if (!m || jobs.has(id) || (!only && revealSaved(id))) return;
    if (arrivals.has(id)) return toastr.info('응답이 끝나면 자동으로 번역해요.');
    if (!isOurs(m) && attemptedAuto(id, m)) {
        const source = m.mes, swipe = m.swipe_id ?? 0;
        const recovery = !only && recoveryFor(id, m);
        if (recovery && !await reviewReceived(recovery)) return;
        if (ctx().chat[id] !== m || source !== m.mes || (m.swipe_id ?? 0) !== swipe || jobs.has(id) || isForeign(m) || revealSaved(id)) return;
        const root = popupSurface('confirm');
        root.append('이미 번역을 요청했어요. 다시 요청하면 비용이 발생할 수 있어요.');
        const why = failedBecause(id, source);
        if (why) {
            const note = document.createElement('div');
            note.className = 'pz-why';
            note.textContent = '지난 요청이 적용되지 않은 이유: ' + why;
            root.append(note);
        }
        const reply = only ? '' : rejectedReply(id, source);
        const previous = changedPreview(id, m);
        if (previous || reply) {
            const preview = document.createElement('textarea');
            preview.readOnly = true;
            preview.rows = 9;
            preview.value = previous || reply;
            preview.setAttribute('aria-label', '이전 응답');
            root.append(previous ? ' 변경 전 원문의 번역이에요. 무료로 확인하고 복사할 수 있어요.' : ' 줄 수가 맞지 않아 적용하지 않은 이전 응답이에요. "맞는 줄 적용"을 누르면 짝이 맞는 문단은 이 응답을 그대로 쓰고, 어긋난 줄만 다시 요청해요.', preview);
        }
        const choice = await showPanel(ctx(), root, reply
            ? { okButton: '맞는 줄 적용', altButton: '다시 요청', cancelButton: '취소' }
            : { okButton: '다시 요청', cancelButton: '취소' });
        const reuse = reply && choice === ctx().POPUP_RESULT.AFFIRMATIVE;
        if (!reuse && choice !== (reply ? 'alt' : ctx().POPUP_RESULT.AFFIRMATIVE)) return;
        if (ctx().chat[id] !== m || source !== m.mes || (m.swipe_id ?? 0) !== swipe || jobs.has(id) || isForeign(m) || revealSaved(id)) return;
        trace(reuse ? 'reuse-confirmed' : 'manual-confirmed', id);
        return translateMessage(id, reuse ? { singleAttempt: true, reuse: reply } : { only, singleAttempt: true });
    }
    return translateMessage(id, { only });
}

async function onButton(ev) {
    ev.stopPropagation();
    if (!S().enabled) return;
    const act = this.dataset.pz;
    const id = Number($(this).closest('.mes').attr('mesid'));
    const m = ctx().chat[id];
    if (!m) return;
    closeFloating();
    if (act === 'tr') {
        trace('button', id);
        const needsDisplay = !isOurs(m) || showingSource(mesEl(id)[0], m);
        if (needsDisplay && presentations.has(id)) {
            presentations.get(id).check();
            if (isOurs(m)) {
                if (showingSource(mesEl(id)[0], m)) rerender(id);
                return;
            }
        }
        if (jobs.has(id)) cancelMessage(id);
        else if (showingSource(mesEl(id)[0], m)) rerender(id);
        else if (isOurs(m) || isForeign(m)) toggleOriginal(id);
        else await requestFromUI(id);
    } else if (act === 'redo') {
        if (isForeign(m) && !await confirmPanel('다른 확장이 번역한 메시지예요', 'Prism으로 다시 번역할까요? 기존 번역은 바뀌어요.')) return;
        if (isForeign(m)) dropTranslation(m);
        translateMessage(id, { redo: true });
    } else if (act === 'versions') {
        openVersions(id);
    } else if (act === 'edit') {
        openEditor(id);
    }
}

// Render in the real message container so card extensions can find regex-generated
// code blocks. Keep display_text in storage while switching the visible text.
function hideOriginal(node) {
    if (node?.classList.contains('pz-orig-view')) rerender(Number(node.getAttribute('mesid')));
}

// Some render listeners redraw from display_text after Prism shows the source.
// Keep the original view local to this node. Never swap the stored translation.
const originalViews = new WeakMap();
function watchOriginal(node, text, m, id, html) {
    const source = m.mes;
    let lastRestore = -Infinity;
    const observer = new MutationObserver(() => {
        if (ctx().chat[id] !== m || m.mes !== source || !node.classList.contains('pz-orig-view') || text.querySelector('.edit_textarea')) {
            clearOriginal(node);
            return;
        }
        const preview = text.textContent;
        if (preview === original) return;
        // Match a translated passage before restoring, so card and media
        // extensions are free to replace code blocks with their own UI.
        const key = norm(preview).replace(/\s+/g, '');
        const raw = norm(original).replace(/\s+/g, '');
        const lines = String(m.extra?.display_text || '').split('\n');
        if (!lines.some(line => {
            const t = dialogueKey(plain(withoutNotes(line)));
            return t && !raw.includes(t) && key.includes(t);
        })) return;
        if (performance.now() - lastRestore < 100) return;
        lastRestore = performance.now();
        observer.disconnect();
        text.innerHTML = html;
        observer.observe(text, { childList: true });
    });
    const original = text.textContent;
    originalViews.set(node, observer);
    observer.observe(text, { childList: true });
}

function clearOriginal(node) {
    originalViews.get(node)?.disconnect();
    originalViews.delete(node);
    if (!node?.classList.contains('pz-orig-view')) return;
    node.querySelector('.mes_text')?.classList.remove('pz-source-view');
    node.querySelector('.pz-finish-source')?.remove();
    node.classList.remove('pz-orig-view');
    node.querySelector('.pz-btn-tr')?.setAttribute('aria-pressed', 'false');
}

function toggleOriginal(id) {
    presentations.get(id)?.stop();
    const c = ctx(), m = c.chat[id];
    const node = mesEl(id)[0];
    const text = node?.querySelector('.mes_text');
    if (!text || text.querySelector('.edit_textarea')) return;
    if (node.classList.contains('pz-orig-view')) {
        hideOriginal(node);
        return;
    }
    const source = id === 0 ? (c.substituteParams?.(m.mes, undefined, m.name) ?? m.mes) : m.mes;
    // Pre-expand greeting macros to avoid messageFormatting mutating chat[0].
    const html = c.messageFormatting(source, m.name, m.is_system, m.is_user, id);
    text.innerHTML = html;
    text.classList.add('pz-source-view');
    if (prismOf(m)?.p) {
        const finish = document.createElement('button');
        finish.type = 'button';
        finish.className = 'pz-act pz-finish-source';
        finish.textContent = '전체 번역 요청';
        finish.onclick = ev => {
            ev.stopPropagation();
            if (ctx().chat[id] !== m || jobs.has(id)) return;
            hideOriginal(node);
            translateMessage(id);
        };
        text.after(finish);
    }
    node.classList.add('pz-orig-view');
    watchOriginal(node, text, m, id, html);
    node.querySelector('.pz-btn-tr')?.setAttribute('aria-pressed', 'true');
    announceRendered(id, m);
}

/* ------------------------------------------------------------------ */
/* Paragraph taps                                                      */
/* ------------------------------------------------------------------ */

const BLOCK = /^(P|LI|H[1-6]|BLOCKQUOTE|TD|TH|DT|DD)$/;
const OURS = 'pz-orig pz-acts pz-dialogue-source pz-paren';
const isOurNode = (n) => n.classList && OURS.split(' ').some(c => n.classList.contains(c));
const childIndex = (el) => [...el.parentElement.children].filter(x => !isOurNode(x)).indexOf(el);
const swapped = new WeakMap(); // block -> translated innerHTML (replace mode)

function blockOf(target, root) {
    let b = target;
    while (b && b !== root && !BLOCK.test(b.tagName)) b = b.parentElement;
    return b && b !== root ? b : null;
}

/** The rendered original of a translated block, found by its position in the message. */
export function originalHtml(m, id, block, root) {
    const seg = segmentize(m.mes);
    const hits = slotsOfBlock(m, block, seg);
    // Never guess from a DOM index for our own translation. Plugins insert and
    // hide blocks (status panels, TTS controls, choices) independently of lines.
    if (isOurs(m) && !hits.length) return null;
    const raw = hits.map(k => seg.slots[k].body);
    if (raw.length && raw.every(line => !/[<*_~`\[&]/.test(line))) return raw.map(esc).join('<br>');
    const path = [];
    for (let n = block; n !== root; n = n.parentElement) path.unshift(childIndex(n));
    const ghost = document.createElement('div');
    ghost.innerHTML = ctx().messageFormatting(m.mes, m.name, m.is_system, m.is_user, id);
    let node = ghost;
    for (const i of path) { node = node?.children?.[i]; if (!node) break; }
    if (node && node.tagName !== block.tagName) node = null;

    // The translated page and the original can differ in shape (a card whose markup the
    // model changed, a code block that only one of them has), so the same position may be
    // another paragraph or the whole card. Check the found block against the source lines
    // shown here, and if it does not hold them, take the smallest block that does.
    const want = raw.map(line => norm(plain(line))).filter(Boolean);
    if (!want.length) return node ? node.innerHTML : null;
    const holds = (el) => { const t = norm(el.textContent); return want.every(w => t.includes(w)); };
    if (node && holds(node) && !node.querySelector(BLOCK_SELECTOR)) return node.innerHTML;
    const fits = [...ghost.querySelectorAll(BLOCK_SELECTOR)].filter(holds);
    const best = fits.find(el => !fits.some(o => o !== el && el.contains(o)));
    if (best) return best.innerHTML;
    // No one block of the original holds these lines (a card's script laid the two out
    // differently): show the source lines themselves, as plain text.
    return raw.map(line => esc(plain(line))).join('<br>');
}

const norm = (t) => String(t ?? '').normalize('NFKC').replace(/[\u200b-\u200f\ufeff▶▷⏵]/g, '').replace(/["“”「」『』'‘’*_~`]/g, '').replace(/\s+/g, ' ').trim();

/** Paragraph-like blocks with no block inside them, outside Prism's own parts. */
function leafBlocks(box) {
    const all = box.querySelectorAll(BLOCK_SELECTOR);
    const skip = [...box.querySelectorAll('.pz-orig, .pz-acts, .pz-footnotes')];
    const out = [];
    for (let i = 0; i < all.length; i++) {
        const b = all[i];
        if (i + 1 < all.length && b.contains(all[i + 1])) continue;   // holds another block (document order)
        if (skip.length && skip.some(x => x.contains(b))) continue;
        out.push(b);
    }
    return out;
}

/**
 * The text a reader sees in a block, without Prism's own parts and without note markers
 * and notes (withoutNotes drops them from the stored text too), in either note layout.
 */
function blockText(block) { return norm(blockTextRaw(block)); }

function blockTextRaw(block) {
    let out = '';
    const walk = (n) => {
        for (let c = n.firstChild; c; c = c.nextSibling) {
            if (c.nodeType === 3) { out += c.data; continue; }
            if (c.nodeType !== 1) continue;
            if (c.matches('.pz-paren, .pz-dialogue-source, button, [role="button"], [aria-hidden="true"], .fa-solid, .fa, .mes_button')) continue;
            if (c.tagName === 'BR') { out += ' '; continue; }
            if (c.classList.contains('pz-orig') || c.classList.contains('pz-acts') || c.classList.contains('pz-footnotes')) continue;
            if (c.tagName === 'SUP' || c.tagName === 'SMALL') {
                const t = c.textContent.trim();
                if ((c.tagName === 'SUP' && /^\[\d+\]$/.test(t)) || (c.tagName === 'SMALL' && /^\[\d+\]\s/.test(t))) continue;
            }
            walk(c);
        }
    };
    walk(block);
    return out;
}

/** What a slot looks like on screen: its translation (a) and its source (b), first 60 letters. */
function slotKeys(seg, now, k) {
    return { a: norm(plain(withoutNotes(now[k]))).slice(0, 60), b: norm(plain(seg.slots[k].body)).slice(0, 60) };
}

/** Which slots of the message are shown inside this block. */
export function slotsOfBlock(m, block, seg = segmentize(m.mes), now = currentBodies(m, seg)) {
    const text = node => blockText(node).replace(/\s+/g, '');
    const shown = text(block);
    if (!shown) return [];
    const ranges = [];
    const translated = isOurs(m);
    seg.slots.forEach((slot, k) => {
        // Prefer the displayed translation. A source word such as "I" may
        // otherwise match an unrelated translated sentence.
        const line = translated && !swapped.has(block) ? now[k] : slot.body;
        const key = norm(plain(withoutNotes(line))).replace(/\s+/g, '');
        if (!key) return;
        const start = shown.indexOf(key);
        if (start !== -1) ranges.push({ k, start, end: start + key.length });
    });
    const exact = ranges.filter(r => r.start === 0 && r.end === shown.length);
    if (exact.length === 1) return [exact[0].k];
    if (exact.length > 1) {
        const box = block.closest('.mes_text');
        const copies = box ? leafBlocks(box).filter(el => text(el) === shown) : [];
        const hit = exact[copies.indexOf(block)];
        return copies.length === exact.length && hit ? [hit.k] : [];
    }
    // Multi-line paragraphs may contain several slots, but a substring of
    // another line must never become a second edit or retranslation target.
    ranges.sort((a, b) => a.start - b.start || b.end - a.end);
    const hits = [];
    let end = 0;
    for (const range of ranges) {
        if (range.start < end) continue;
        if (range.start !== end) return [];
        hits.push(range.k);
        end = range.end;
    }
    return end === shown.length ? hits : [];
}

// Match only complete quotation pairs. Leave ambiguous or reformatted passages alone.
function quotes(text) {
    return [...text.matchAll(/"([^"\n]+)"|“([^”\n]+)”|「([^」\n]+)」|『([^』\n]+)』|«([^»\n]+)»/gu)];
}

export function dialoguePairs(slot, translated) {
    if (slot.status || !translated || slot.body === translated) return [];
    if (!/["“「『«]/.test(slot.body)) return [];
    const original = plain(slot.body);
    const source = quotes(original);
    if (!source.length) return [];
    const shown = plain(withoutNotes(translated));
    const target = quotes(shown);
    // A translator can drop both delimiters on a standalone line.
    if (source.length === 1 && !target.length && original === source[0][0]) {
        return [{ source: source[0][0], target: shown }];
    }
    if (source.length !== target.length) return [];
    return source.map((m, i) => ({ source: m[0], target: target[i][0] }));
}

const dialogueKey = text => norm(text).replace(/\s+/g, '');

// ST themes may paint quotation marks with CSS. Read q elements as units,
// then look for literal quotes in the remaining text, ignoring player controls.
function visibleDialogue(block) {
    const hits = [];
    let text = '', nodes = [];
    function flush() {
        for (const match of quotes(text)) {
            const pos = nodes.findLast(n => n.start <= match.index);
            const stop = match.index + match[0].length - 1;
            const end = nodes.findLast(n => n.start <= stop);
            hits.push({ end: end.node, stop: stop - end.start, node: pos.node, offset: match.index - pos.start, key: dialogueKey(match[0]) });
        }
        text = '';
        nodes = [];
    }
    function walk(parent) {
        for (const node of parent.childNodes) {
            if (node.nodeType === 3) {
                nodes.push({ node, start: text.length });
                text += node.data;
            } else if (node.nodeType === 1) {
                if (node.matches('button, [role="button"], .pz-orig, .pz-acts, .pz-footnotes, .pz-dialogue-source, sup, small, [aria-hidden="true"], script, style, pre, code, textarea')) continue;
                if (node.matches('q') && quotes(blockTextRaw(node)).length <= 1) {
                    flush();
                    hits.push({ node, offset: 0, key: dialogueKey(blockText(node)) });
                } else if (node.tagName === 'BR') flush();
                else walk(node);
            }
        }
    }
    walk(block);
    flush();
    return hits;
}

// Replace only the visible delimiters. Keep markup, playback buttons and
// the saved translation intact, including when a paragraph is swapped back.
function marker(value, original = '') {
    const el = document.createElement('span');
    el.className = 'pz-paren';
    el.dataset.original = original;
    el.textContent = value;
    return el;
}

function bracket(hit, anchor) {
    function replace(node, offset, value) {
        const tail = node.splitText(offset);
        tail.splitText(1);
        const el = marker(value, tail.data);
        tail.replaceWith(el);
        return el;
    }
    if (hit.end) {
        const last = hit.end === hit.node ? anchor : hit.end;
        replace(last, hit.stop - (hit.end === hit.node ? hit.offset : 0), ')');
        return replace(anchor, 0, '(');
    }
    if (anchor.matches?.('q')) {
        anchor.classList.add('pz-paired-q');
        const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT);
        let first, last;
        while (walker.nextNode()) {
            const n = walker.currentNode;
            if (!n.data.trim() || n.parentElement.closest('button, [role="button"], sup, small, [aria-hidden="true"]')) continue;
            first ??= n;
            last = n;
        }
        if (first && /^["“「『«]/.test(first.data.trimStart()) && /["”」』»]$/.test(last.data.trimEnd())) {
            replace(last, last.data.trimEnd().length - 1, ')');
            replace(first, first.data.search(/\S/), '(');
        } else {
            anchor.prepend(marker('('));
            anchor.append(marker(')'));
        }
    } else {
        anchor.before(marker('('));
        hit.block.append(marker(')'));
        return anchor.previousSibling;
    }
    return anchor;
}

// Match the translated speech itself, independent of surrounding labels and
// narration. Repeated translations must have the same number of visible copies.
export function showDialogueSources(box, m, enabled, read) {
    if (!box) return;
    if (!enabled) {
        if (!box.querySelector('.pz-dialogue-source, .pz-paren')) return;
        box.querySelectorAll('.pz-dialogue-source').forEach(el => el.remove());
        box.querySelectorAll('.pz-paren').forEach(el => el.replaceWith(el.dataset.original));
        box.querySelectorAll('.pz-paired-q').forEach(el => {
            el.classList.remove('pz-paired-q');
            if (!el.className) el.removeAttribute('class');
        });
        return;
    }
    if (!/["“「『«]/.test(m.mes) || box.querySelector('.pz-dialogue-source')) return;
    const seg = read ? read().seg : segmentize(m.mes);
    const now = read ? read().now : currentBodies(m, seg);
    const groups = new Map();
    for (const [k, slot] of seg.slots.entries()) {
        for (const pair of dialoguePairs(slot, now[k])) {
            const key = dialogueKey(pair.target);
            if (!key) continue;
            if (!groups.has(key)) groups.set(key, { pairs: [], hits: [] });
            groups.get(key).pairs.push(pair);
        }
    }
    if (!groups.size) return;
    const blocks = leafBlocks(box);
    const ordered = [];
    for (const block of blocks.length ? blocks : [box]) {
        if (swapped.has(block) || block.closest('.pz-orig, pre, code, textarea')) continue;
        const single = block.childNodes.length === 1 && block.firstChild.nodeType === 3;
        if (single && !/["“「『«]/.test(block.firstChild.data) && !groups.has(dialogueKey(block.firstChild.data))) continue;
        const hits = visibleDialogue(block);
        if (!hits.length) {
            // No q element or delimiters. Require an exact standalone slot,
            // so a short phrase in narration cannot acquire a dialogue label.
            const key = dialogueKey(blockText(block));
            if (!groups.has(key)) continue;
            const ids = slotsOfBlock(m, block, seg, now);
            if (ids.length !== 1 || !dialoguePairs(seg.slots[ids[0]], now[ids[0]]).length) continue;
            const node = [...block.childNodes].find(n => !n.classList?.contains('pz-dialogue-source'));
            if (node) hits.push({ block, node, offset: 0, key });
        }
        for (const hit of hits) {
            const group = groups.get(hit.key);
            if (!group) continue;
            const index = group.hits.push(hit) - 1;
            ordered.push({ hit, group, index });
        }
    }
    for (const { hit, group, index } of ordered.reverse()) {
        if (group.hits.length !== group.pairs.length) continue;
        const { source, target } = group.pairs[index];
        if (source === target) continue;
        const anchor = hit.offset ? hit.node.splitText(hit.offset) : hit.node;
        if (anchor.previousSibling?.classList?.contains('pz-dialogue-source')) continue;
        const label = document.createElement('span');
        label.className = 'pz-dialogue-source';
        if (/[|｜]\s*$/.test(anchor.previousSibling?.textContent || '')) label.classList.add('pz-after-speaker');
        label.textContent = source;
        // A standalone quotation needs one insertion, not four splits and
        // individual replacements. Keep rich/inline speech on the general path.
        if (hit.end === anchor && !hit.offset && hit.stop === anchor.length - 1) {
            const text = anchor.data;
            anchor.replaceWith(label, marker('(', text[0]), text.slice(1, -1), marker(')', text.at(-1)));
        } else bracket(hit, anchor).before(label);
    }
}

function actsHtml(ours) {
    if (!ours || !S().paraActions) return '';
    return `<div class="pz-acts">
        <button class="pz-act" data-act="redo"><i class="fa-solid fa-repeat"></i> 이 문단 재번역</button>
        <button class="pz-act" data-act="edit"><i class="fa-solid fa-pen-nib"></i> 고치기</button>
    </div>`;
}

let floating = null; // { el, block, id }
export function closeFloating() {
    floating?.el.remove();
    floating = null;
}

function placeFloating(el, block) {
    document.body.appendChild(el);
    const r = block.getBoundingClientRect();
    const w = Math.min(440, window.innerWidth - 16);
    el.style.width = el.classList.contains('pz-chip') ? 'auto' : `${w}px`;
    const h = el.offsetHeight;
    const ew = el.offsetWidth;
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
    const left = Math.min(Math.max(8, r.left), window.innerWidth - ew - 8);
    el.style.top = `${top}px`;
    el.style.left = `${left}px`;
}

function showOriginal(block, root, id, m) {
    const s = S();
    const ours = isOurs(m);
    // toggle off whatever is open on this block
    const inline = [...block.children].find(x => x.classList.contains('pz-orig'));
    if (inline) { inline.remove(); return; }
    if (swapped.has(block)) { block.innerHTML = swapped.get(block); swapped.delete(block); block.classList.remove('pz-swapped'); return; }
    if (floating?.block === block) { closeFloating(); return; }
    closeFloating();

    const html = originalHtml(m, id, block, root);
    const actions = html ? actsHtml(ours) : '';
    const body = html ?? '<i>이 문단의 원문 위치를 찾지 못했어요. 메시지 버튼으로 전체 원문을 볼 수 있어요.</i>';
    if (s.origMode === 'replace' && html) {
        swapped.set(block, block.innerHTML);
        block.innerHTML = html + actions;
        block.classList.add('pz-swapped');
    } else if (s.origMode === 'bubble') {
        const el = document.createElement('div');
        el.className = 'pz-bubble';
        el.innerHTML = `<div class="pz-bubble-label">원문</div><div class="pz-orig-text">${body}</div>${actions}`;
        floating = { el, block, id };
        placeFloating(el, block);
    } else {
        const box = document.createElement('div');
        box.className = 'pz-orig';
        box.innerHTML = `<div class="pz-orig-text">${body}</div>${actions}`;
        block.appendChild(box);
    }
}

function showChip(block, id) {
    if (floating?.block === block) { closeFloating(); return; }
    closeFloating();
    const el = document.createElement('div');
    el.className = 'pz-chip';
    el.innerHTML = `<button class="pz-act" data-act="para"><i class="fa-solid fa-language"></i> 이 문단만 번역</button>
        <button class="pz-act" data-act="all">전체 번역</button>`;
    floating = { el, block, id };
    placeFloating(el, block);
    const mine = floating;
    setTimeout(() => { if (floating === mine) closeFloating(); }, 5000);
}

function runAct(act, id, block) {
    const m = ctx().chat[id];
    if (!m) return;
    const hits = block ? slotsOfBlock(m, block) : [];
    closeFloating();
    if (act === 'all') { void requestFromUI(id); return; }
    if (!hits.length) { toastr.info('이 문단은 번역할 문장을 찾지 못했어요.', 'Prism'); return; }
    if (act === 'para') void requestFromUI(id, hits);
    else if (act === 'redo') translateMessage(id, { only: hits, redo: true });
    else if (act === 'edit') openEditor(id, hits);
}

function onTextTap(ev) {
    const s = S();
    if (!s.enabled) return;
    const t = ev.target;
    // a tap inside our own controls
    const act = t.closest('.pz-act');
    if (act) {
        ev.stopPropagation();
        const blockEl = t.closest('.pz-orig, .pz-swapped')?.closest(BLOCK_SELECTOR) || t.closest('.pz-swapped');
        const id = Number(t.closest('.mes')?.getAttribute('mesid'));
        runAct(act.dataset.act, id, blockEl);
        return;
    }
    // A double or triple click belongs to someone else (selecting a word, another
    // extension's "triple-click to edit"): take back what the first click opened.
    if (ev.detail > 1) {
        const tapped = t.closest('.mes_text') && blockOf(t, t.closest('.mes_text'));
        if (tapped) {
            tapped.querySelectorAll(':scope > .pz-orig').forEach(e => e.remove());
            if (swapped.has(tapped)) { tapped.innerHTML = swapped.get(tapped); swapped.delete(tapped); tapped.classList.remove('pz-swapped'); }
            if (floating?.block === tapped) closeFloating();
        }
        return;
    }
    if (t.closest('.pz-orig')) { t.closest('.pz-orig').remove(); return; }
    if (t.closest('.pz-footnotes')) return;
    if (t.closest('a, button, img, video, audio, input, textarea, select, summary, details, code, pre, .pz-progress, .mes_reasoning_details')) return;
    if (String(window.getSelection?.() || '').length) return; // the user is selecting text
    const mesNode = t.closest('.mes');
    const root = t.closest('.mes_text');
    if (!mesNode || !root || mesNode.classList.contains('pz-orig-view') || root.querySelector('.edit_textarea')) return;
    const id = Number(mesNode.getAttribute('mesid'));
    const m = ctx().chat[id];
    if (!m || m.is_system) return;
    if (!isOurs(m) && presentations.has(id)) {
        presentations.get(id).check();
        if (isOurs(m)) return;
    }
    const block = blockOf(t, root);
    if (!block) return;

    if (isOurs(m) || isForeign(m)) {
        if (s.tapOriginal) showOriginal(block, root, id, m);
    } else if (s.paraTapTranslate && !jobs.has(id)) {
        showChip(block, id);
    }
}
const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, dt, dd';

function onFloatingClick(ev) {
    const act = ev.target.closest('.pz-act');
    if (!floating || !act) return;
    ev.stopPropagation();
    runAct(act.dataset.act, floating.id, floating.block);
}

/* ------------------------------------------------------------------ */
/* Versions: compare & pick the best parts                             */
/* ------------------------------------------------------------------ */

const LETTER = (i) => String.fromCharCode(65 + i);
const nuanceName = (n) => (n ? ['', '완전 직역', '직역 위주', '균형', '의역 위주', '완전 의역'][n] : '골라 합침');
/** Notes shown as plain text in the compare view: "단전[1] … [1] 설명". */
const pretty = (t) => String(t ?? '').replace(/<sup>(\[\d+\])<\/sup>/g, '$1').replace(/<br>\s*<small>/g, '  ').replace(/<\/small>/g, '');
const marked = (base, text) => diffWords(pretty(base), pretty(text)).map(w => (w.changed ? `<mark class="pz-diff">${esc(w.t)}</mark>` : esc(w.t))).join('');

// The chat file is authoritative. Optional line-cache writes must never hold
// up the visible update, the chat save, or the confirmation.
function cacheEdits(from, to, style, seg, bodies, speaker, before) {
    const indices = seg.slots.map((_, k) => k).filter(k => !before || before[k] !== bodies[k]);
    void rememberBodies(from, to, style, indices.map(k => seg.slots[k].body), indices.map(k => bodies[k]), { speaker })
        .catch(() => console.warn('[Prism] 문단 캐시를 갱신하지 못했어요.'));
}

export async function openVersions(id) {
    id = Number(id);
    const c = ctx();
    const m = c.chat[id];
    if (!isOurs(m)) { toastr.info('Prism으로 번역한 메시지에서 쓸 수 있어요.', 'Prism'); return; }

    const source = m.mes;
    const seg = segmentize(source);
    let st = reviewFor(m, seg);
    let adding = false, hideDiff = false, wholeText = S().wholeText;
    const root = popupSurface('versions');
    const countChanges = () => st.chosen.filter((text, k) => text !== st.versions[0]?.b[k]).length;
    const progress = () => {
        const el = root.querySelector?.('.pz-review-progress');
        if (el && st.run) el.textContent = `AI 추천 중 · 요청 ${st.run.done}/${st.run.total} 완료. 닫아도 계속 진행돼요.`;
    };
    const updateCount = () => {
        const el = root.querySelector?.('.pz-change-count');
        if (!el) return;
        const manual = [...st.manual].filter(k => st.ai[k]);
        const agreed = manual.filter(k => st.ai[k] === st.chosen[k]).length;
        const match = manual.length ? `직접 선택한 문단 중 AI와 일치 ${agreed}/${manual.length}개 · ` : '';
        const changed = countChanges();
        el.textContent = match + (changed ? `적용하면 ${changed}개 문단이 바뀌어요.` : '현재 번역과 같아 변경할 문단이 없어요.');
    };

    const candidateMethods = tags => [...new Set(tags.map(tag => tag === 'AI'
        ? 'AI 추천' : methodLabel(st.versions[tag.charCodeAt(0) - 65]?.method)))].join(' · ');
    const candidates = (k) => {
        const list = [];
        const add = (text, tag) => {
            if (!text) return;
            const hit = list.find(x => x.text === text);
            if (hit) hit.tags.push(tag); else list.push({ text, tags: [tag] });
        };
        st.versions.forEach((v, i) => add(v.b[k], LETTER(i)));
        if (st.ai?.[k]) add(st.ai[k], 'AI');
        return list;
    };

    const render = () => {
        const { versions, run, items } = st;
        const busy = adding || run?.running;
        const count = Object.keys(st.ai).length;
        const same = items.filter(it => st.ai[it.k] && st.ai[it.k] === versions[0]?.b[it.k]).length;
        const remaining = items.length - count;
        const prefer = { natural: '자연스러운 쪽', literal: '원문에 가까운 쪽' }[S().mergePrefer] || '추가 기준 없음';
        const action = count && remaining ? '빠진 문단 추천' : count ? '다시 추천' : 'AI 추천';
        const requests = reviewGroups(st).length;
        const diff = seg.slots.filter((_, k) => candidates(k).length > 1).length;
        const legend = versions.map((v, i) => `<button class="pz-pill" data-all="${i}"><b>${LETTER(i)}</b>${esc(v.label)} · ${esc(methodLabel(v.method))} · ${esc(v.style?.name || nuanceName(v.n))}</button>`).join('')
            + (count ? '<button class="pz-pill" data-all="ai"><b>AI</b>추천 전체 선택</button>' : '');
        const opts = [`<option value="">현재 설정 · ${esc(currentStyle().name)}</option>`, ...Object.entries(library(S())).map(([id, r]) =>
            `<option value="${esc(id)}" ${id === st.newNuance ? 'selected' : ''}>${esc(r.name)}</option>`)].join('');
        const rows = seg.slots.map((slot, k) => {
            const cands = candidates(k);
            if (!st.showSame && cands.length < 2 && !st.editing.has(k) && !st.manual.has(k)) return '';
            const chosen = st.chosen[k];
            const custom = !cands.some(x => x.text === chosen);
            const body = st.editing.has(k)
                ? `<textarea class="text_pole pz-edit-area" data-k="${k}" rows="3">${esc(chosen)}</textarea>`
                : cands.map((x, ci) => `<button class="pz-cand ${x.text === chosen ? 'on' : ''}" data-k="${k}" data-text="${esc(x.text)}">
                    <span class="pz-tag${x.tags.includes('AI') ? ' pz-ai-tag' : ''}">${x.tags.join('·')}</span><span class="pz-candidate-method">${esc(candidateMethods(x.tags))}</span><span class="pz-txt">${ci === 0 ? esc(pretty(x.text)) : marked(cands[0].text, x.text)}</span></button>`).join('')
                  + (custom ? `<div class="pz-cand on pz-custom"><span class="pz-tag">수정</span><span class="pz-txt">${esc(pretty(chosen))}</span></div>` : '');
            return `<div class="pz-row">
                <div class="pz-src"><span class="pz-num">${k + 1}</span>${esc(slot.body)}</div>
                <div class="pz-cands">${body}</div>
                <div class="pz-row-foot"><button class="pz-link" data-edit="${k}">${st.editing.has(k) ? '완료' : '직접 고치기'}</button></div>
            </div>`;
        }).join('');
        root.innerHTML = `
            <div class="pz-pop-head"><i class="fa-solid fa-layer-group"></i><div><b>번역본 모아보기</b><small>문단마다 마음에 드는 번역을 누른 뒤 “적용”. <mark class="pz-diff">표시</mark>는 첫 후보와 달라진 곳</small></div></div>
            <button class="menu_button pz-whole-btn" ${busy ? 'disabled' : ''}>선택한 번역 전체 고치기</button>
            <div class="pz-pills">${legend}</div>
            <label class="pz-method">새 번역 방식<select class="text_pole" ${busy ? 'disabled' : ''}>
                <option value="whole" ${wholeText ? 'selected' : ''}>전체 번역</option>
                <option value="numbered" ${wholeText ? '' : 'selected'}>줄 번호 번역 (기존)</option>
            </select></label>
            <div class="pz-toolbar">
                <button class="menu_button pz-ai" ${!requests || busy ? 'disabled' : ''}><i class="fa-solid fa-wand-magic-sparkles"></i> ${run?.running ? '추천 중…' : action}</button>
                <span class="pz-newver"><select class="text_pole pz-nuance" aria-label="새 번역본 스타일">${opts}</select>
                <button class="menu_button pz-add" ${busy ? 'disabled' : ''}><i class="fa-solid fa-plus"></i> 새 번역본</button></span>
            </div>
            <label class="pz-check"><input type="checkbox" class="pz-hide-diff" ${hideDiff ? 'checked' : ''}> 차이 강조 숨기기</label>
            <label class="pz-check"><input type="checkbox" class="pz-same" ${st.showSame ? 'checked' : ''}> 같은 문단도 보기 <small>(다른 문단 ${diff} / 전체 ${seg.slots.length})</small></label>
            <div class="pz-review-note" role="status">
                ${run && !run.running ? `<strong>추천 ${count}/${items.length}개 · 현재 번역과 같음 ${same}개 · 다름 ${count - same}개</strong>
                ${remaining ? '<div>추천을 받지 못한 문단은 기존 선택을 유지했어요.</div>' : ''}` : ''}
                ${adding ? '새 번역본을 만드는 중…' : run?.running ? '<strong class="pz-review-progress"></strong>'
                : requests ? `<div>‘${action}’ 버튼을 누르면 ${remaining || items.length}개 문단에 요청 ${requests}회</div>
                    <div>원문의 뜻과 인물 말투 우선 · 동점 시 ${prefer}</div>`
                : '역주를 제외한 본문이 다른 후보가 있어야 AI가 추천할 수 있어요.'}
                ${requests ? '<div>직접 고른 문단은 유지하고 나머지는 AI 추천을 선택해요. ‘적용’을 눌러야 저장돼요.</div>' : ''}
                <div class="pz-change-count"></div>
            </div>
            <div class="pz-rows">${rows || '<div class="pz-empty">모든 버전이 같아요. 위에서 새 버전을 만들어 비교해 보세요.</div>'}</div>`;
        if (run?.running) progress();
        updateCount();
    };
    const view = { render, progress };
    st.view = view;

    root.addEventListener('click', async (ev) => {
        const t = ev.target.closest('button, input');
        if (!t) return;
        if (t.matches('.pz-hide-diff')) { hideDiff = t.checked; return; }
        if (t.matches('.pz-whole-btn')) {
            const edited = await editTogether(st.chosen);
            if (!edited) return;
            edited.forEach((line, k) => {
                if (line !== st.chosen[k]) st.manual.add(k);
                st.chosen[k] = line;
            });
            st.editing.clear();
            st.showSame = true;
        } else if (t.matches('.pz-cand')) {
            st.chosen[Number(t.dataset.k)] = t.dataset.text;
            st.manual.add(Number(t.dataset.k));
            updateCount();
            const row = t.parentElement;
            row.querySelector('.pz-custom')?.remove();
            row.querySelector('.on')?.classList.remove('on');
            t.classList.add('on');
            return;
        } else if (t.matches('.pz-pill')) {
            seg.slots.forEach((_, k) => {
                const pick = t.dataset.all === 'ai' ? st.ai?.[k] : st.versions[Number(t.dataset.all)]?.b[k];
                if (!pick) return;
                st.chosen[k] = pick;
                if (t.dataset.all === 'ai') st.manual.delete(k);
                else st.manual.add(k);
            });
            updateCount();
            // The highlights compare against A and never depend on selection.
            // Leave the text, scroll position and any active editor in place.
            for (const button of root.querySelectorAll('button.pz-cand')) {
                button.classList.toggle('on', button.dataset.text === st.chosen[Number(button.dataset.k)]);
            }
            for (const custom of root.querySelectorAll('.pz-custom')) {
                if (custom.parentElement.querySelector('button.on')) custom.remove();
            }
            for (const area of root.querySelectorAll('.pz-edit-area')) area.value = st.chosen[Number(area.dataset.k)];
            return;
        } else if (t.matches('[data-edit]')) {
            const k = Number(t.dataset.edit);
            st.manual.add(k);
            if (st.editing.has(k)) { st.chosen[k] = repairEdit(st.editing.get(k), st.chosen[k]); st.editing.delete(k); }
            else st.editing.set(k, st.chosen[k]);
        } else if (t.matches('.pz-same')) st.showSame = t.checked;
        else if (t.matches('.pz-ai')) {
            if (!adding) await recommend(id, m, st);
            return;
        } else if (t.matches('.pz-add')) {
            if ((Number(S().keepVersions) || 1) < 2) { toastr.warning('저장 설정의 “보관할 번역본 수”를 2 이상으로 올려 주세요.', 'Prism'); return; }
            if (st.run?.running || adding) return;
            adding = true; render();
            await translateMessage(id, { redo: true, wholeText, nuance: st.newNuance || undefined });
            adding = false;
            if (ctx().chat[id] !== m || m.mes !== source || st.view !== view) return;
            if (!reviewMatches(m, st)) {
                const next = reviewFor(m, seg);
                Object.assign(next, { chosen: st.chosen, manual: st.manual, editing: st.editing, showSame: st.showSame, newNuance: st.newNuance, view });
                st.view = null;
                st = next;
            }
        } else return;
        render();
    });
    root.addEventListener('input', (ev) => {
        if (ev.target.matches('.pz-edit-area')) {
            st.chosen[Number(ev.target.dataset.k)] = ev.target.value;
            updateCount();
        }
    });
    root.addEventListener('change', (ev) => {
        if (ev.target.matches('.pz-nuance')) st.newNuance = ev.target.value;
        if (ev.target.matches('.pz-method select')) wholeText = ev.target.value === 'whole';
    });

    render();
    let closing;
    const res = await showPanel(c, root, {
        okButton: '적용', cancelButton: '닫기',
        onClosing: popup => {
            if (popup?.result === c.POPUP_RESULT.AFFIRMATIVE && (st.run?.running || adding)) {
                toastr.info('작업이 끝나면 적용할 수 있어요. 지금 닫아도 요청은 계속돼요.', 'Prism');
                return false;
            }
            closing = performance.now();
            return true;
        },
    });
    if (st.view === view) st.view = null;
    if (res !== c.POPUP_RESULT.AFFIRMATIVE || st.run?.running || adding) return;
    const closed = performance.now();
    for (const [k, before] of st.editing) st.chosen[k] = repairEdit(before, st.chosen[k]);

    const msg = ctx().chat[id];
    if (msg !== m || !isOurs(msg) || !reviewMatches(msg, st)) { toastr.warning('그 사이 메시지가 바뀌어서 적용하지 않았어요.', 'Prism'); return; }
    const final = assemble(seg, st.chosen);
    const s = S();
    const p = prismOf(msg);
    if (final === msg.extra.display_text && !(s.clearAltOnMerge && p.alt?.length)) {
        toastr.info('이미 같은 번역이 적용돼 있어요.', 'Prism');
        return;
    }
    const changed = countChanges();
    const picked = st.versions.find(v => v.t === final);
    storeTranslation(msg, final, { n: picked?.n || 0, style: picked?.style, method: picked ? picked.method : 'merged', keepPrev: !s.clearAltOnMerge });
    if (s.clearAltOnMerge) delete msg.extra.prism.alt;
    const assembled = performance.now();
    rerender(id);
    const rendered = performance.now();
    const saved = c.saveChat();
    if (s.cacheOn) cacheEdits(storyLangOf(source), s.viewLang, currentStyle(), seg, st.chosen, msg.name);
    await saved;
    const savedAt = performance.now();
    // Include the next turn: the rendered event can run other extensions even
    // after saveChat resolves. Log durations only, never the chat contents.
    setTimeout(() => {
        const now = performance.now();
        if (now - (closing ?? closed) > 1000) {
            console.warn('[Prism] 번역본 적용 소요 시간(ms)', {
                '창 닫기': Math.round(closed - (closing ?? closed)), '합치기': Math.round(assembled - closed),
                '채팅 표시': Math.round(rendered - assembled), '저장 대기': Math.round(savedAt - rendered),
                '저장 후 응답 대기': Math.round(now - savedAt),
            });
        }
    }, 0);
    toastr.success(changed ? `${changed}개 문단을 바꿔 저장했어요.` : '본문은 그대로 두고 이전 번역본을 정리했어요.', 'Prism');
}

/* ------------------------------------------------------------------ */
/* Manual editor                                                       */
/* ------------------------------------------------------------------ */

function editableHtml(body) {
    return tokenize(body).map(p => (p.token
        ? `<span class="pz-tok" contenteditable="false" data-tok="${esc(p.token)}">${esc(p.token)}</span>`
        : esc(p.text))).join('');
}

function readEditable(el) {
    let out = '';
    el.childNodes.forEach(n => {
        if (n.nodeType === Node.TEXT_NODE) out += n.textContent;
        else if (n.classList?.contains('pz-tok')) out += n.dataset.tok;
        else out += ` ${readEditable(n)} `;
    });
    return out;
}

// Preserve the line mapping used by comparison and paragraph taps.
async function editTogether(bodies) {
    const c = ctx(), root = popupSurface('whole');
    const parts = bodies.map(toMarked);
    root.innerHTML = `<b>번역문 한 번에 고치기</b>
        <small>문단은 빈 줄로 나눠요. 문단 수와 순서, 태그·역주 표시를 유지해 주세요.</small>
        <div class="pz-replace"><input class="text_pole" placeholder="찾을 말" aria-label="찾을 말"><input class="text_pole" placeholder="바꿀 말" aria-label="바꿀 말"><button type="button" class="menu_button">모두 바꾸기</button></div>
        <textarea class="text_pole pz-whole-text" aria-label="번역문 전체"></textarea>
        <small role="status"></small>`;
    const area = root.querySelector('textarea'), info = root.querySelector('[role=status]');
    area.value = parts.map(p => p.text).join('\n\n');
    root.querySelector('button').onclick = () => {
        const [find, replacement] = root.querySelectorAll('input');
        if (!find.value) return;
        const chunks = area.value.split(find.value);
        area.value = chunks.join(replacement.value);
        info.textContent = `${chunks.length - 1}곳을 바꿨어요.`;
    };
    let after;
    const result = await showPanel(c, root, {
        okButton: '완료', cancelButton: '취소',
        onClosing: popup => {
            if (popup.result !== c.POPUP_RESULT.AFFIRMATIVE) return true;
            const rows = area.value.trim().split(/\n[ \t]*\n+/);
            if (rows.length !== bodies.length) {
                info.textContent = `문단이 ${rows.length}개예요. 원래 ${bodies.length}개에 맞춰 빈 줄을 확인해 주세요.`;
                return false;
            }
            after = [];
            const markers = t => JSON.stringify(t.match(/<[^>]+>|\{\{[^{}]*\}\}|\[\^\d+\]/g) || []);
            for (const [i, raw] of rows.entries()) {
                const line = raw.replace(/\s*\n\s*/g, ' ').trim();
                const { text, notes } = parts[i];
                if (!line || markers(text) !== markers(line)) {
                    info.textContent = `${i + 1}번째 문단의 내용과 태그·역주 표시를 확인해 주세요.`;
                    return false;
                }
                const fixed = repairEdit(text, line);
                after.push(line === text ? bodies[i] : notes.size ? attachNotes(fixed, notes) : fixed);
            }
            return true;
        },
    });
    return result === c.POPUP_RESULT.AFFIRMATIVE ? after : null;
}

export async function openEditor(id, focus = null) {
    id = Number(id);
    const c = ctx();
    const m = c.chat[id];
    if (!isOurs(m)) { toastr.info('Prism으로 번역한 메시지에서 고칠 수 있어요.', 'Prism'); return; }
    const seg = segmentize(m.mes);
    const before = currentBodies(m, seg);
    const source = m.mes, displayed = m.extra.display_text;
    const show = new Set(focus?.length ? focus : seg.slots.map((_, k) => k));

    const root = popupSurface('editor');
    const rows = () => seg.slots.map((slot, k) => !show.has(k) ? '' : `
        <div class="pz-row">
            <div class="pz-src"><span class="pz-num">${k + 1}</span>${esc(slot.body)}</div>
            <div class="pz-ed text_pole" contenteditable="true" data-k="${k}">${editableHtml(before[k])}</div>
        </div>`).join('');
    root.innerHTML = `
        <div class="pz-pop-head"><i class="fa-solid fa-pen-nib"></i><div><b>번역 손수정 · ${esc(methodLabel(prismOf(m).method))}</b><small>회색 칩은 HTML 태그·매크로라 지워도 저장할 때 제자리로 돌아와요. 짝이 깨진 *·** 같은 기호도 자동으로 닫아요.</small></div></div>
        <button class="menu_button pz-whole-btn">번역문 전체 고치기 · 모두 바꾸기</button>
        ${focus?.length && focus.length < seg.slots.length ? '<button class="pz-link pz-show-all">모든 문단 보기</button>' : ''}
        <div class="pz-rows">${rows()}</div>`;
    root.addEventListener('click', async (ev) => {
        const whole = ev.target.closest('.pz-whole-btn');
        if (!whole && !ev.target.closest('.pz-show-all')) return;
        const edits = collect();
        if (whole) {
            const result = await editTogether(before.map((line, k) => edits.get(k) ?? line));
            if (!result) return;
            result.forEach((line, k) => edits.set(k, line));
        }
        seg.slots.forEach((_, k) => show.add(k));
        root.querySelector('.pz-rows').innerHTML = rows();
        for (const [k, v] of edits) { const el = root.querySelector(`.pz-ed[data-k="${k}"]`); if (el) el.innerHTML = editableHtml(v); }
        root.querySelector('.pz-show-all')?.remove();
    });
    root.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.matches('.pz-ed')) ev.preventDefault(); });
    root.addEventListener('paste', (ev) => {
        if (!ev.target.closest('.pz-ed')) return;
        ev.preventDefault();
        const text = (ev.clipboardData || window.clipboardData).getData('text').replace(/\s*\n+\s*/g, ' ');
        document.execCommand('insertText', false, text);
    });
    const collect = () => new Map([...root.querySelectorAll('.pz-ed')].map(el => [Number(el.dataset.k), readEditable(el)]));

    const res = await showPanel(c, root, { okButton: '저장', cancelButton: '취소' });
    if (res !== c.POPUP_RESULT.AFFIRMATIVE) return;
    const msg = c.chat[id];
    if (ctx().chat[id] !== m || !isOurs(msg) || msg.mes !== source || msg.extra.display_text !== displayed) { toastr.warning('그 사이 메시지가 바뀌어서 저장하지 않았어요.', 'Prism'); return; }
    const after = before.slice();
    let changed = 0;
    for (const [k, raw] of collect()) {
        const fixed = repairEdit(before[k], raw);
        if (fixed && fixed !== before[k]) { after[k] = fixed; changed++; }
    }
    if (!changed) return;
    const s = S();
    const from = storyLangOf(msg.mes);
    storeTranslation(msg, assemble(seg, after), { n: prismOf(msg).n, style: prismOf(msg).style, method: prismOf(msg).method, kind: 'edited', keepPrev: true, partial: !!prismOf(msg).p });
    learnEdits(seg, before, after, from, s.viewLang);
    rerender(id);
    const saved = c.saveChat();
    if (s.cacheOn) cacheEdits(from, s.viewLang, prismOf(msg).style || prismOf(msg).n, seg, after, msg.name, before);
    await saved;
    toastr.success(`${changed}개 문단을 고쳤어요.`, 'Prism');
}

/** Keep the lines fixed by hand as examples of the wording the reader wants (말투·용어집 → 예시). */
const EXAMPLES_MAX = 200;
function learnEdits(seg, before, after, from, to) {
    if (S().learnEdits === false) return;
    const b = getBook(true);
    if (!b) return;
    let n = 0;
    seg.slots.forEach((slot, k) => {
        if (after[k] === before[k]) return;
        const src = String(slot.body).trim(), dst = withoutNotes(after[k]).trim();
        if (!src || !dst || dst === src) return;
        // One example per source line: a later fix of the same line replaces the earlier one.
        b.examples = b.examples.filter(e => e.src !== src);
        b.examples.unshift({ src, dst, from, to, at: Date.now() });
        n++;
    });
    if (!n) return;
    b.examples = b.examples.slice(0, EXAMPLES_MAX);
    hooks.onBookChanged?.();
    save();
}

/* ------------------------------------------------------------------ */
/* Input box translation                                               */
/* ------------------------------------------------------------------ */

let inputMemo = null;
export async function translateInput() {
    const s = S();
    const box = document.getElementById('send_textarea');
    const btn = $('#pz_input_btn');
    if (!box || btn.hasClass('fa-spin')) return;
    const text = box.value;
    if (inputMemo && text === inputMemo.after) {
        box.value = inputMemo.before; inputMemo = null;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        toastr.info('번역 전 문장으로 되돌렸어요.', 'Prism');
        return;
    }
    if (!text.trim()) return;
    // Under 자동 감지, write in the language of the latest reply.
    const last = s.storyLang === 'Auto' ? [...ctx().chat].reverse().find(m => !m.is_user && !m.is_system && String(m.mes || '').trim()) : null;
    const seen = last ? storyLangOf(last.mes) : 'Auto';
    const to = s.storyLang !== 'Auto' ? s.storyLang : (seen !== 'Auto' ? seen : 'English');
    btn.addClass('fa-spin');
    try {
        const res = await translateSlots(text, { from: s.viewLang, to, nuance: 3, speaker: ctx().name1, notes: false });
        if (!res.out.some(Boolean)) { toastr.info('이미 이야기 언어로 쓰여 있어요.', 'Prism'); return; }
        const out = assemble(res.seg, res.out);
        box.value = out;
        inputMemo = { before: text, after: out };
        box.dispatchEvent(new Event('input', { bubbles: true }));
    } catch (e) {
        toastr.error(String(e.message || e), 'Prism 입력 번역 실패');
    } finally {
        btn.removeClass('fa-spin');
    }
}

let bulk = null; // { ids, stopped } while "translate all" runs

/** Translate every untranslated message on screen. Called again while running, it stops them all. */
export async function translateChat(range = null) {
    if (bulk) {
        if (range) return toastr.info('진행 중인 전체 번역을 먼저 멈춰 주세요.', 'Prism');
        bulk.stopped = true;
        for (const i of bulk.ids) cancelMessage(i);
        toastr.info('전체 번역을 멈췄어요.', 'Prism');
        return;
    }
    const c = ctx();
    const s = S();
    const ids = c.chat.map((_, i) => i).filter(i => {
        const m = c.chat[i];
        return !m.is_system && (s.translateUser || !m.is_user) && !jobs.has(i)
            && (range ? i >= range.first && i <= range.last && !isForeign(m)
                : !m.extra?.display_text && !attemptedAuto(i, m) && mesEl(i).length);
    });
    if (!ids.length) { toastr.info('번역할 메시지가 없어요.', 'Prism'); return; }
    const run = bulk = { ids, stopped: false };
    $('#pz_chat_all').addClass('pz-running');
    toastr.info(`${ids.length}개 메시지를 번역할게요. 버튼을 한 번 더 누르면 멈춰요.`, 'Prism');
    try {
        const done = await Promise.all(ids.map(i => translateMessage(i, { quiet: true, redo: !!range })));
        if (!run.stopped) toastr.success(`${ids.length}개 중 ${done.filter(Boolean).length}개를 번역했어요.`, 'Prism');
    } finally {
        bulk = null;
        $('#pz_chat_all').removeClass('pz-running');
    }
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

function wantsAuto(m, type) {
    const s = S();
    if (!s.enabled || !autoOn() || !m || m.is_system) return false;
    if (m.is_user && !s.translateUser) return false;
    if (type === 'first_message' && !s.autoGreeting) return false;
    return true;
}

// A render alone never authorizes translation. Track fresh arrivals by chat and
// index because other extensions can replace the message before it is drawn.
const arrivals = new Map();
// Automatic runs started from GENERATION_ENDED alone: their text may still be provisional.
const earlyJobs = new Map();
// GENERATION_ENDED can come well before MESSAGE_RECEIVED (1.0 s and 1.8 s seen, longer for long
// replies), and the text in between is not final. Wait this long for the real receipt.
const FALLBACK_WAIT = 8000;
let newGreeting = false;
let generation = null;
const chatKey = () => ctx().chatId ?? ctx().getCurrentChatId?.() ?? ctx().chat;

export function resetAutoQueue() {
    for (const view of presentations.values()) view.stop();
    for (const arrival of arrivals.values()) clearTimeout(arrival.timer);
    arrivals.clear();
    earlyJobs.clear();
    generation = null;
    newGreeting = false;
}

function generationStarted(type, options, dryRun) {
    if (dryRun || ['quiet', 'impersonate'].includes(type)) return;
    const chat = ctx().chat;
    generation = { key: chatKey(), length: chat.length, last: chat.at(-1)?.mes, type, received: false };
}

function generationEnded() {
    const run = generation;
    generation = null;
    if (!run || run.received || run.key !== chatKey()) return;
    const chat = ctx().chat, m = chat.at(-1);
    if (!m || m.is_user || m.is_system || chat.length < run.length) return;
    if (chat.length === run.length && m.mes === run.last) return;
    // Streaming can end just before MESSAGE_RECEIVED, or omit it entirely.
    received(chat.length - 1, run.type, true);
}

function received(id, type, fallback = false) {
    id = Number(id);
    const m = ctx().chat[id];
    if (!m) return;
    trace(fallback === true ? 'generation-fallback' : 'received', id);
    const greeting = newGreeting;
    newGreeting = false;
    if (type === 'first_message' && !greeting) return;
    if (generation && !m.is_user && !m.is_system) generation.received = true;
    clearTimeout(arrivals.get(id)?.timer);
    arrivals.delete(id);
    if (!fallback) supersedeEarly(id, m);
    if (!wantsAuto(m, type) && !isStale(m)) { trace('auto-disabled-or-excluded', id); return; }
    const arrival = { key: chatKey(), type, user: !!m.is_user, fallback: fallback === true };
    arrivals.set(id, arrival);
    // Some hosts render first, or skip a second render after streaming.
    settleArrival(id, type);
}

function settleArrival(id, type) {
    const arrival = arrivals.get(id);
    if (!arrival) return;
    clearTimeout(arrival.timer);
    const source = ctx().chat[id]?.mes;
    arrival.timer = setTimeout(() => {
        if (arrivals.get(id) !== arrival) return;
        if (ctx().chat[id]?.mes !== source) {
            trace('settling-change', id);
            return settleArrival(id, type);
        }
        consumeArrival(id, type);
    }, arrival.user ? 200 : arrival.fallback ? FALLBACK_WAIT : 1500);
}

// The real receipt arrived while a run started from the provisional text is still going.
// That run can only end as "source changed", so replace it instead of blocking the final text.
function supersedeEarly(id, m) {
    const early = earlyJobs.get(id);
    earlyJobs.delete(id);
    if (!early || early.source === m.mes || isOurs(m)) return;
    if (samePassage(segmentize(early.source), segmentize(m.mes))) return;
    trace('early-superseded', id);
    if (jobs.get(id) === early) cancelMessage(id, 'superseded');
    releaseAttempt(id);                              // also after the early run failed on its own
}

function onRendered(id, type) {
    id = Number(id);
    if (arrivals.has(id) || presentations.has(id)) trace('render-event', id);
    presentations.get(id)?.check();
    const chat = ctx().chat;
    if (id === chat.length - 1 && S().enabled && showingSource(mesEl(id)[0], chat[id])) {
        ctx().updateMessageBlock(id, chat[id]);
    }
    const history = !arrivals.has(id) && id < chat.length - 1 && isOurs(chat[id]);
    const observer = history && historyObserver(document.getElementById?.('chat'));
    if (observer) {
        const node = mesEl(id)[0];
        if (node) observer.observe(node);
    } else decorate(id);
    settleArrival(id, type);
}

function consumeArrival(id, type) {
    const arrival = arrivals.get(id);
    if (!arrival) return;
    arrivals.delete(id);
    clearTimeout(arrival.timer);
    const m = ctx().chat[id];
    if (!m || arrival.key !== chatKey() || arrival.user !== !!m.is_user || m.is_system) return;
    type = arrival.type ?? type;
    presentations.get(id)?.check();
    if (jobs.get(id)?.source === m.mes) return;     // duplicate render while the first request is in flight
    if (isOurs(m) || isForeign(m)) return;          // never touch an existing translation
    if (isStale(m)) {                                // Prism's translation of an older text
        if (!m.extra.display_text) { delete m.extra.prism; }
        else {
            // Never leave an old translation on screen next to a changed source (e.g. after "continue").
            if (editRetranslate(m)) translateMessage(id, { quiet: true, automatic: true });
            else { dropTranslation(m); rerender(id); }
            return;
        }
    }
    if (!wantsAuto(m, type)) return;
    translateMessage(id, { quiet: true, automatic: true });
    if (arrival.fallback && jobs.has(id)) earlyJobs.set(id, jobs.get(id));
}

function onUpdated(id) {
    id = Number(id);
    const m = ctx().chat[id];
    if (!m) return;
    presentations.get(id)?.check();
    if (arrivals.has(id)) settleArrival(id);
    const job = jobs.get(id);
    if (job && job.source !== m.mes) {               // edited while its translation was running
        if (isStale(m)) { dropTranslation(m); decorate(id); }
        if (samePassage(segmentize(job.source), segmentize(m.mes))) return;
        trace('source-changed-during-request', id);
        if (attemptedAuto(id, m)) return; // Let a paid response reach the preview.

        cancelMessage(id);
        if (editRetranslate(m)) translateMessage(id, { quiet: true, automatic: true });
        return;
    }
    if (isOurs(m)) {
        const node = mesEl(id)[0];
        const box = node?.querySelector('.mes_text');
        if (box && !node.classList.contains('pz-orig-view') && decorations.get(box)?.first !== box.firstChild) rerender(id);
        return;
    }
    clearOriginal(mesEl(id)[0]);
    if (!isStale(m)) { decorate(id); return; }      // untranslated, or another extension's
    dropTranslation(m);
    decorate(id); // MESSAGE_UPDATED follows the host rendering the edited source.
    if (editRetranslate(m)) translateMessage(id, { quiet: true, automatic: true });
}

export function registerChat() {
    const { eventSource, event_types: E } = ctx();
    placeButtons($('#message_template .mes'));
    $('#chat')
        .on('click', '.pz-btn', onButton)
        .on('click', '.mes_edit', function () { hideOriginal(this.closest('.mes')); })
        .on('click', '.mes_text', onTextTap)
        .on('scroll', closeFloating);
    $(document).on('click', '.pz-bubble, .pz-chip', onFloatingClick);
    document.addEventListener('pointerdown', (ev) => {
        if (floating && !floating.el.contains(ev.target) && !floating.block.contains(ev.target)) closeFloating();
    }, true);
    window.addEventListener('resize', closeFloating);

    if (E.CHAT_CREATED) eventSource.on(E.CHAT_CREATED, () => { newGreeting = true; });
    if (E.GENERATION_STARTED) eventSource.on(E.GENERATION_STARTED, generationStarted);
    if (E.GENERATION_ENDED) eventSource.on(E.GENERATION_ENDED, generationEnded);
    if (E.MESSAGE_DELETED) eventSource.on(E.MESSAGE_DELETED, () => { resetAutoQueue(); clearAttempts(); });
    if (E.MESSAGE_RECEIVED) eventSource.on(E.MESSAGE_RECEIVED, received);
    if (E.MESSAGE_SENT) eventSource.on(E.MESSAGE_SENT, id => received(id, 'user'));
    eventSource.on(E.CHARACTER_MESSAGE_RENDERED, onRendered);
    eventSource.on(E.USER_MESSAGE_RENDERED, (id) => onRendered(id, 'user'));
    eventSource.on(E.MESSAGE_UPDATED, onUpdated);
    eventSource.on(E.MESSAGE_SWIPED, (id) => {
        presentations.get(Number(id))?.stop();
        clearOriginal(mesEl(Number(id))[0]);
        setTimeout(() => decorate(Number(id)), 0);
    });
    eventSource.on(E.MORE_MESSAGES_LOADED, () => decorateAll());
    eventSource.on(E.CHAT_CHANGED, () => {
        stopDrawing();
        document.querySelectorAll('#chat .mes.pz-orig-view').forEach(clearOriginal);
        resetAutoQueue();
        clearAttempts();
        cancelAll('chat-changed');
        closeFloating();
        const run = drawRun;
        const draw = () => { if (run === drawRun) decorateAll(); };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(draw);
        else setTimeout(draw, 0);
    });
    decorateAll();
}

export function registerCommands() {
    const c = ctx();
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } = c;
    if (!SlashCommandParser || !SlashCommand) return;
    const idArg = [SlashCommandArgument.fromProps({ description: '메시지 번호 (생략하면 마지막 메시지)', typeList: [ARGUMENT_TYPE.NUMBER], isRequired: false })];
    const pick = (v) => { const n = Number(v); return Number.isInteger(n) && String(v).trim() !== '' ? n : ctx().chat.length - 1; };
    const add = (name, help, fn, args = idArg) => SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name, callback: async (_a, v) => { await fn(pick(v)); return ''; }, unnamedArgumentList: args, helpString: help,
    }));
    add('prism', 'Prism: 메시지를 번역해요. 예) /prism 12', (i) => requestFromUI(i));
    add('prism-redo', 'Prism: 새 버전으로 재번역해요.', (i) => translateMessage(i, { redo: true }));
    add('prism-versions', 'Prism: 번역본을 모아 보고 좋은 부분을 골라요.', (i) => openVersions(i));
    add('prism-edit', 'Prism: 번역을 손수정해요.', (i) => openEditor(i));
    add('prism-chat', 'Prism: 화면의 번역 안 된 메시지를 모두 번역해요.', () => translateChat(), []);
    const autoArg = [SlashCommandArgument.fromProps({ description: 'on / off / default', typeList: [ARGUMENT_TYPE.STRING], isRequired: false })];
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'prism-auto',
        helpString: 'Prism: 이 채팅방의 자동 번역을 켜거나(on) 끄거나(off) 기본 설정을 따르게(default) 해요. 값 없이 쓰면 지금 상태를 알려 줘요.',
        unnamedArgumentList: autoArg,
        callback: (_a, v) => {
            const w = String(v ?? '').trim().toLowerCase();
            if (w) {
                if (!inChat()) { toastr.info('채팅방을 연 뒤에 쓸 수 있어요.', 'Prism'); return ''; }
                setChatAuto(w === 'on' ? true : w === 'off' ? false : null);
                hooks.onChatAuto?.();
            }
            const own = chatAuto();
            toastr.info(`이 채팅방: ${autoOn() ? '자동 번역' : '자동 번역 안 함'}${own === null ? ' (기본 설정)' : ''}`, 'Prism');
            return '';
        },
    }));
}
