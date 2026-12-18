import { mountSearch } from './search.js';
import { renderActivity } from './activity.js';
import { rolePriorities, taskBody } from '../lib/directive.js';
import { popupSurface, confirmPanel, showPanel } from './surface.js';
import { renderStyles } from './styles.js';
import { chatFields, chatPinned, pinChatField, currentStyle, passageBodies, translationTargets, requestGroups, storyLangOf } from './core.js';
// Settings panel and the prompt preview. The voice & glossary manager is in book.js.

import { LANGS, LANG_LABEL, PROMPT_VARS, lintPrompt, formatRules, noteRules, CLASSIC_RULES, buildUser, pairKey, promptSource } from '../lib/prompt.js';
import { tidy } from '../lib/segment.js';
import { callModel, listProfiles } from '../lib/api.js';
import { cacheCount, cacheClear } from '../lib/cache.js';
import { textIsLight } from '../lib/color.js';
import { ctx, S, cancelAll, save, esc, hooks, bookOwner, getBook, buildMessages, forEachExtra, storageStats, isOurs, chatAuto, setChatAuto, inChat, autoOn } from './core.js';
import { redrawRemoved, resetAutoQueue, refreshButtons, decorateAll, rerender, translateChat } from './chat.js';
import { openBook, exportBook, importBook } from './book.js';

const langLabel = (l) => (l === 'Auto' ? '자동 감지' : LANG_LABEL[l] || l);
const langOptions = (withAuto) => (withAuto ? ['Auto', ...LANGS] : LANGS).map(l => `<option value="${esc(l)}">${esc(langLabel(l))}</option>`).join('');
const ROUTE = { main: '지금 연결된 API', profile: '연결 프로필', proxy: '직접 입력' };

const tog = (key, title, sub = '') => `
    <label class="pz-tog"><span class="pz-tog-text">${title}${sub ? `<small>${sub}</small>` : ''}</span>
    <input type="checkbox" data-k="${key}"><i class="pz-tog-ui" aria-hidden="true"></i></label>`;
const seg = (key, name, items) => `<div class="pz-seg">${items.map(([v, label, icon]) => `
    <label><input type="radio" name="${name}" value="${v}" data-k="${key}"><span>${icon ? `<i class="fa-solid ${icon}"></i>` : ''}${label}</span></label>`).join('')}</div>`;
const noteLevels = {
    normal: ['보통', '찾아봐야 할 낯선 말에만 달아요.'],
    detailed: ['자세히', '축시·일각 같은 옛 단위와 직함도 처음 나올 때 설명해요.'],
    thorough: ['매우 자세히', '낯선 한자어와 고사성어까지 설명해요. 같은 뜻은 메시지마다 한 번만 표시해요.'],
};
const notePicker = id => `<div class="pz-note-picker">
    <div class="pz-sub">역주 상세도</div>
    ${seg('noteLevel', id, Object.entries(noteLevels).map(([k, [label]]) => [k, label]))}
    <div class="pz-note" data-note-help></div>
</div>`;
const sec = (id, icon, title, body) => `
    <section class="pz-sec" data-card="${id}">
      <h4 class="pz-sec-h"><i class="fa-solid ${icon}" aria-hidden="true"></i><span>${title}</span><small data-sum="${id}"></small></h4>
      <div class="pz-sec-body">${body}</div>
    </section>`;
const paths = {
    home: 'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',
    collect: 'M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15',
    prompt: 'M4 16 17 3a3 3 0 0 1 4 4L8 20l-6 2ZM14 6l4 4',
    view: 'M2 12Q12-4 22 12 12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
    store: 'M3 6a9 3 0 1 0 18 0 9 3 0 1 0-18 0v12a9 3 0 0 0 18 0V6M3 12a9 3 0 0 0 18 0',
    tr: 'M2 6h12M8 3v3m3 0Q10 14 3 17M5 9l6 6m1 6 5-12 5 12m-8-4h6',
    style: 'M3 21 15 9M6 18Q3 9 13 4l8-2q0 7-3 10h-5l3 2q-4 5-10 4',
    model: 'M5 5h14v14H5ZM9 9h6v6H9ZM9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
    next: 'm9 5 7 7-7 7',
    swap: 'M3 8h18l-5-5m5 13H3l5 5',
    check: 'm4 12 5 5L20 6',
};
const glyph = key => `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[key]}"/></svg>`;
const TABS = [
    ['home', '홈'],
    ['collect', '수집'],
    ['prompt', '지침'],
    ['view', '화면'],
    ['store', '저장'],
];
const shortcuts = [
    ['tr', '번역 설정', 'lang'],
    ['style', '문체·말투 관리', 'style'],
    ['model', '모델 연결', 'model'],
];
const QUICK_LINKS = { collect: '말투·용어 수집', style: '문체·말투 관리', prompt: '지침', model: '모델 연결', store: '저장' };
const fontPicker = (key, label, min, max, initial) => `
    <label class="pz-field"><span>${label}</span>
    <select class="text_pole" data-k="${key}" data-type="number">
    ${Array.from({ length: max - min + 1 }, (_, i) => min + i).map(px =>
        `<option value="${px}">${px}px${px === initial ? ' (기본)' : ''}</option>`).join('')}
    </select></label>`;
const THEMES = { glass: '유리', soft: '소프트', flat: '맑은 면' };
const MODES = { auto: '자동', light: '밝게', dark: '어둡게' };
const LOGO = `<svg class="pz-logo" viewBox="0 0 44 28" fill="none" aria-hidden="true"><path d="M1 15.5H14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M10 24L18 4L26 24Z" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><g stroke-width="2.1" stroke-linecap="round"><path d="M22.5 14L43 5" stroke="#FF6B6B"/><path d="M22.8 14.6L43 9.5" stroke="#FF9F43"/><path d="M23 15.2L43 14" stroke="#F5C518"/><path d="M23 15.8L43 18.5" stroke="#3CC872"/><path d="M22.8 16.4L43 23" stroke="#3D9BFF"/><path d="M22.5 17L43 27" stroke="#8E6CFF"/></g></svg>`;
const pane = (id, body) => `
      <div class="pz-pane" data-pane="${id}" tabindex="-1">
        <button type="button" class="pz-back"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i> 홈으로</button>
        ${body}
      </div>`;

const BOOK = sec('book', 'fa-book-open', '말투 · 용어집', `
        <div class="pz-owner" id="pz_owner"></div>
        ${tog('useBook', '번역할 때 말투·용어 사용')}
        ${tog('learnEdits', '손수정한 줄을 예시로 모아 함께 보내기', '내가 직접 고친 줄만 모아요. 번역할 때 이번 메시지와 비슷한 예시를 몇 줄 골라 보내서 내 말투 취향을 따르게 해요')}
        <div class="pz-btnrow">
          <button class="menu_button" id="pz_book_open"><i class="fa-solid fa-table-list"></i> 관리 · 수집</button>
          <button class="menu_button" id="pz_export"><i class="fa-solid fa-file-export"></i> 내보내기</button>
          <button class="menu_button" id="pz_import"><i class="fa-solid fa-file-import"></i> 가져오기</button>
          <input type="file" id="pz_import_file" accept=".json,application/json" hidden>
        </div>
      `);

