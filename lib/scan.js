import { tidy, parseJsonObject } from './segment.js';

// Freeze the route for this run. Never fall back to translation credentials
// when the user explicitly picked a different endpoint.
export function scanRoute(s) {
    const mode = s.scan.modelMode;
    if (mode === 'profile') {
        if (!s.scan.profileId) throw new Error('수집용 연결 프로필을 골라 주세요.');
        return { apiMode: 'profile', profileId: s.scan.profileId };
    }
    if (mode === 'proxy') {
        if (!s.scanProxy.url.trim() || !s.scanProxy.model.trim()) throw new Error('수집용 API 주소와 모델명을 입력해 주세요.');
        return { apiMode: 'proxy', proxy: { ...s.scanProxy } };
    }
    if (mode && mode !== 'same') throw new Error('수집 모델을 다시 선택해 주세요.');
    return { apiMode: s.apiMode, profileId: s.profileId, profileTemperature: s.profileTemperature, proxy: { ...s.proxy } };
}

// Only repair delimiters outside quoted text. Remember the last complete
// top-level array row so a truncated tail never becomes a made-up record.
function recover(text) {
    const raw = tidy(text);
    const start = raw.indexOf('{');
    if (start < 0) return null;
    const stack = [];
    let quoted = false, out = '', previous = '', checkpoint = 0;
    for (let i = start; i < raw.length; i++) {
        const c = raw[i];
        if (quoted) {
            out += c;
            if (c === '\\' && i + 1 < raw.length) out += raw[++i];
            else if (c === '"') quoted = false;
            continue;
        }
        if (/\s/.test(c)) {
            if (/[0-9a-z.+-]/i.test(previous)) out += c;
            continue;
        }
        if (stack.at(-1) === '[' && ((previous === '}' && c === '{') || (previous === '"' && c === '"'))) out += ',';
        if (c === '"') quoted = true;
        if (c === '[' || c === '{') stack.push(c);
        if (c === ']' || c === '}') {
            if (stack.at(-1) !== (c === ']' ? '[' : '{')) break;
            stack.pop();
            if (previous === ',') out = out.slice(0, -1);
        }
        out += c;
        previous = c;
        if (c === '}' && stack.length === 2 && stack[1] === '[') checkpoint = out.length;
        if (!stack.length) return { data: JSON.parse(out), partial: false };
    }
    if (!checkpoint) return null;
    return { data: JSON.parse(out.slice(0, checkpoint) + ']}'), partial: true };
}

export function parseScan(text, kind = 'both') {
    let result;
    try { result = { data: parseJsonObject(text), partial: false }; }
    catch {
        try { result = recover(text); } catch { /* report below without leaking source text */ }
    }
    if (!result) throw new Error('모델의 JSON 응답이 잘렸거나 형식이 깨졌어요. 한 번에 보낼 자료 분량을 줄여 보세요.');
    const { voices, glossary, setting } = result.data;
    if (kind === 'voices' && !Array.isArray(voices)) throw new Error('응답에 말투 목록이 없어요.');
    if (kind === 'terms' && !Array.isArray(glossary)) throw new Error('응답에 용어 목록이 없어요.');
    const rows = (a = []) => Array.isArray(a) && a.every(row => row && typeof row === 'object' && !Array.isArray(row));
    if ((voices === undefined && glossary === undefined) || (kind !== 'terms' && !rows(voices)) || (kind !== 'voices' && !rows(glossary))) {
        throw new Error('모델이 말투·용어 목록을 올바른 JSON 배열로 보내지 않았어요.');
    }
    return {
        voices: kind === 'terms' ? [] : voices ?? [],
        glossary: kind === 'voices' ? [] : glossary ?? [],
        setting: kind === 'both' ? setting : undefined,
        partial: result.partial,
    };
}
