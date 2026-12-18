// Readable view of the trace: what Prism did for each message, in plain Korean.
import { report } from '../lib/trace.js';
import { ctx, isOurs, recoveryFor, failedBecause, jobs } from './core.js';

const n = x => Number(x ?? 0).toLocaleString('ko-KR');

/** One trace event as a sentence. '' = not worth showing. */
export function describe(event, count) {
    const said = {
        'received': '새 메시지가 도착했어요.',
        'generation-fallback': '생성이 끝났다는 신호만 왔어요. 최종 원문을 최대 8초 기다려요.',
        'auto-disabled-or-excluded': '자동번역이 꺼져 있거나 제외된 메시지라 건너뛰었어요.',
        'settling-change': '원문이 아직 바뀌고 있어서 조금 더 기다려요.',
        'early-superseded': '먼저 보낸 번역을 멈추고, 바뀐 최종 원문으로 다시 보내요.',
        'source-changed-during-request': '번역하는 동안 원문이 바뀌었어요.',
        'local-applied': '받은 번역을 직접 검토하고 무료로 적용했어요.',
        'button': '번역 버튼을 눌렀어요.',
        'manual-confirmed': '확인 창에서 "다시 요청"을 골랐어요.',
        'reuse-confirmed': '확인 창에서 "맞는 줄 적용"을 골랐어요.',
        'duplicate-blocked': '이 원문은 이미 자동번역을 보냈어요. 같은 비용이 두 번 들지 않게 막았어요.',
        'auto-start': '자동번역을 시작해요.',
        'manual-start': '번역을 시작해요.',
        'explicit-redo': '재번역을 시작해요.',
        'send-whole': '전체 글을 모델에 보냈어요. (비용 발생)',
        'send-numbered': '문단에 번호를 붙여 모델에 보냈어요. (비용 발생)',
        'send-retry': '어긋난 줄만 다시 보냈어요. (비용 발생)',
        'prompt-chars': `보낸 프롬프트는 모두 ${n(count)}자예요.`,
        'prompt-reference': `앞 번역 ${n(count)}개를 참고로 함께 보냈어요.`,
        'prompt-reference-chars': count ? `그 앞 번역은 ${n(count)}자예요.` : '',
        'prompt-preset-chars': `프리셋 내용 ${n(count)}자를 함께 보냈어요.`,
        'expected': `원문은 ${n(count)}줄이에요.`,
        'reply': `응답을 받았어요. ${n(count)}줄이에요.`,
        'unwrapped': '응답을 감싼 겉부분을 벗겨 줄 수를 맞췄어요.',
        'line-mismatch': '응답 줄 수가 원문과 달라요.',
        'aligned': `그중 짝이 맞는 ${n(count)}줄은 살렸어요.`,
        'missing': `빠진 ${n(count)}줄을 다시 요청해요.`,
        'auto-retry-blocked': `맞는 줄이 없어 ${n(count)}줄을 자동으로 다시 요청하지 않았어요. (비용 방지)`,
        'cancelled': '응답이 오기 전에 취소되거나 새 요청으로 바뀌었어요.',
        'layout-reused': '번역 대상이 같아 현재 서식에 받은 번역을 적용했어요.',
        'changed-slot': `번역 대상 중 ${n(count)}번째 줄부터 원문이 달라졌어요.`,
        'source-changed': '응답이 오는 동안 원문이 바뀌어서 적용하지 않았어요.',
        'chat-or-swipe-changed': '응답이 오는 동안 채팅이나 스와이프가 바뀌어서 적용하지 않았어요.',
        'skip-language': '이미 보는 언어로 쓰여 있어서 번역하지 않았어요.',
        'no-translatable-text': '번역할 문장이 없어요.',
        'accepted': '번역을 받았어요.',
        'cache-hit': '저장해 둔 번역을 그대로 썼어요. (비용 없음)',
        'display-stored': '번역을 메시지에 적용했어요.',
        'aborted': '취소됐어요.',
        'error': '오류가 났어요.',
    };
    return said[event] ?? '';
}