const ART = `<svg aria-hidden="true" viewBox="0 0 220 156"><defs><linearGradient id="pz-glow" x2="1" y2="1"><stop stop-color="#ffffff"/><stop offset=".5" stop-color="#cbb9ff"/><stop offset="1" stop-color="#8570ea"/></linearGradient><linearGradient id="pz-face" x2=".8" y2="1"><stop stop-color="#c0fcff"/><stop offset=".54" stop-color="#9ab4fd"/><stop offset="1" stop-color="#6d59e2"/></linearGradient></defs><ellipse cx="137" cy="129" rx="54" ry="6" fill="#6457c5" opacity=".12"/><path d="M125 16L68 107L149 130Z" fill="url(#pz-glow)"/><path d="M125 16L149 130L192 104Z" fill="url(#pz-face)"/><path d="M68 107L131 85L192 104L149 130Z" fill="#7762d9" opacity=".55"/><path d="M125 16L131 85L68 107Z" fill="white" opacity=".3"/><path d="M68 107L125 16L192 104L149 130Z M125 16L149 130" stroke="white" fill="none" opacity=".85"/><path d="M15 98L137 68" stroke="white" stroke-width="3"/><path d="M137 68L225 30v14Z" fill="#ff8c9e"/><path d="M137 68L225 44v14Z" fill="#ffc080"/><path d="M137 68L225 58v14Z" fill="#ffe890"/><path d="M137 68L225 72v14Z" fill="#8ae7c8"/><path d="M137 68L225 86v14Z" fill="#93d3ff"/><path d="M137 68L225 100v14Z" fill="#b0a9ff"/></svg>`;

