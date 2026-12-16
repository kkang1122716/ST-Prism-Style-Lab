import { confirmPanel } from './surface.js';
import { activeChoice, ctx, esc, inChat, S, save } from './core.js';
import { slots, selectedId, library, options, resolveStyle, packStyle, importStyle, fidelity } from '../lib/styles.js';

const uid = () => 'custom_' + crypto.getRandomValues(new Uint32Array(3)).join('_');
const button = (action, label) => `<button type="button" data-action="${action}">${label}</button>`;
const selected = (a, b) => a === b ? ' selected' : '';

export function renderStyles(onChange, expanded = false, editor = null) {
    const root = document.getElementById('pz_styles');
    if (!root) return;
    const s = S(), c = ctx(), md = c.chatMetadata;
    const pinned = md?.prism_lab_style != null;
    const choice = activeChoice(), recipes = library(s);
    const draft = typeof choice === 'object';
    let recipe = draft ? choice : recipes[choice];
    const pick = slot => selectedId(s, recipe, slot);
    const groups = Object.entries(slots).map(([slot, [title]]) => {
        const chips = Object.entries(options(s, slot)).map(([id, [label, prompt]]) =>
            `<button type="button" data-slot="${slot}" data-id="${esc(id)}" aria-pressed="${id === pick(slot)}" title="${esc(prompt)}">${esc(label)}</button>`).join('');
        return `<div class="pz-style-group"><b>${title}</b><div>${chips}
            <button type="button" data-edit-slot="${slot}">선택 편집</button>
            <button type="button" data-add-slot="${slot}">＋ 추가</button></div>
            ${editor?.slot === slot ? editForm(slot, editor.id) : ''}</div>`;
    }).join('');

    function editForm(slot, id) {
        const [label, prompt] = id ? options(s, slot)[id] : ['', ''];
        const builtin = Object.hasOwn(slots[slot][1], id);
        return `<div class="pz-style-editor">
            <small>수정하면 이 키워드를 쓰는 모든 스타일에 적용돼요.</small>
            <input class="text_pole" data-field="label" maxlength="32" placeholder="키워드 이름" value="${esc(label)}">
            <textarea class="text_pole" data-field="instruction" rows="4" maxlength="2000" placeholder="번역 지시">${esc(prompt)}</textarea>
            ${button('apply', '저장')} ${id ? button('clone', '복제하여 추가') : ''}
            ${builtin ? button('restore', '기본값 복원') : id ? button('remove', '삭제') : ''}
            ${button('cancel', '취소')}</div>`;
    }

    root.innerHTML = `<label class="pz-field"><span>번역 스타일</span>
        <select class="text_pole" data-field="preset">
        ${draft ? '<option selected disabled>사용자 설정</option>' : ''}
        ${Object.entries(recipes).map(([id, r]) => `<option value="${esc(id)}"${selected(id, choice)}>${esc(r.name)}</option>`).join('')}
        </select></label>
        <div class="pz-note">${Object.keys(slots).map(slot => esc((options(s, slot)[pick(slot)] || options(s, slot).base)[0])).join(' · ')}</div>
        ${inChat() && md ? `<label><input type="checkbox" data-field="pin" ${pinned ? 'checked' : ''}> 이 채팅에만 지정</label>` : ''}
        <details ${expanded ? 'open' : ''}><summary>세부 조정 · 키워드 편집</summary>
        <small>각 항목에서 하나씩 골라요. 원문과 인물의 말투를 우선하며, 선택은 즉시 적용돼요.</small>
        ${groups}
        ${pick('expression') === 'literal' && ['short','flexible'].includes(pick('rhythm')) ? '<div class="pz-note warn">원문 밀착과 호흡 변경이 충돌할 수 있어요. 원문 유지를 권해요.</div>' : ''}
        <label>추가 요청<textarea class="text_pole" data-field="note" maxlength="1500" rows="2" placeholder="이 스타일에만 적용할 요청">${esc(recipe.note || '')}</textarea></label>
        <details><summary>스타일 지시 미리보기</summary><pre></pre></details>
        <input class="text_pole" data-field="name" maxlength="48" placeholder="저장할 스타일 이름" value="${draft ? '' : esc(recipe.name)}">
        ${button('save', '스타일 저장')} ${button('reset', '기본 선택')}
        ${s.recipes[choice] ? button('delete', '스타일 삭제') : ''}
        ${button('export', 'JSON 내보내기')} ${button('import', '가져오기')}
        <input type="file" hidden accept=".json" data-field="file">
        <small>파일에는 선택한 키워드의 지시문과 추가 요청이 포함돼요.</small>
        </details>`;
    const field = key => root.querySelector('[data-field="' + key + '"]');
    const preview = r => { root.querySelector('pre').textContent = resolveStyle(s, r).text + '\n\n' + fidelity; };
    preview(recipe);
    const redraw = edit => renderStyles(onChange, root.querySelector('details').open, edit);
    function persist(value) {
        if (pinned) {
            md.prism_lab_style = value;
            (c.saveMetadataDebounced || c.saveMetadata)?.();
        } else s.styleChoice = value;
        save();
        onChange();
    }
    function select(value) {
        persist(value);
        redraw();
    }
    const custom = changes => ({ ...recipe, name: '사용자 설정', ...changes });
    function choose(slot, id) {
        select(custom({ picks: { ...recipe.picks, [slot]: id } }));
    }
    field('preset').onchange = e => select(e.target.value);
    if (field('pin')) field('pin').onchange = e => {
        if (e.target.checked) md.prism_lab_style = structuredClone(choice);
        else delete md.prism_lab_style;
        (c.saveMetadataDebounced || c.saveMetadata)?.();
        onChange();
        redraw();
    };
    field('note').oninput = e => {
        const r = custom({ note: e.target.value });
        recipe = r; // keep editing without replacing the focused control
        persist(r);
        preview(r);
        const menu = field('preset');
        if (!menu.options[0].disabled) {
            const option = new Option('사용자 설정', '', true, true);
            option.disabled = true;
            menu.add(option, 0);
            menu.selectedIndex = 0;
        }
    };
    field('file').onchange = async e => {
        const file = e.target.files[0];
        if (!file) return;
        try {
            if (file.size > 100000) throw Error('100KB 이하의 스타일 파일을 선택하세요.');
            const data = JSON.parse(await file.text());
            if (!e.target.isConnected) return;
            const id = uid();
            importStyle(s, data, id);
            select(id);
        } catch (err) { toastr.error(String(err.message)); e.target.value = ''; }
    };
    root.onclick = async e => {
        const btn = e.target.closest('button');
        if (!btn) return;
        const { slot, id, editSlot, addSlot, action } = btn.dataset;
        if (slot) return choose(slot, id);
        if (editSlot || addSlot) return redraw({ slot: editSlot || addSlot, id: editSlot ? pick(editSlot) : null });
        if (action === 'cancel') return redraw();
        if (action === 'reset') return select('balanced');
        if (action === 'import') return field('file').click();
        if (action === 'export') {
            const data = packStyle(s, recipe);
            data.name = field('name').value.trim() || recipe.name;
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
            a.download = 'prism-style.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            return;
        }
        if (action === 'save') {
            const name = field('name').value.trim();
            if (!name) return toastr.warning('스타일 이름을 입력하세요.');
            const existing = Object.keys(recipes).find(k => recipes[k].name === name);
            if (existing && !s.recipes[existing]) return toastr.warning('기본 스타일은 다른 이름으로 저장하세요.');
            if (existing && !await confirmPanel('같은 이름의 스타일을 덮어쓸까요?')) return;
            const key = existing || uid();
            s.recipes[key] = { ...recipe, name };
            return select(key);
        }
        if (action === 'delete') {
            if (!await confirmPanel('이 스타일을 삭제할까요? 이 스타일을 지정한 채팅은 기본으로 돌아가요.')) return;
            delete s.recipes[choice];
            if (s.styleChoice === choice) s.styleChoice = 'balanced';
            return select('balanced');
        }
        const group = editor.slot, key = editor.id;
        const edits = s.keywords[group] ??= {};
        if (action === 'restore' || action === 'remove') {
            if (!await confirmPanel(action === 'restore' ? '기본 지시로 되돌릴까요?' : '이 키워드를 삭제하고 사용 중인 스타일에서 기본값으로 바꿀까요?')) return;
            delete edits[key];
            if (action === 'remove') {
                for (const r of [...Object.values(s.recipes), s.styleChoice]) {
                    if (r?.picks?.[group] === key) delete r.picks[group];
                }
                return choose(group, 'base');
            }
        } else {
            const label = field('label').value.trim(), text = field('instruction').value.trim();
            if (!label || !text) return toastr.warning('이름과 번역 지시를 모두 입력하세요.');
            const target = action === 'clone' || !key ? uid() : key;
            edits[target] = [label, text];
            if (target !== key) return choose(group, target);
        }
        save();
        onChange();
        redraw();
    };
}
