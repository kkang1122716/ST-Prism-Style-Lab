// Optional JS Runner script. Observes only the current SillyTavern page.
// No HTTP, model requests, local storage, prompt, key, or message text in the report.
(() => {
    const host = window.parent;
    const doc = host.document;
    const st = host.SillyTavern.getContext();
    const root = doc.getElementById('chat');
    if (!root) return;
    doc.dispatchEvent(new host.Event('prism:stop-monitor'));
    const rows = [], listeners = [];
    let attempts = 0, last = '', timer;
    const panel = doc.createElement('div');
    panel.style.cssText = 'position:fixed;right:8px;bottom:84px;z-index:2147483645;background:#252339;color:white;border-radius:12px;padding:8px;max-width:90vw;font:12px sans-serif;box-shadow:0 3px 15px #0003';
    const label = doc.createElement('div');
    panel.append(label);
    function log(event, id, state = {}) {
        rows.push({ ms: Math.round(host.performance.now()), event, id: Number.isInteger(id) ? id : null, ...state });
        if (rows.length > 300) rows.shift();
        label.textContent = 'Prism · 요청 ' + attempts + '회 · ' + event;
    }
    function snapshot(event) {
        const id = st.chat.length - 1, m = st.chat[id];
        if (!m) return;
        const el = root.querySelector('.mes[mesid="' + id + '"]');
        const box = el?.querySelector('.mes_text');
        const norm = t => String(t ?? '').replace(/<[^>]*>|[\s*_~`"“”]/g, '');
        const display = m.extra?.display_text, shown = norm(box?.textContent);
        const state = {
            swipe: Number.isInteger(m.swipe_id) ? m.swipe_id : null,
            prism: !!m.extra?.prism, display: !!display, originalView: !!el?.classList.contains('pz-orig-view'),
            dom: !box ? 'absent' : !shown ? 'empty' : shown === norm(m.mes) ? 'source' :
                shown === norm(display) ? 'translation' : 'formatted',
        };
        const key = id + JSON.stringify(state);
        if (event !== 'draw' || key !== last) log(event, id, state);
        last = key;
    }
    const schedule = () => {
        if (!timer) timer = setTimeout(() => { timer = null; snapshot('draw'); }, 120);
    };
    const observer = new host.MutationObserver(schedule);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    function trace(e) {
        const { event, message } = e.detail || {};
        if (!/^[a-z-]{2,40}$/.test(event)) return;
        if (event.startsWith('send-')) attempts++;
        log(event, message);
        schedule();
    }
    doc.addEventListener('prism:trace', trace);
    for (const key of ['MESSAGE_RECEIVED','CHARACTER_MESSAGE_RENDERED','MESSAGE_UPDATED','MESSAGE_SWIPED','GENERATION_ENDED','CHAT_CHANGED']) {
        const type = st.event_types?.[key];
        if (!type) continue;
        const fn = () => snapshot(key);
        st.eventSource.on(type, fn);
        listeners.push([type, fn]);
    }
    function stop() {
        observer.disconnect();
        clearTimeout(timer);
        doc.removeEventListener('prism:trace', trace);
        doc.removeEventListener('prism:stop-monitor', stop);
        for (const [type, fn] of listeners) st.eventSource.off(type, fn);
        panel.remove();
    }
    doc.addEventListener('prism:stop-monitor', stop);
    window.addEventListener('pagehide', stop, { once: true });
    function action(title, fn) {
        const button = doc.createElement('button');
        button.textContent = title;
        button.style.cssText = 'background:#ffffff20;border:0;border-radius:7px;color:white;padding:8px;margin:5px 4px 0 0';
        button.onclick = fn;
        panel.append(button);
    }
    action('진단 저장', () => {
        const a = doc.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify({ attempts, rows }, null, 2)], { type: 'application/json' }));
        a.download = 'Prism-monitor.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    });
    action('종료', stop);
    doc.body.append(panel);
    log('ready');
    snapshot('initial');
})();
