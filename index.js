// Prism 번역기 — entry point.
import { syncWorld } from './src/book.js';
import { S, ctx } from './src/core.js';
import { registerChat, registerCommands, translateInput } from './src/chat.js';
import { mountSettings, refreshPanel } from './src/settings.js';

function init() {
    if (document.getElementById('pz_settings')) {
        toastr.warning('기존 Prism을 확장 관리에서 비활성화하고 새로고침하세요.', 'Prism 스타일 실험실');
        return;
    }
    S();
    mountSettings();
    $('#leftSendForm').append('<div id="pz_input_btn" class="fa-solid fa-language interactable" title="입력한 문장을 이야기 언어로 번역 (한 번 더 누르면 되돌리기) — Prism" tabindex="0"></div>');
    $('#pz_input_btn').on('click', translateInput).toggle(!!(S().enabled && S().inputButton));
    registerChat();
    registerCommands();
    const { eventSource, event_types } = ctx();
    for (const key of ['CHAT_CHANGED', 'CHARACTER_EDITED', 'WORLDINFO_UPDATED', 'WORLDINFO_SETTINGS_UPDATED', 'GROUP_UPDATED']) {
        if (event_types[key]) eventSource.on(event_types[key], () => { syncWorld(); refreshPanel(key === 'CHAT_CHANGED'); });
    }
}

jQuery(() => {
    try { init(); } catch (e) { console.error('[Prism] init failed', e); }
});
