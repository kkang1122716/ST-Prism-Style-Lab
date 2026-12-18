const initials = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const compact = value => value.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const onset = ch => {
    const code = ch.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) return initials[Math.floor((code - 0xac00) / 588)];
    return initials[code - 0x1100] ?? ch;
};

export function searchKey(value) {
    const text = compact(value);
    return { text, sounds: Array.from(text, onset).join('') };
}

export function matchesSetting(key, query) {
    if (!query) return true;
    if (key.text.includes(query)) return true;
    const pattern = Array.from(query, ch => initials.includes(onset(ch)) && ch.charCodeAt(0) < 0xac00 ? onset(ch) : ch);
    return Array.from(key.text).some((_, i) => pattern.every((ch, j) =>
        ch === key.text[i + j] || ch === key.sounds[i + j]));
}

// Only index labels, never the contents of controls or user-entered prompts.
export function mountSearch(panel, pages, showTab) {
    const open = panel.querySelector('#pz_find');
    const dialog = panel.querySelector('#pz_search');
    const field = dialog.querySelector('input');
    const list = dialog.querySelector('.pz-results');
    const items = new Map();
    const scan = {
        '수집 모델': '[name=pz_scan_model]', '말투 수집 분량': '[name=pz_voice_depth]',
        '한 번에 보낼 자료 분량': '[name=pz_scan_size]', '회당 최대 응답 토큰': '[name=pz_scan_tokens]',
        '최근 대화': '[data-scan=chat]', '월드인포': '[data-scan=world]', '수집 대상': '[name=pz_kind]',
        '유저 페르소나': '[data-scan=persona]', '캐릭터 설명': '[data-scan=card]',
        '수집 프롬프트': '.pz-scan-prompt summary', '읽을 메시지 수': '[data-scan=chat]',
    };
    function add(page, title, node, aliases = '', tab) {
        if (!title) return;
        const path = pages.get(page);
        const label = title === path ? title : path + ' · ' + title;
        if (!items.has(label)) items.set(label, { label, page, node, tab, title, key: searchKey(title + ' ' + aliases + ' ' + path) });
    }
    for (const [page, title] of pages) add(page, title, panel.querySelector('[data-pane="' + page + '"]'));
    const aliases = { pz_diagnostics: '진단 오류 실패 로그', pz_prompt_text: '개인 프롬프트 프롬포트', pz_styles: '무협 유려한 대사 문체 키워드' };
    add('home', '번역 스타일', panel.querySelector('#pz_styles'), aliases.pz_styles);
    add('prompt', '내 문체 프롬프트', panel.querySelector('#pz_prompt_text'), aliases.pz_prompt_text);
    for (const node of panel.querySelectorAll('.pz-pane :is(.pz-tog-text,.pz-field > span:first-child,.pz-sec-h > span,.pz-sub,.menu_button,.pz-seg label > span,summary)')) {
        const copy = node.cloneNode(true);
        copy.querySelectorAll('small,.pz-sub-hint,select,textarea').forEach(el => el.remove());
        const title = copy.textContent.trim().replace(/\s+/g, ' ');
        add(node.closest('[data-pane]').dataset.pane, title, node.closest('label') || node, aliases[node.id]);
    }
    for (const title of Object.keys(scan)) add('collect', title, null, '', 'scan');
    for (const [tab, title] of Object.entries({voices:'말투 관리', terms:'용어 관리', examples:'예시 관리'})) add('collect', title, null, '', tab);

    let timer, composing = false, highlight;
    async function jump(item) {
        dialog.close();
        showTab(item.page, item.tab);
        const pane = panel.querySelector('.pz-pane.on');
        if (item.tab) {
            const toggle = pane.querySelector('input[name=pz_btab][value="' + item.tab + '"]');
            if (toggle && !toggle.checked) toggle.click();
        }
        let target = item.node;
        if (item.tab === 'scan') {
            for (let i = 0; i < 20 && pane.classList.contains('on'); i++) {
                target = pane.querySelector(scan[item.title]);
                if (target) break;
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            if (!panel.open || !pane.classList.contains('on')) return;
            target = target?.closest('.pz-seg, .pz-tog, .pz-field, details') || target;
        }
        if (!target?.isConnected) target = pane;
        const details = target.closest('details');
        if (details) details.open = true;
        if (!target.getClientRects().length) target = target.closest('.pz-sec') || pane;
        target.scrollIntoView({ block: 'center' });
        highlight?.classList.remove('pz-found');
        highlight = target;
        target.classList.add('pz-found');
        setTimeout(() => target.classList.remove('pz-found'), 1800);
    }
    function render() {
        const q = compact(field.value);
        const results = [...items.values()].filter(item => matchesSetting(item.key, q));
        results.sort((a,b) => Number(b.key.text.startsWith(q)) - Number(a.key.text.startsWith(q)));
        const fragment = document.createDocumentFragment();
        for (const item of results) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = item.label;
            button.onclick = () => jump(item);
            fragment.append(button);
        }
        list.replaceChildren(results.length ? fragment : '일치하는 설정이 없어요.');
        list.scrollTop = 0;
    }
    function schedule() {
        clearTimeout(timer);
        if (!composing) timer = setTimeout(render, 250);
    }
    field.oncompositionstart = () => { composing = true; clearTimeout(timer); };
    field.oncompositionend = () => { composing = false; schedule(); };
    field.oninput = schedule;
    field.onkeydown = e => {
        if (e.key === 'Enter' && !composing && !e.isComposing) {
            e.preventDefault();
            clearTimeout(timer);
            render();
            list.querySelector('button')?.click();
        }
    };
    open.onclick = () => { field.value = ''; render(); dialog.showModal(); field.focus(); };
    dialog.querySelector('button').onclick = () => dialog.close();
    dialog.onclose = () => { clearTimeout(timer); composing = false; open.focus(); };
}
