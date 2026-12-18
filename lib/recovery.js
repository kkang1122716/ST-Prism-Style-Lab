import { acceptLine, assemble, statusBody, suspicious } from './segment.js';
import { attachNotes, extractNotes, stripMarks, toMarked } from './notes.js';

// Convert the per-line numbering in stored previews back to passage numbering.
export function previewDraft(bodies) {
    const definitions = [];
    const lines = bodies.map(body => {
        const { text, notes } = toMarked(body);
        const ids = new Map();
        for (const [id, note] of notes) {
            const next = definitions.length + 1;
            definitions.push('[^' + next + '] ' + note);
            ids.set(id, next);
        }
        return text.replace(/\[\^(\d+)\]/g, (mark, id) => ids.has(+id) ? '[^' + ids.get(+id) + ']' : mark);
    });
    return [...lines, ...definitions].join('\n');
}

// Local structure check only. Rebuild from the current source so code, blank
// lines and excluded fields never come from an untrusted model response.
export function inspectDraft(seg, targets, draft) {
    const { text, notes } = extractNotes(draft);
    const lines = text.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    const count = '원문 ' + targets.length + '줄 · 번역 ' + lines.length + '줄';
    if (!targets.length || targets.length !== lines.length) return { error: count + ' · 빈 줄을 제외하고 한 줄씩 맞춰 주세요.' };
    const bodies = seg.slots.map(s => s.body);
    const warnings = [];
    for (const [i, k] of targets.entries()) {
        const slot = seg.slots[k];
        const line = lines[i];
        const prefix = (i + 1) + '번째 줄 · ';
        if (/^\[#\d+\]/.test(line)) return { error: prefix + '줄 번호를 지워 주세요.' };
        if ([...line.matchAll(/\[\^\s*(\d+)\s*\]/g)].some(m => !notes.has(+m[1]))) return { error: prefix + '역주 설명이 빠졌어요.' };
        const value = statusBody(slot, line);
        const ok = value && stripMarks(value).trim() && acceptLine(slot.body, value);
        if (!ok) return { error: prefix + '태그, 변수, 항목명이나 빈 내용을 확인하세요.' };
        if (suspicious(slot.body, stripMarks(ok))) warnings.push(i + 1);
        bodies[k] = attachNotes(ok, notes);
    }
    return { text: assemble(seg, bodies), message: count + ' · 형식 일치' +
        (warnings.length ? ' · 유난히 긴 줄 ' + warnings.join(', ') : '') };
}