/** What to do about a failure reason, if anything. */
function advice(why, events) {
    if (/빈 답/.test(why)) return '모델 설정에서 최대 응답 토큰을 올려 주세요. 생각하는 모델은 생각에도 응답 토큰을 써요.';
    if (events.some(e => e.event === 'auto-retry-blocked' || e.event === 'line-mismatch')) return '번역 버튼을 누르면 "맞는 줄 적용"으로 받은 응답을 쓸 수 있어요.';
    if (/원문이 바뀌|스와이프/.test(why)) return '번역 버튼으로 지금 원문을 다시 번역하면 돼요.';
    return '번역 버튼으로 다시 요청할 수 있어요.';
}

/** Where each recent message stands now. */
export function summarize(events, chat = ctx().chat) {
    const ids = [...new Set(events.map(e => e.message).filter(Number.isInteger))].sort((a, b) => b - a).slice(0, 10);
    return ids.map(id => {
        const mine = events.filter(e => e.message === id);
        const sends = mine.filter(e => e.event.startsWith('send-')).length;
        const m = chat?.[id];
        let state, tone, why = '', todo = '';
        if (jobs.has(id)) { state = '번역 중'; tone = 'busy'; }
        else if (m && isOurs(m)) { state = '번역 적용됨'; tone = 'ok'; }
        else if (mine.some(e => e.event === 'auto-disabled-or-excluded') && !sends) { state = '자동번역 대상 아님'; tone = 'idle'; }
        else if (mine.some(e => ['skip-language', 'no-translatable-text'].includes(e.event))) { state = '번역할 필요 없음'; tone = 'idle'; }
        else if (!sends && !mine.some(e => /start|duplicate/.test(e.event))) { state = '기다리는 중'; tone = 'busy'; }
        else {
            state = '번역이 적용되지 않음'; tone = 'bad';
            why = failedBecause(id, m?.mes) || (mine.some(e => e.event === 'duplicate-blocked') ? '이미 보낸 자동번역이 있어서 다시 보내지 않았어요.' : '');
            todo = recoveryFor(id, m, true) ? '번역 버튼에서 받은 번역을 무료로 검사하고 직접 적용할 수 있어요.' : advice(why, mine);
        }
        return { id, state, tone, sends, why, todo };
    });
}

const clock = at => at ? new Date(at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';

/** Fill `root` with the activity view; returns a function that redraws it. */
export function renderActivity(root) {
    root.innerHTML = `<b>번역 작업 기록</b>
        <small>페이지를 연 뒤 Prism이 한 일을 최근 200건까지 보여요. 새로고침하면 사라져요. 이 창을 열어 둔 동안 바로바로 갱신돼요.</small>
        <div class="pz-activity-now"></div>
        <details class="pz-activity-log" open><summary>자세한 순서</summary><ol></ol></details>
        <button type="button" class="menu_button pz-wide">진단 JSON 저장 (문제 보낼 때)</button>`;
    const draw = () => {
        const log = report();
        const { events } = JSON.parse(log);
        const now = root.querySelector('.pz-activity-now');
        const rows = summarize(events);
        now.replaceChildren(...(rows.length ? rows : [null]).map(r => {
            const div = document.createElement('div');
            if (!r) { div.textContent = '아직 기록이 없어요. 메시지가 오거나 번역 버튼을 누르면 여기에 나와요.'; return div; }
            div.className = 'pz-activity-row pz-' + r.tone;
            const head = document.createElement('b');
            head.textContent = `#${r.id} · ${r.state}${r.sends ? ` · 모델 요청 ${r.sends}회` : ''}`;
            div.append(head);
            for (const line of [r.why, r.todo && '→ ' + r.todo]) if (line) {
                const p = document.createElement('div');
                p.textContent = line;
                div.append(p);
            }
            return div;
        }));
        const list = root.querySelector('ol');
        list.replaceChildren(...events.slice().reverse().map(e => ({ e, text: describe(e.event, e.count) })).filter(x => x.text).map(({ e, text }) => {
            const li = document.createElement('li');
            li.textContent = `${clock(e.at)}  ${e.message != null ? '#' + e.message + '  ' : ''}${text}`;
            return li;
        }));
        root.querySelector('button').onclick = () => {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([log], { type: 'application/json' }));
            a.download = 'Prism-diagnostics.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 30000);
        };
    };
    draw();
    return draw;
}