function html() {
    return `
<dialog id="pz_settings" class="pz" aria-label="Prism 설정">
    <div class="pz-shell">
      <div class="pz-top">
        ${tog('enabled', `<span class="pz-brand">${LOGO}<b>Prism</b></span>`)}
        <button type="button" id="pz_find" aria-label="설정 검색"><i class="fa-solid fa-magnifying-glass"></i> 검색</button>
        <dialog id="pz_search" aria-label="설정 검색">
          <div><input type="search" aria-label="설정 검색어" placeholder="설정 검색 · 자동 번역, ㅈㄷㅂㅇ" autocomplete="off">
          <button type="button" aria-label="검색 닫기">×</button></div>
          <div class="pz-results" aria-live="polite"></div>
        </dialog>
        <button type="button" id="pz_close" aria-label="설정 닫기" autofocus>×</button>
      </div>
      <nav class="pz-rail" aria-label="Prism 메뉴">${TABS.map(([id, name]) => `
        <button type="button" data-page="${id}" ${id === 'collect' ? 'id="pz_collect"' : ''}>${glyph(id)}${name}</button>`).join('')}
      </nav>
      <div class="pz-panes">
       <div class="pz-pane pz-library" tabindex="-1" data-pane="collect"></div>
       <div class="pz-pane" tabindex="-1" data-pane="home">
        <div class="pz-banner">${ART}<small>MY CHAT</small><b id="pz_chat_name"></b><span data-sum="pair"></span></div>
        <div class="pz-columns">
        <div class="pz-stack">
        <div class="pz-sec">
        <div id="pz_pair">
        <button type="button" class="pz-model-link" data-page="model">${glyph('model')}번역 모델<span data-sum="model"></span>${glyph('next')}</button>
        <small class="pz-method-summary" data-sum="method"></small>
        <details id="pz_scope">
          <summary>이 채팅에만 적용 <small id="pz_scope_state"></small></summary>
          <div class="pz-note">먼저 항목을 선택한 뒤 설정을 바꾸세요. 체크를 풀면 이 채팅의 값을 지우고 공통 설정을 따라요.</div>
          <div class="pz-scopes">${Object.entries(chatFields).map(([key, title]) =>
              `<label><input type="checkbox" data-scope="${key}">${title}</label>`).join('')}</div>
        </details>
        <div class="pz-langs">
          <label class="pz-field"><span>이야기 언어</span><select class="text_pole" data-k="storyLang">${langOptions(true)}</select></label>
          <button type="button" class="pz-swap" id="pz_swap" title="서로 바꾸기" aria-label="언어 서로 바꾸기">${glyph('swap')}</button>
          <label class="pz-field"><span>보는 언어</span><select class="text_pole" data-k="viewLang">${langOptions(false)}</select></label>
        </div>
        <div id="pz_swap_hint" class="pz-note">두 언어의 적용 범위가 같을 때 서로 바꿀 수 있어요.</div>
        <div class="pz-chat-auto" id="pz_chat_auto">
          <div class="pz-sub">이 채팅방 자동 번역</div>
          <div class="pz-seg">${[['', '기본값'], ['on', '자동'], ['off', '수동']].map(([v, label]) => `
            <label><input type="radio" name="pz_chat_auto" value="${v}" data-chat-auto><span>${label}</span></label>`).join('')}</div>
          <div class="pz-note" id="pz_chat_auto_note"></div>
        </div>
        </div>
        </div>
        <div class="pz-sec">
          <div id="pz_styles"></div>
          ${tog('pairDialogue', '대사만 원문 병기')}
          ${tog('notes', '역주 달기')}
          ${notePicker('pz_notes_home')}
        </div>
        </div>
        <div class="pz-stack">
          <div class="pz-sec pz-links">
          <button type="button" data-page="collect">${glyph('collect')}<span>말투·용어 수집<small data-sum="book"></small></span>${glyph('next')}</button>
          ${shortcuts.map(([id, name, sum]) => `<button type="button" data-page="${id}">${glyph(id)}<span>${name}<small data-sum="${sum}"></small></span>${glyph('next')}</button>`).join('')}
          </div>
        </div>
        </div>
       </div>
      ${pane('tr', sec('lang', 'fa-language', '언제 번역할지', `
        <div class="pz-note">이야기 언어를 <b>자동 감지</b>로 두면 메시지마다 언어를 보고, 프롬프트 카드에 그 언어 조합 칸이 있으면 그걸 써요. 언어를 정해 두었는데 다른 언어 메시지가 오면 한 번 알려 드려요.</div>
        ${tog('autoTranslate', 'AI 응답 자동 번역', '모든 채팅방의 기본값이에요. 채팅방마다 홈에서 따로 정할 수 있어요')}
        ${tog('autoGreeting', '첫 인사말(그리팅)도 자동 번역', '새 채팅을 만들 때만 적용해요. 기존 채팅을 다시 열 때는 요청하지 않아요.')}
        ${tog('translateUser', '내 메시지도 번역')}
        ${tog('skipSameLang', '이미 보는 언어인 문장은 건너뛰기', '줄마다 확인해서 이미 보는 언어인 줄은 그대로 둬요')}
        ${tog('retranslateOnEdit', '원문이 바뀌면 다시 번역', '메시지 수정·이어쓰기 뒤에만. 본문 전체 번역은 메시지를 다시 보내요')}
        <div class="pz-note">이미 번역된 메시지(다른 확장이 번역한 것 포함)는 자동으로 다시 번역하지 않아요.</div>
        <button class="menu_button pz-wide pz-primary" id="pz_chat_all"><i class="fa-solid fa-list-check"></i> 화면의 번역 안 된 메시지 모두 번역</button>
      `))}

      ${pane('style', sec('style', 'fa-feather-pointed', '번역 스타일', `
        ${tog('contextOn', '앞 번역 참고하기', '앞 메시지들의 원문·번역을 함께 보내 말투·호칭을 일관되게 유지해요')}
        <label class="pz-field pz-inline-field"><span>참고할 메시지 수</span><input class="text_pole" type="number" min="1" max="10" data-k="contextCount" data-type="number"></label>
        ${tog('notes', '역주 달기', '낯선 용어·말장난·고사·옛 직함이나 복식처럼 찾아봐야 알 말에 붙여요. 화면에만 보이고 대화 모델에는 가지 않아요')}
        ${notePicker('pz_notes_style')}
        ${tog('polish', '다듬기 단계 <em class="pz-exp">실험</em>', '수동 번역에서만 원문과 초벌을 다시 보내 주어가 뒤바뀌거나 어감·호칭이 달라진 곳과 어색한 표현을 고쳐요. 추가 요청으로 시간과 비용이 더 들어요. 번역본 모아보기에서 초벌과 비교할 수 있어요')}
        ${tog('classicRead', '고전 구절은 한자음으로', '修身齊家治國平天下 같은 성어·경구·시구를 풀어 쓰지 않고 “수신제가치국평천하”처럼 읽어 주고, 뜻은 역주로 달아요(역주가 꺼져 있으면 괄호로)')}
        <div class="pz-sub">역주 위치</div>
        ${seg('notePlace', 'pz_noteplace', [['end', '메시지 끝에 모아 보기', 'fa-list-ol'], ['line', '그 문단 바로 아래', 'fa-arrow-turn-down']])}
        <label class="pz-field"><span>번역하지 않을 단어 <small>(쉼표나 줄바꿈으로 구분)</small></span>
          <textarea class="text_pole" rows="2" data-k="keepWords" placeholder="예: Orion, Lumen, ♡"></textarea></label>
        <label class="pz-field"><span>항상 지킬 요청</span>
          <textarea class="text_pole" rows="2" data-k="readerNotes" placeholder="예: 대사는 반말 유지, 효과음은 한국식으로"></textarea></label>
      `) + BOOK)}

      ${pane('view', sec('launcher', 'fa-star', 'Prism 바로가기', `
        ${tog('settingsButton', '채팅 입력창 옆에 설정 버튼 표시', '마법봉 메뉴에서도 언제든 설정을 열 수 있어요.')}
        <div class="pz-sub">확장 탭에 추가할 메뉴</div>
        <div class="pz-launch-options">${Object.entries(QUICK_LINKS).map(([key, title]) => tog('launcher.' + key, title)).join('')}</div>
      `) + sec('type', 'fa-text-height', '글자 크기', `
        <div class="pz-grid2">
          ${fontPicker('uiFontSize', '본문', 10, 20, 12)}
          ${fontPicker('uiCaptionSize', '설명', 9, 18, 11)}
        </div>
        <div class="pz-note">Prism 설정과 팝업에만 적용돼요. 채팅 글자 크기는 그대로예요.</div>
      `) + sec('read', 'fa-hand-pointer', '읽기 · 문단 탭', `
        ${tog('pairDialogue', '대사만 원문 병기', '따옴표로 구분된 대사는 원문 아래에 번역을 보여요. 지문은 번역만 보여요. 추가 번역 비용은 없어요.')}
        ${tog('tapOriginal', '번역된 문단을 누르면 원문 보기')}
        <div class="pz-sub">원문 보는 방식</div>
        ${seg('origMode', 'pz_orig', [['below', '아래에 펼치기', 'fa-arrow-down-short-wide'], ['bubble', '말풍선', 'fa-comment'], ['replace', '그 문단만 바꾸기', 'fa-right-left']])}
        ${tog('paraActions', '원문 아래에 “이 문단 재번역 · 고치기” 버튼')}
        ${tog('paraTapTranslate', '번역 안 된 문단을 누르면 “이 문단만 번역” 버튼', '짧게 누를 때만 떠요. 길게 눌러 선택·드래그할 때는 반응하지 않아요')}
      `) + sec('buttons', 'fa-ellipsis', '메시지 버튼', `
        <div class="pz-sub">버튼 위치</div>
        ${seg('btnPlace', 'pz_place', [['menu', '… 메뉴 안', 'fa-ellipsis'], ['bar', '바로 보이게', 'fa-eye']])}
        <div class="pz-sub">보일 버튼</div>
        <div class="pz-chips">
          <label><input type="checkbox" data-k="btns.tr"><span><i class="fa-solid fa-language"></i> 번역 / 원문</span></label>
          <label><input type="checkbox" data-k="btns.redo"><span><i class="fa-solid fa-repeat"></i> 재번역</span></label>
          <label><input type="checkbox" data-k="btns.versions"><span><i class="fa-solid fa-layer-group"></i> 번역본 모아보기</span></label>
          <label><input type="checkbox" data-k="btns.edit"><span><i class="fa-solid fa-pen-nib"></i> 손수정</span></label>
        </div>
        ${tog('inputButton', '입력창 번역 버튼', '내 문장을 이야기 언어로. 한 번 더 누르면 되돌려요')}
      `) + sec('theme', 'fa-palette', '설정 칸 모양', `
        ${seg('uiTheme', 'pz_uitheme', Object.entries(THEMES))}
        ${seg('uiMode', 'pz_uimode', Object.entries(MODES))}
        <div class="pz-note">자동은 실리태번 테마 색을 보고 밝게나 어둡게를 맞춰요. 이 칸의 모양만 바뀌고, 채팅 화면은 그대로예요.</div>
      `))}

      ${pane('model', sec('model', 'fa-microchip', '모델 연결', `
        ${seg('apiMode', 'pz_api', [['main', ROUTE.main], ['profile', ROUTE.profile], ['proxy', ROUTE.proxy]])}
        <div data-show="profile">
          <label class="pz-field"><span>연결 프로필 <small>(Connection Manager에 저장한 API·모델)</small></span>
            <div class="pz-row-inline"><select class="text_pole" id="pz_profile" data-k="profileId"></select>
            <button class="menu_button pz-icon" id="pz_profile_reload" title="목록 새로고침"><i class="fa-solid fa-arrows-rotate"></i></button></div></label>
          <label class="pz-field"><span>온도 <small>(비우면 프로필 기본값)</small></span><input class="text_pole" type="number" step="0.1" min="0" max="2" data-k="profileTemperature"></label>
        </div>
        <div data-show="proxy">
          <label class="pz-field"><span>API 형식</span><select class="text_pole" data-k="proxy.provider">
            <option value="openai">OpenAI 호환</option><option value="claude">Claude</option><option value="makersuite">Gemini (AI Studio)</option></select></label>
          <label class="pz-field"><span>주소</span><input class="text_pole" data-k="proxy.url" placeholder="https://example.com/v1"></label>
          <label class="pz-field"><span>키 / 비밀번호</span><input class="text_pole" type="password" data-k="proxy.key" autocomplete="off"></label>
          <label class="pz-field"><span>모델명</span><input class="text_pole" data-k="proxy.model"></label>
          <label class="pz-field"><span>온도</span><input class="text_pole" type="number" step="0.1" min="0" max="2" data-k="proxy.temperature" data-type="number"></label>
          <div class="pz-note warn">키는 SillyTavern 설정 파일에 그대로 저장돼요. 가능하면 연결 프로필을 쓰세요.</div>
        </div>
        ${tog('wholeText', '본문 전체 번역', '번호 없이 메시지를 한 번에 번역해요. 끄면 줄 번호 방식으로 돌아가요.')}
        <label class="pz-field"><span>한 번에 보낼 분량 <small>(메시지가 이보다 길면 나눠서 보내요)</small></span>
          <select class="text_pole" data-k="batchChars" data-type="number">
            <option value="2000">2,000자씩</option>
            <option value="5000">5,000자씩 (기본)</option>
            <option value="10000">10,000자씩</option>
            <option value="20000">20,000자씩</option>
            <option value="0">나눠 보내지 않기</option>
          </select></label>
        <div class="pz-note" id="pz_batch_note"></div>
        <div class="pz-grid2">
          <label class="pz-field"><span>최대 응답 토큰</span><input class="text_pole" type="number" min="256" step="256" data-k="maxTokens" data-type="number"></label>
          <label class="pz-field"><span>동시 요청</span><input class="text_pole" type="number" min="1" max="6" data-k="concurrency" data-type="number"></label>
        </div>
        <button type="button" class="menu_button pz-wide" id="pz_diagnostics">번역 작업 기록 보기 · 무료</button>
        <button class="menu_button pz-wide" id="pz_test"><i class="fa-solid fa-plug"></i> 연결 테스트</button>
      `))}

      ${pane('prompt', sec('prompt', 'fa-scroll', '프롬프트', `
        <div class="pz-sub">보내는 내용</div>
        ${seg('promptMode', 'pz_pm', [['translator', '번역 프롬프트만'], ['preset', '내 프리셋도 함께']])}
        <div class="pz-note" id="pz_pm_note"></div>

        <div class="pz-sub">내 문체 프롬프트 <span class="pz-sub-hint">· 언어 조합별 공통 지시</span></div>
        <div class="pz-langs">
          <label class="pz-field"><span>이야기 언어</span><select class="text_pole" id="pz_prompt_src"><option value="*">모든 언어 (공통)</option>${langOptions(false)}</select></label>
          <i class="fa-solid fa-arrow-right pz-langs-arrow"></i>
          <label class="pz-field"><span>보는 언어</span><select class="text_pole" id="pz_prompt_lang">${langOptions(false)}</select></label>
        </div>
        <label class="pz-row-inline">적용 방식<select id="pz_prompt_mode" class="text_pole"><option value="replace">대체하기</option><option value="append">추가하기</option></select></label>
        <div class="pz-note" id="pz_prompt_hint"></div>
        <div class="pz-row-inline"><span class="pz-badge" id="pz_prompt_badge"></span></div>
        <textarea class="text_pole pz-prompt" id="pz_prompt_text" rows="11" spellcheck="false"></textarea>
        <div class="pz-note">자동 감지는 메시지마다 맞는 조합을 골라요. 전용 칸이 비어 있으면 공통을 써요. 대사 원문은 화면 → 대사만 원문 병기에서 켜세요. 이 칸에 병기 지시는 넣지 않아도 돼요.</div>
        <div class="pz-sub">넣을 수 있는 변수 <span class="pz-sub-hint">· 모두 선택, 누르면 커서 자리에 들어가요</span></div>
        <div class="pz-vars">${PROMPT_VARS.map(v => `
          <button class="pz-var" data-var="${v.name}" title="${esc(v.desc)}"><code>{{${v.name}}}</code><span>${esc(v.label)}</span></button>`).join('')}
        </div>
        <ul class="pz-var-help">${PROMPT_VARS.map(v => `<li><code>{{${v.name}}}</code> ${esc(v.desc)}</li>`).join('')}</ul>
        <div class="pz-lint" id="pz_prompt_lint"></div>
        <div class="pz-btnrow">
          <button class="menu_button" id="pz_prompt_reset"><i class="fa-solid fa-rotate-left"></i> 이 칸 비우기</button>
          <button class="menu_button" id="pz_preview"><i class="fa-solid fa-eye"></i> 실제 전송 내용 미리보기</button>
        </div>

        <details class="pz-fixed">
          <summary><i class="fa-solid fa-lock"></i> 항상 자동으로 붙는 부분 <small>(고칠 필요 없어요 · 펼쳐서 보기)</small></summary>
          <div class="pz-note">한 번의 번역 요청은 아래 순서로 만들어져요. 내 문체 프롬프트에서 지워도 이 부분은 늘 붙어요.</div>
          <ol class="pz-order">
            <li class="pz-order-opt">내 프리셋 <small>“내 프리셋도 함께”일 때만</small></li>
            <li class="pz-order-fixed">역할과 최우선 원칙 <small>고정</small></li>
            <li class="pz-order-mine"><b>내 문체 프롬프트</b> <small>위 칸</small></li>
            <li class="pz-order-opt">말투 메모 <small>이 메시지에 나오는 인물만 · 말투·용어집 카드</small></li>
            <li class="pz-order-opt">용어집 <small>이 메시지에 나오는 용어만</small></li>
            <li class="pz-order-opt">번역하지 않을 단어 <small>이 메시지에 나오는 것만 · 번역 스타일 카드</small></li>
            <li class="pz-order-opt">앞 번역 참고 <small>켜 두었을 때</small></li>
            <li class="pz-order-opt">항상 지킬 요청 <small>번역 스타일 카드</small></li>
            <li class="pz-order-fixed">작업 규칙 <small>고정 · 시점, 대화, 강도, 문맥, 내부 검토 · 한국어 번역 시 어감 예시 포함</small></li>
            <li class="pz-order-fixed">출력 형식 규칙 <small>고정 · 한 줄 = 한 줄, [#번호] 유지</small></li>
            <li class="pz-order-opt">역주 규칙 <small>“역주 달기”를 켰을 때 · 번역 스타일 카드</small></li>
            <li class="pz-order-opt">고전 구절 규칙 <small>“고전 구절은 한자음으로”를 켰을 때 · 번역 스타일 카드</small></li>
            <li class="pz-order-fixed">원문 <small>사용자 메시지로 따로 · [#1] [#2] … 번호 붙은 줄</small></li>
          </ol>
          <div class="pz-sub">역할과 최우선 원칙 (고정)</div><pre class="pz-fixed-text">${esc(rolePriorities)}</pre>
          <div class="pz-sub">작업 규칙 (고정)</div><pre class="pz-fixed-text" id="pz_task_rules"></pre>
          <div class="pz-sub">출력 형식 규칙 (고정)</div><pre class="pz-fixed-text" id="pz_output_rules"></pre>
          <div class="pz-sub">역주 규칙 (역주 달기를 켰을 때)</div><pre class="pz-fixed-text" id="pz_notes_rules"></pre>
          <div class="pz-sub">고전 구절 규칙 (켰을 때)</div><pre class="pz-fixed-text">${esc(CLASSIC_RULES)}</pre>
          <div class="pz-sub">원문이 가는 모양</div><pre class="pz-fixed-text">${esc(buildUser('[#1] (첫 문단)\n[#2] (둘째 문단)', '(캐릭터 이름)'))}</pre>
          <div class="pz-note">출력 형식 규칙 때문에 모델은 번호 붙은 줄만 돌려줘야 해요. 그래서 원문 각 줄의 원문 보기·문단 재번역·번역본 비교가 가능해요. 줄을 더하거나 합치는 지시(요약, 해설, “확인 필요” 목록)는 이 규칙과 부딪혀요. 역주는 Prism이 [^1] 표시로 따로 받아서 문단 아래에 붙여요.</div>
          <div class="pz-note">짧은 규칙 몇 줄(예: “~냐 어미를 연달아 쓰지 말 것”)은 이 칸 대신 <b>번역 스타일 → 항상 지킬 요청</b>에 넣어도 돼요. 언어를 바꿔도 함께 붙어요.</div>
        </details>
      `))}

      ${pane('store', sec('store', 'fa-database', '저장 · 캐시', `
        <label class="pz-field pz-inline-field"><span>보관할 번역본 수 <small>(현재 포함)</small></span><input class="text_pole" type="number" min="1" max="5" data-k="keepVersions" data-type="number"></label>
        <div class="pz-sub">이 채팅 번역본 내보내기</div>
        <div class="pz-btnrow"><button class="menu_button" id="pz_text">현재 번역 TXT</button><button class="menu_button" id="pz_history">이전 번역 포함 JSON</button></div>
        ${tog('clearAltOnMerge', '골라 합친 뒤 이전 번역본 지우기')}
        <div class="pz-sub">AI가 골라 합칠 때 기준</div>
        ${seg('mergePrefer', 'pz_mprefer', [['', '정하지 않음'], ['natural', '자연스러운 쪽'], ['literal', '원문에 가까운 쪽']])}
        <div class="pz-stat" id="pz_stats"></div>
        <div class="pz-btnrow">
          <button class="menu_button" id="pz_clean"><i class="fa-solid fa-broom"></i> 이전 번역본 정리</button>
          <button class="menu_button" id="pz_remove"><i class="fa-solid fa-trash"></i> 이 채팅의 Prism 번역 지우기</button>
        </div>
        ${tog('cacheOn', '번역 캐시', '전체 번역은 메시지별로, 번호 방식은 줄별로 재사용해요. 브라우저에만 저장돼요')}
        <label class="pz-field pz-inline-field"><span>캐시 최대 항목 수</span><input class="text_pole" type="number" min="100" step="100" data-k="cacheMax" data-type="number"></label>
        <div class="pz-btnrow"><button class="menu_button" id="pz_cache_clear"><i class="fa-solid fa-eraser"></i> 캐시 비우기 <span id="pz_cache_n"></span></button></div>
        <div class="pz-note">번역문은 SillyTavern 기본 칸(display_text)에 저장돼서, Prism을 지워도 채팅에 그대로 남아요.</div>
      `))}
      </div>
    </div>
</dialog>`;
}

/* ---------------- binding ---------------- */

const getPath = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);
function setPath(o, p, v) {
    const ks = p.split('.');
    const last = ks.pop();
    ks.reduce((a, k) => (a[k] ??= {}), o)[last] = v;
}

function syncScope() {
    const open = inChat() && !!ctx().chatMetadata;
    const labels = [];
    $('#pz_scope').toggle(open).find('[data-scope]').each(function () {
        this.checked = chatPinned(this.dataset.scope);
        if (this.checked) labels.push(chatFields[this.dataset.scope]);
    });
    $('#pz_scope_state').text(labels.join(' · ') || '공통 설정 사용 중');
    const mixed = chatPinned('storyLang') !== chatPinned('viewLang');
    $('#pz_swap').prop('disabled', mixed).attr('title', mixed ? '두 언어의 적용 범위를 맞춰 주세요' : '서로 바꾸기');
    $('#pz_swap_hint').toggle(mixed);
}

function syncForm() {
    syncScope();
    const s = S();
    $('#pz_settings [data-k]').each(function () {
        const v = getPath(s, this.dataset.k);
        if (this.type === 'checkbox') this.checked = v !== false && !!v;
        else if (this.type === 'radio') this.checked = this.value === v;
        else $(this).val(v ?? '');
    });
    derived();
}

function derived() {
    const s = S();
    const level = noteLevels[s.noteLevel] || noteLevels.normal;
    $('#pz_settings .pz-note-picker').toggle(s.notes !== false);
    $('#pz_settings [data-k=noteLevel]').each(function () { this.checked = this.value === s.noteLevel; });
    $('#pz_settings [data-note-help]').text(level[1] + ' 새 번역부터 적용돼요.');
    $('#pz_notes_rules').text(s.notes === false ? '역주 꺼짐' : noteRules(s.noteLevel, s.viewLang));
    $('#pz_output_rules').text(formatRules(s.notes !== false, s.wholeText));
    $('#pz_settings [data-show]').each(function () { $(this).toggle(this.dataset.show === s.apiMode); });
    $('#pz_launch_chat').toggle(!!s.settingsButton);
    for (const key of Object.keys(QUICK_LINKS)) $(`#pz_launcher [data-quick="${key}"]`).toggle(!!s.launcher[key]);
    const owner = bookOwner();
    $('#pz_chat_name').text(owner?.name || '번역 설정');
    $('#pz_input_btn').toggle(!!(s.enabled && s.inputButton));
    $('body').toggleClass('pz-off', !s.enabled);
    $('#pz_settings').toggleClass('pz-disabled', !s.enabled);
    $('#pz_settings [data-k="contextCount"]').closest('.pz-field').toggle(!!s.contextOn);
    $('#pz_settings [data-k=batchChars]').closest('.pz-field').toggle(!s.wholeText);
    const whole = Number(s.batchChars) === 0;
    $('#pz_batch_note').toggleClass('warn', !s.wholeText && whole).text(s.wholeText ? '자동 번역은 누락이 있어도 추가 호출하지 않아요. 수동 번역은 번호를 붙여 다시 요청할 수 있어요.' : whole
        ? '긴 메시지도 한 번에 보내요. 답이 “최대 응답 토큰”에 걸리면 뒤쪽이 잘려서 수동 번역에서만 누락된 줄을 다시 요청해요. 긴 메시지를 자주 번역한다면 최대 응답 토큰을 넉넉히(예: 8000 이상) 올려 두세요.'
        : '글자 수나 줄 수가 한도를 넘으면 나눠 보내요. 지침 탭의 전송 내용 미리보기에서 예상 횟수를 확인하세요.');
    $('#pz_pm_note').text(s.promptMode === 'preset'
        ? '채팅 완성(Chat Completion) 프리셋에서 켜 둔 프롬프트(메인·탈옥·커스텀 등)를 번역 프롬프트 앞에 붙여요. 채팅 기록·캐릭터 카드는 보내지 않아요.'
        : '번역 프롬프트만 보내요. 내 프리셋·캐릭터 카드·채팅 기록은 들어가지 않아요.');
    const story = langLabel(s.storyLang), view = langLabel(s.viewLang);
    const recipe = currentStyle().name;
    const sum = {
        pair: `${story} → ${view}`,
        recipe,
        auto: `이 채팅방 · ${autoOn() ? '자동' : '수동'}`,
        lang: `${story} → ${view} · ${autoOn() ? '자동' : '수동'}${chatAuto() !== null ? ' (이 채팅방)' : ''}`,
        theme: `${THEMES[s.uiTheme] || THEMES.glass} · ${MODES[s.uiMode] || MODES.auto}`,
        style: `${recipe}${s.contextOn ? ` · 앞 ${s.contextCount}개 참고` : ''}${s.notes !== false ? ' · 역주 ' + level[0] : ''}`,
        read: s.tapOriginal ? { below: '아래에 펼치기', bubble: '말풍선', replace: '문단 바꾸기' }[s.origMode] : '문단 탭 꺼짐',
        buttons: s.btnPlace === 'bar' ? '바로 보이게' : '… 메뉴 안',
        method: s.wholeText ? '기본 방식 · 전체 번역' : '기본 방식 · 줄 번호 번역',
        model: (s.apiMode === 'proxy' ? s.proxy?.model : s.apiMode === 'profile' ? listProfiles().find(p => p.id === s.profileId)?.name : '') || ROUTE[s.apiMode],
        prompt: s.promptMode === 'preset' ? '프리셋 포함' : '번역 프롬프트만',
        book: (() => { const b = getBook(); return b ? `말투 ${b.voices.length} · 용어 ${b.glossary.length} · 예시 ${b.examples.length}` : owner ? '말투 0 · 용어 0 · 예시 0' : '캐릭터 채팅에서 사용'; })(),
        store: `번역본 ${s.keepVersions}개 보관${s.cacheOn ? ' · 캐시 켬' : ''}`,
    };
    for (const [k, v] of Object.entries(sum)) $(`#pz_settings [data-sum="${k}"]`).text(v);
    applyUiTheme();
}

/* ---------------- look ---------------- */

// Light or dark is picked in the panel, or follows the SillyTavern theme: light text means a dark background.
function applyUiTheme() {
    const el = document.getElementById('pz_settings');
    if (!el) return;
    el.style.setProperty('--pz-label', S().uiFontSize + 'px');
    el.style.setProperty('--pz-caption', S().uiCaptionSize + 'px');
    const t = THEMES[S().uiTheme] ? S().uiTheme : 'glass';
    const mode = S().uiMode;
    const dark = mode === 'dark' ? true : mode === 'light' ? false
        : textIsLight(getComputedStyle(document.body).getPropertyValue('--SmartThemeBodyColor'));
    for (const k of Object.keys(THEMES)) el.classList.toggle(`pz-t-${k}`, k === t);
    el.classList.toggle('pz-dark', dark);
    el.classList.toggle('pz-light', !dark);
}

function paneShown(id) {
    return document.getElementById('pz_settings')?.open && $('#pz_settings .pz-pane.on').data('pane') === id;
}

function showTab(id, bookTab = 'scan') {
    const root = document.getElementById('pz_settings');
    const host = root.querySelector('[data-pane=collect]');
    if (id === 'collect') {
        if (!host.firstElementChild) openBook(host, refreshPanel, bookTab);
    } else host.dispatchEvent(new Event('leave'));
    root.querySelectorAll('.pz-rail button').forEach(btn => {
        btn.setAttribute('aria-current', btn.dataset.page === id ? 'page' : 'false');
    });
    for (const pane of root.querySelectorAll('.pz-pane')) pane.classList.toggle('on', pane.dataset.pane === id);
    root.querySelector('.pz-panes').scrollTop = 0;
    if (root.open) root.querySelector('.pz-pane.on').focus({ preventScroll: true });
    if (id === 'model') fillProfiles();
    if (id === 'store') refreshStore();
}

function fillProfiles() {
    const s = S();
    const list = listProfiles();
    const sel = $('#pz_profile');
    sel.html('<option value="">— 프로필 선택 —</option>' + list.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.model ? ` · ${esc(p.model)}` : ''}</option>`).join('')
        + (list.length ? '' : '<option disabled>저장된 프로필이 없어요</option>'));
    sel.val(s.profileId || '');
}

/** The prompt key being edited ("story>view", or the view language for the shared prompt). */
function promptKey() {
    return pairKey($('#pz_prompt_src').val(), $('#pz_prompt_lang').val());
}

/** What this key would use if it had no prompt of its own. */
function inheritedPrompt() {
    const lp = { ...S().langPrompts };
    delete lp[promptKey()];
    const src = $('#pz_prompt_src').val();
    return promptSource({ langPrompts: lp, promptModes: S().promptModes }, $('#pz_prompt_lang').val(), src === '*' ? null : src);
}

function promptBadge() {
    const own = !!S().langPrompts[promptKey()];
    const pair = $('#pz_prompt_src').val() !== '*';
    const label = own ? (pair ? '이 조합 전용 프롬프트' : '공통 프롬프트 (직접 씀)')
        : { lang: '공통 프롬프트를 쓰는 중', builtin: '언어 전용 기본값', default: '기본값' }[inheritedPrompt().from];
    $('#pz_prompt_badge').text(label).toggleClass('on', own);
    return own;
}

/** Advice under the style prompt: only for a prompt the user wrote (the defaults are known good). */
function showPromptLint() {
    const notes = S().langPrompts[promptKey()] ? lintPrompt(promptSource(S(), $('#pz_prompt_lang').val(), $('#pz_prompt_src').val()).text) : [];
    $('#pz_prompt_lint').html(notes.map(n => `<div class="pz-note ${n.level === 'warn' ? 'warn' : ''}"><i class="fa-solid ${n.level === 'warn' ? 'fa-triangle-exclamation' : 'fa-circle-info'}"></i> ${esc(n.msg)}</div>`).join(''));
}

let promptTimer;
function loadPrompt() {
    clearTimeout(promptTimer);
    const append = S().promptModes[promptKey()] === 'append';
    const base = $('#pz_prompt_src').val() === '*' ? '기본 문체 프롬프트' : '공통 프롬프트';
    $('#pz_prompt_mode').val(append ? 'append' : 'replace');
    $('#pz_prompt_hint').text(append ? base + ' 뒤에 붙일 내용만 적어 주세요.' : base + '를 이 칸의 내용으로 바꿔요. 고정 규칙은 유지돼요.');
    $('#pz_task_rules').text(taskBody($('#pz_prompt_lang').val(), $('#pz_prompt_src').val()));
    const custom = S().langPrompts[promptKey()];
    const has = typeof custom === 'string' && !!custom.trim();
    $('#pz_prompt_text').val(has ? custom : append ? '' : inheritedPrompt().text);
    promptBadge();
    showPromptLint();
}

/** Point the prompt editor at the languages in use. */
function promptToCurrent() {
    const s = S();
    $('#pz_prompt_src').val(s.storyLang === 'Auto' ? '*' : s.storyLang);
    $('#pz_prompt_lang').val(s.viewLang);
    loadPrompt();
}

async function refreshStore() {
    const st = storageStats();
    $('#pz_stats').html(`이 채팅: 번역 <b>${st.count}</b>개 · 약 ${st.text} / 이전 번역본 약 ${st.alt}`);
    $('#pz_cache_n').text(`(${await cacheCount().catch(() => 0)}줄)`);
}

/** Show this chat's own auto-translation choice. */
function syncChatAuto() {
    const own = chatAuto();
    const open = inChat();
    const v = own === true ? 'on' : own === false ? 'off' : '';
    $('#pz_chat_auto input[data-chat-auto]').each(function () { this.checked = this.value === v; this.disabled = !open; });
    $('#pz_chat_auto').toggleClass('pz-disabled', !open);
    $('#pz_chat_auto_note').text(!open ? '채팅방을 열면 고를 수 있어요.'
        : own === false ? '이 채팅에서는 번역 버튼을 눌러야 번역해요.'
            : own === true ? '이 채팅의 새 AI 응답을 자동 번역해요.'
                : `현재 기본값은 ${S().autoTranslate ? '자동' : '수동'}이에요.`);
}

export function refreshPanel(chatChanged = false) {
    if (chatChanged === true) { syncForm(); promptToCurrent(); }
    renderStyles(derived);
    syncChatAuto();
    refreshBookCount();
    derived();
    if (paneShown('store')) refreshStore();
}

function refreshBookCount() {
    const owner = bookOwner();
    const b = getBook();
    $('#pz_owner').html(owner
        ? `<b>${esc(owner.name)}</b> <small>말투 ${b?.voices.length || 0} · 용어 ${b?.glossary.length || 0} · 예시 ${b?.examples.length || 0} — 이 캐릭터의 모든 채팅에서 함께 써요</small>`
        : '<small>캐릭터 채팅을 열면 관리할 수 있어요.</small>');
}

export function mountSettings() {
    const launcher = $(`<div id="pz_launcher">
        <button type="button" class="menu_button" id="pz_launch">${LOGO} Prism 설정 열기</button>
        ${Object.entries(QUICK_LINKS).map(([key, title]) => `<button type="button" class="menu_button" data-quick="${key}">${title}</button>`).join('')}
    </div>`);
    const column = document.getElementById('extensions_settings') || document.getElementById('extensions_settings2');
    column?.append(launcher[0]);
    $('#extensionsMenu').append(`<div id="pz_wand" class="list-group-item flex-container flexGap5 interactable" role="button" tabindex="0"><div class="extensionsMenuExtensionButton">${LOGO}</div><span>Prism 설정 열기</span></div>`);
    $('#leftSendForm').append('<div id="pz_launch_chat" class="interactable" role="button" tabindex="0" title="Prism 설정 열기" aria-label="Prism 설정 열기">' + LOGO + '</div>');
    $('body').append(html());
    const panel = document.getElementById('pz_settings');
    mountSearch(panel, new Map([...TABS, ...shortcuts]), showTab);
    $('#pz_launch, #pz_launch_chat, #pz_wand, #pz_launcher [data-quick]').on('click', function () {
        if (panel.open) return;
        syncForm();
        syncChatAuto();
        const page = this.dataset.quick;
        showTab(page || 'home');
        panel.showModal();
    });
    $('#pz_launch_chat, #pz_wand').on('keydown', e => {
        if (['Enter', ' '].includes(e.key)) { e.preventDefault(); e.currentTarget.click(); }
    });
    $('#pz_close').on('click', () => panel.close());
    panel.addEventListener('close', () => {
        if (!panel.open) panel.querySelector('[data-pane=collect]').dispatchEvent(new Event('leave'));
    });
    showTab('home');
    syncForm();
    promptToCurrent();
    hooks.onBookChanged = refreshBookCount;
    hooks.onSettingsChanged = () => { syncForm(); promptToCurrent(); };
    fillProfiles();
    refreshPanel();
    const root = $('#pz_settings');

    root.on('change', '[data-scope]', function () {
        const key = this.dataset.scope;
        const before = S()[key];
        pinChatField(key, this.checked);
        syncForm();
        if (key === 'storyLang' || key === 'viewLang') promptToCurrent();
        if (key === 'pairDialogue' && before !== S()[key]) decorateAll();
    });
    root.on('input change', '[data-k]', function (event) {
        const s = S();
        let v;
        if (this.type === 'checkbox') v = this.checked;
        else if (this.type === 'radio') { if (!this.checked) return; v = this.value; }
        else if (this.dataset.type === 'number') { v = Number(this.value); if (!Number.isFinite(v)) return; }
        else v = this.value;
        setPath(s, this.dataset.k, v);
        if (this.type === 'checkbox') root.find(`[data-k="${this.dataset.k}"]`).prop('checked', v);
        const k = this.dataset.k;
        if (!chatPinned(k)) save();
        derived();
        if (k === 'viewLang' || k === 'storyLang') promptToCurrent();
        if (k === 'enabled' || k === 'btnPlace' || k.startsWith('btns.')) refreshButtons();
        if (k === 'enabled' || (k === 'pairDialogue' && event.type === 'change')) decorateAll();
        if (k === 'autoTranslate') syncChatAuto();
        if (k === 'notePlace') ctx().chat.forEach((m, i) => { if (isOurs(m) && $(`#chat .mes[mesid="${i}"]`).length) rerender(i); });
    });
    root.on('change', 'input[data-chat-auto]', function () {
        if (!this.checked) return;
        setChatAuto(this.value === 'on' ? true : this.value === 'off' ? false : null);
        syncChatAuto();
        derived();
    });
    hooks.onChatAuto = () => { syncChatAuto(); derived(); };
    root.on('click', '[data-page]', function () {
        showTab(this.dataset.page);
    });
    root.on('click', '.pz-back', () => showTab('home'));
    $('#pz_swap').on('click', () => {
        const s = S();
        if (s.storyLang === 'Auto') { toastr.info('이야기 언어가 “자동 감지”면 바꿀 수 없어요.', 'Prism'); return; }
        [s.storyLang, s.viewLang] = [s.viewLang, s.storyLang];
        if (!chatPinned('storyLang')) save();
        syncForm(); promptToCurrent();
    });

    $('#pz_chat_all').on('click', () => translateChat());
    $('#pz_profile_reload').on('click', fillProfiles);
    $('#pz_diagnostics').on('click', async () => {
        const root = popupSurface('diagnostics');
        const draw = renderActivity(root);
        let queued = 0;
        const live = () => { if (!queued) queued = setTimeout(() => { queued = 0; draw(); }, 300); };
        document.addEventListener('prism:trace', live);
        try { return await showPanel(ctx(), root, { okButton: '닫기' }); }
        finally { document.removeEventListener('prism:trace', live); clearTimeout(queued); }
    });
    $('#pz_test').on('click', async function () {
        const btn = $(this).prop('disabled', true);
        try {
            const out = await callModel(S(), [{ role: 'system', content: 'Reply with exactly: OK' }, { role: 'user', content: 'Say OK.' }], { maxTokens: 50 });
            toastr.success(`응답: ${tidy(out).slice(0, 60)}`, '연결 성공');
        } catch (e) { toastr.error(String(e.message || e), '연결 실패'); } finally { btn.prop('disabled', false); }
    });

    $('#pz_prompt_src, #pz_prompt_lang').on('change', loadPrompt);
    $('#pz_prompt_mode').on('change', function () {
        S().promptModes[promptKey()] = this.value;
        save();
        loadPrompt();
    });
    $('#pz_prompt_text').on('input', function () {
        const key = promptKey(), s = S();
        if (!this.value.trim() || (s.promptModes[key] !== 'append' && this.value === inheritedPrompt().text)) delete s.langPrompts[key];
        else s.langPrompts[key] = this.value;
        save();
        clearTimeout(promptTimer);
        promptTimer = setTimeout(() => { promptBadge(); showPromptLint(); }, 300);
    });
    $('#pz_settings .pz-vars').on('click', '.pz-var', function () {
        const box = document.getElementById('pz_prompt_text');
        const token = `{{${this.dataset.var}}}`;
        const start = box.selectionStart ?? box.value.length;
        box.focus();
        box.setRangeText(token, start, box.selectionEnd ?? start, 'end');
        box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    $('#pz_prompt_reset').on('click', () => { delete S().langPrompts[promptKey()]; save(); loadPrompt(); });
    $('#pz_preview').on('click', openPreview);

    $('#pz_book_open').on('click', () => showTab('collect', 'voices'));
    $('#pz_export').on('click', exportBook);
    $('#pz_import').on('click', () => $('#pz_import_file').trigger('click'));
    $('#pz_import_file').on('change', function () { importBook(this.files?.[0], refreshPanel); this.value = ''; });

    $('#pz_clean').on('click', async () => {
        forEachExtra(x => { if (x.prism?.alt) delete x.prism.alt; });
        await ctx().saveChat(); decorateAll(); refreshStore();
        toastr.success('이전 번역본을 정리했어요.', 'Prism');
    });
    $('#pz_text').on('click', () => downloadTranslations(false));
    $('#pz_history').on('click', () => downloadTranslations(true));
    $('#pz_remove').on('click', async () => {
        const chat = ctx().chat, first = chat[0];
        if (!await confirmPanel('이 채팅의 Prism 번역을 지울까요?', '원문은 그대로예요. 다른 확장이 만든 번역은 건드리지 않아요.')) return;
        if (ctx().chat !== chat || chat[0] !== first) return;
        resetAutoQueue();
        const changed = new Set(chat.filter(m => m.extra?.prism && m.extra.display_text));
        cancelAll('removed');
        forEachExtra(x => { if (x.prism) { delete x.display_text; delete x.prism; } });
        await Promise.all([ctx().saveChat(), redrawRemoved(chat, changed)]);
        if (ctx().chat !== chat || chat[0] !== first) return;
        refreshStore();
        await offerTranslation('채팅 번역을 지웠어요');
    });
    $('#pz_cache_clear').on('click', async () => {
        const first = ctx().chat[0];
        resetAutoQueue();
        await cacheClear();
        refreshStore();
        if (first && ctx().chat[0] === first) await offerTranslation('캐시를 비웠어요', '저장된 번역은 그대로예요.');
        else toastr.success('캐시를 비웠어요.', 'Prism');
    });
}

/* ---------------- prompt preview ---------------- */

async function openPreview() {
    const c = ctx();
    const s = S();
    const last = [...c.chat.keys()].reverse().find(i => !c.chat[i].is_system && !c.chat[i].is_user) ?? c.chat.length - 1;
    const root = popupSurface('preview');
    const render = (id) => {
        const m = c.chat[id];
        if (!m) { root.querySelector('.pz-rows').innerHTML = '<div class="pz-empty">메시지가 없어요.</div>'; return; }
        const { seg, bodies, targets } = translationTargets(m.mes, s.viewLang);
        const groups = requestGroups(bodies, targets);
        const rows = root.querySelector('.pz-rows');
        if (!groups.length) { rows.textContent = '보낼 문장이 없어요 (이미 보는 언어이거나 빈 메시지).'; return; }
        const from = storyLangOf(m.mes), nuance = currentStyle();
        const summary = `<div class="pz-note"><b>메시지 #${id} · 재번역 예상 ${groups.length}회</b>
            <br>캐시를 쓰면 줄어들 수 있고 누락된 줄은 한 번 더 요청해요.
            ${s.polish ? '다듬기가 켜져 있어 초벌 이후 추가 요청이 발생해요.' : '다듬기 꺼짐'}</div>`;
        rows.innerHTML = summary + groups.map((indices, i) => {
            const batchBodies = s.wholeText ? passageBodies(seg, indices) : indices.map(k => bodies[k]);
            const msgs = buildMessages({ source: m.mes, from, to: s.viewLang, nuance, speaker: m.name, mesId: id, batchBodies, passage: s.wholeText });
            const chars = batchBodies.reduce((n, line) => n + line.length, 0);
            return `<details ${i === 0 ? 'open' : ''}><summary>요청 ${i + 1} · 본문 ${chars.toLocaleString()}자 · ${indices.length}줄</summary>`
                + msgs.map(x => `<div class="pz-msg"><div class="pz-msg-role pz-role-${esc(x.role)}">${esc(x.role)}</div><pre>${esc(x.content)}</pre></div>`).join('')
                + '</details>';
        }).join('');
    };
    root.innerHTML = `
        <div class="pz-pop-head"><i class="fa-solid fa-eye"></i><div><b>전송 내용 미리보기</b><small>지금 설정으로 이 메시지를 번역할 때 모델에 가는 내용이에요</small></div></div>
        <label class="pz-row-inline"><span>메시지 번호</span><input class="text_pole pz-mid" type="number" min="0" value="${last}"></label>
        <div class="pz-rows"></div>`;
    root.querySelector('.pz-mid').addEventListener('input', (e) => render(Number(e.target.value)));
    render(last);
    await showPanel(c, root, { okButton: '닫기' });
}

function downloadTranslations(history) {
    const rows = ctx().chat.flatMap((m, id) => isOurs(m) ? [{
        id, name: m.name, text: m.extra.display_text, partial: !!m.extra.prism.p,
        style: m.extra.prism.style?.name, method: m.extra.prism.method, previous: m.extra.prism.alt || [],
    }] : []);
    if (!rows.length) return toastr.info('현재 채팅에 저장된 Prism 번역이 없어요.', 'Prism');
    const text = history ? JSON.stringify(rows, null, 2) : rows.map(row =>
        `#${row.id} ${row.name || ''}${row.partial ? ' (부분 번역)' : ''}\n${row.text}`
            .replace(/<sup>(\[\d+\])<\/sup>/g, '$1').replace(/<br>\s*<small>(\[\d+\][^<]*)<\/small>/g, '\n$1')
    ).join('\n\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: history ? 'application/json' : 'text/plain;charset=utf-8' }));
    link.download = 'Prism-' + new Date().toISOString().replace(/[:.]/g, '-') + (history ? '.json' : '.txt');
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

async function offerTranslation(title, note = '') {
    const messages = ctx().chat.slice();
    if (!messages.length) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'pz-notice';
    dialog.setAttribute('aria-label', title);
    const root = popupSurface('range');
    const max = messages.length - 1;
    root.innerHTML = `<b>${glyph('check')} ${esc(title)}</b>
        ${note ? `<span>${esc(note)}</span>` : ''}
        <button type="button" class="pz-choose">재번역 선택</button>
        <div class="pz-options" hidden>
            <label class="pz-field">이 채팅을 다시 번역할까요?
                <select class="text_pole"><option value="range">범위 지정</option><option value="all">전체</option></select>
            </label>
            <div class="pz-interval">
                <label class="pz-field">시작 번호<input type="number" class="text_pole" min="0" max="${max}" value="0" required></label>
                <label class="pz-field">끝 번호<input type="number" class="text_pole" min="0" max="${max}" value="${max}" required></label>
            </div>
            <small>양끝 번호를 포함해 기존 번역도 다시 요청해요. 보관 개수에 따라 이전 번역이 밀려날 수 있고 API 비용이 발생할 수 있어요. 내 메시지는 번역 설정을 따라요.</small>
        </div>
        <button type="button" class="pz-dismiss" autofocus>확인</button>
        <button type="button" class="pz-run" hidden>재번역</button>`;
    dialog.append(root);
    document.body.append(dialog);
    const find = selector => root.querySelector(selector);
    const mode = find('select');
    const [start, end] = root.querySelectorAll('input');
    let range;
    find('.pz-choose').onclick = () => {
        find('.pz-choose').hidden = true;
        find('.pz-options').hidden = find('.pz-run').hidden = false;
        find('.pz-dismiss').textContent = '하지 않음';
        mode.focus();
    };
    mode.onchange = () => { find('.pz-interval').hidden = mode.value === 'all'; };
    find('.pz-dismiss').onclick = () => dialog.close();
    find('.pz-run').onclick = () => {
        if (mode.value === 'all') range = { first: 0, last: max };
        else {
            if (!start.reportValidity()) return;
            end.min = start.value;
            if (!end.reportValidity()) return;
            range = { first: start.valueAsNumber, last: end.valueAsNumber };
        }
        dialog.close();
    };
    await new Promise(resolve => { dialog.onclose = resolve; dialog.showModal(); });
    dialog.remove();
    if (!range) return;
    if (messages.some((m, i) => ctx().chat[i] !== m)) return toastr.warning('채팅이 바뀌어 요청하지 않았어요.', 'Prism');
    await translateChat(range);
}
