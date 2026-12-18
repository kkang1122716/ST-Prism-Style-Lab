// Translator's notes (역주). Pure functions, no SillyTavern dependencies.
//
// The model marks a word with [^1] inside its segment line, and after all segment lines
// writes the notes as "[^1] explanation". Each note is attached to the line that uses its
// marker, so a translated line stays one line and the 1:1 line layout is kept:
//
//   그는 단전<sup>[1]</sup>에 기를 모았다.<br><small>[1] 단전: 배꼽 아래, 기를 모으는 자리.</small>
//
// <br> breaks the line on screen without adding a line to the text. The notes live only in
// the shown translation (extra.display_text): the chat model reads the source (mes), and the
// earlier passages sent with a translation request have their notes removed.

const NOTE_LINE = /^\s*(?:[-*]\s*)?\[\^\s*(\d+)\s*\]\s*[:：.)\-–—]?\s*(.+?)\s*$/;
const NOTE_HEADER = /^\s*(?:#+\s*)?(?:\*\*)?\s*(?:역주|각주|주석|訳注|译注|譯注|脚注|translator'?s? notes?|notes?|footnotes?)\s*(?:\*\*)?\s*[:：]?\s*(?:\*\*)?\s*$/i;
const SEPARATOR = /^\s*(?:-{3,}|\*{3,}|_{3,}|={3,})\s*$/;
const MARK = /\s*\[\^\s*(\d+)\s*\]/g;

/** Rendered note markers and the note block at the end of a line. */
const SHOWN_MARK = /<sup>\[\d+\]<\/sup>/g;
const SHOWN_BLOCK = /(?:<br>\s*<small>\[\d+\][^<]*<\/small>\s*)+$/;

/**
 * Take the note lines out of a model reply.
 * @param {string} reply
 * @returns {{ text: string, notes: Map<number, string> }} the reply without note lines, and
 *   note number -> note text
 */
export function extractNotes(reply) {
    const notes = new Map();
    const keep = [];
    const lines = String(reply ?? '').replace(/\r\n?/g, '\n').split('\n');
    for (const line of lines) {
        const m = line.match(NOTE_LINE);
        if (m && !/^\s*\[#/.test(line)) { notes.set(Number(m[1]), cleanNote(m[2])); continue; }
        keep.push(line);
    }
    // Header and separator lines only go when there were notes ("역주:", "---").
    const text = notes.size ? keep.filter(l => !NOTE_HEADER.test(l) && !SEPARATOR.test(l)).join('\n') : keep.join('\n');
    return { text, notes };
}

/** Note text is shown as plain text: no tags, no line breaks. */
function cleanNote(t) {
    return String(t ?? '').replace(/<[^>]*>/g, '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
}

/** Remove raw [^n] markers (before checking a line, or when notes are off). */
export const stripMarks = (t) => String(t ?? '').replace(/\s*\[\^\s*\d+\s*\]/g, '');

/**
 * Turn one accepted line with [^n] markers into its shown form, numbering its notes from 1.
 * Markers with no note are dropped, and so are notes whose marker is not in the line.
 * @param {string} line accepted translated line
 * @param {Map<number,string>} notes from extractNotes
 */
export function attachNotes(line, notes) {
    const used = [];
    let text = String(line ?? '').replace(MARK, (_, n) => {
        const note = cleanNote(notes?.get(Number(n)));
        if (!note) return '';
        let i = used.findIndex(u => u.n === Number(n));
        if (i < 0) { used.push({ n: Number(n), note }); i = used.length - 1; }
        return `<sup>[${i + 1}]</sup>`;
    });
    if (!used.length) return text;
    return text + used.map((u, i) => `<br><small>[${i + 1}] ${u.note}</small>`).join('');
}

/**
 * A shown line back in the form the model writes: [^n] markers in the text and the notes
 * apart, so the line can be revised and its notes put back with attachNotes.
 * @returns {{ text: string, notes: Map<number,string> }}
 */
export function toMarked(line) {
    const notes = new Map();
    const s = String(line ?? '');
    const block = s.match(SHOWN_BLOCK)?.[0] || '';
    for (const m of block.matchAll(/<small>\[(\d+)\]\s*([^<]*)<\/small>/g)) notes.set(Number(m[1]), m[2].trim());
    const text = s.slice(0, s.length - block.length).replace(/<sup>\[(\d+)\]<\/sup>/g, (all, n) => (notes.has(Number(n)) ? `[^${n}]` : all));
    return { text, notes };
}

/** A shown line without its notes: what the line itself says. */
export function withoutNotes(line) {
    return String(line ?? '').replace(SHOWN_BLOCK, '').replace(SHOWN_MARK, '');
}

/** Whole text (several lines) without notes, for the earlier passages sent as reference. */
export function textWithoutNotes(text) {
    return String(text ?? '').split('\n').map(withoutNotes).join('\n');
}

/**
 * Footnote layout for one rendered message: number the markers across the whole message
 * and either keep notes inline or list them at the end. Works on the DOM only, so the stored translation
 * keeps its one-line-per-source-line form (each line still carries its own notes).
 * @param {Element} box the message text element
 * @returns {number} how many notes were moved
 */
export function gatherFootnotes(box, inline = false) {
    if (!box || box.querySelector(':scope > .pz-footnotes')) return 0;
    if (!box.querySelector('small')) return 0;          // no notes in this message
    const isMark = (e) => e.tagName === 'SUP' && /^\[\d+\]$/.test(e.textContent.trim());
    const isNote = (e) => e.tagName === 'SMALL' && /^\[\d+\]\s/.test(e.textContent.trim());
    const list = [];
    // One rendered message may combine cached lines, multiple translations and
    // old saves. Compare explanations before assigning visible numbers.
    const seen = new Set();
    // Markers wait for their note (it follows at the end of the same line). Markers with no
    // note, such as the story's own footnote numbers, are left as they are.
    // A line ends at a block or at a <br> that is not followed by a note: markers of an
    // earlier line never pair with a later line's note.
    let local = new Map(), afterNote = false, n = 0;
    const nextEl = (e) => { let x = e.nextSibling; while (x && x.nodeType === 3 && !x.textContent.trim()) x = x.nextSibling; return x; };
    const skip = [...box.querySelectorAll('.pz-orig, .pz-acts, .pz-footnotes')];
    for (const e of box.querySelectorAll('p, li, blockquote, h1, h2, h3, h4, h5, h6, br, sup, small')) {
        if (skip.length && skip.some(x => x.contains(e))) continue;
        if (e.tagName === 'BR') {
            const x = nextEl(e);
            if (!(x?.nodeType === 1 && isNote(x))) { local = new Map(); afterNote = false; }
            continue;
        }
        if (e.tagName !== 'SUP' && e.tagName !== 'SMALL') { local = new Map(); afterNote = false; continue; }
        if (isMark(e)) {
            if (afterNote) { local = new Map(); afterNote = false; }   // next line numbers from 1 again
            const i = Number(e.textContent.trim().slice(1, -1));
            if (!local.has(i)) local.set(i, []);
            local.get(i).push(e);
        } else if (isNote(e)) {
            afterNote = true;
            const m = e.textContent.trim().match(/^\[(\d+)\]\s*([\s\S]*)$/);
            const own = local.get(Number(m[1]));
            if (!own?.length) continue;
            local.delete(Number(m[1]));
            const key = m[2].normalize('NFC').replace(/\s+/g, ' ').trim().replace(/[.。]$/, '');
            const duplicate = seen.has(key);
            for (const marker of own.slice(duplicate ? 0 : 1)) marker.remove();
            if (!duplicate) {
                seen.add(key);
                const marker = own[0];
                const g = ++n;
                marker.textContent = `[${g}]`;
                marker.classList.add('pz-fn');
                marker.title = m[2];
                if (inline) {
                    e.textContent = `[${g}] ${m[2]}`;
                    continue;
                }
                list.push({ g, text: m[2] });
            }
            const br = e.previousSibling?.nodeType === 3 && !e.previousSibling.textContent.trim() ? e.previousSibling.previousSibling : e.previousSibling;
            if (br?.tagName === 'BR') br.remove();
            e.remove();
        }
    }
    if (inline) return n;
    if (!list.length) return 0;
    const div = box.ownerDocument.createElement('div');
    div.className = 'pz-footnotes';
    div.innerHTML = '<div class="pz-fn-head">역주</div>';
    for (const { g, text } of list.sort((a, b) => a.g - b.g)) {
        const row = box.ownerDocument.createElement('div');
        row.className = 'pz-fn-row';
        const num = box.ownerDocument.createElement('b');
        num.textContent = `[${g}]`;
        row.append(num, ' ', text);
        div.append(row);
    }
    box.append(div);
    return list.length;
}

/** True when a shown line carries notes. */
export const hasNotes = (line) => SHOWN_BLOCK.test(String(line ?? ''));

// Fill only unambiguous source/target pairs after cache lookup, never in the source.
// 一刻 alone can mean "a moment", and Korean 일각 can also mean "one side".
const termNotes = {
    일각: [/一刻[钟鐘]/, '일각(一刻)은 약 15분을 가리키는 시간 단위다.'],
    단전: [/丹田/, '단전(丹田)은 무공을 수련할 때 기를 모은다고 여기는 몸속의 자리다.'],
    경맥: [/[经經]脉|經脈/, '경맥(經脈)은 한의학에서 기혈이 흐른다고 보는 통로다.'],
    경공: [/[轻輕]功/, '경공(輕功)은 몸을 가볍게 해 빠르게 움직이는 무공이다.'],
    내공: [/[内內]功/, '내공(內功)은 수련으로 몸 안에 쌓은 힘을 이른다.'],
    장문인: [/掌[门門]人/, '장문인(掌門人)은 한 문파를 이끄는 수장이다.'],
    사숙: [/[师師]叔/, '사숙(師叔)은 스승의 사제, 곧 같은 문하에서 스승보다 후배인 남자를 이른다.'],
    사백: [/[师師]伯/, '사백(師伯)은 스승과 같은 문하에서 스승보다 선배인 남자를 이른다.'],
    현령: [/[县縣]令/, '현령(縣令)은 현의 행정을 맡은 지방관이다.'],
    포쾌: [/捕快/, '포쾌(捕快)는 관아에서 범인을 잡는 일을 맡던 사람이다.'],
    은자: [/[银銀]子/, '은자(銀子)는 돈으로 쓰는 은을 가리킨다.'],
    전음입밀: [/[传傳]音入密/, '전음입밀(傳音入密)은 특정 상대에게만 목소리를 전하는 무협 속 기술이다.'],
    주화입마: [/走火入魔/, '주화입마(走火入魔)는 무공 수련이 잘못되어 몸이나 정신에 이상이 생기는 상태다.'],
};
[...'자축인묘진사오미신유술해'].forEach((branch, i) => {
    const han = '子丑寅卯辰巳午未申酉戌亥'[i];
    const hour = h => (h < 12 ? '오전 ' : '오후 ') + (h % 12 || 12) + '시';
    const start = (2 * i + 23) % 24, end = 2 * i + 1;
    const range = i === 0 ? '밤 11시부터 이튿날 오전 1시' : hour(start) + '부터 ' + (i === 6 ? hour(end) : (end % 12 || 12) + '시');
    termNotes[branch + '시'] = [new RegExp(han + '[时時]'), branch + '시(' + han + '時)는 오늘날의 ' + range + ' 무렵이다.'];
});
const termPattern = new RegExp(String.raw`<[^>]*>|\{\{.*?\}\}|` + '`[^`]*`' + String.raw`|https?:\/\/\S+|(?<![가-힣])(${Object.keys(termNotes).join('|')})(?=[^가-힣]|$|에서|에|을|를|은|는|이|가|의|만|도|쯤|간|후|전|으로|로|부터|까지|마다|보다|이나|째|이라|이다|와|과|께|님)`, 'g');

export function supplementTimeNotes(sources, lines) {
    const seen = new Set();
    return lines.map((line, i) => {
        if (!line) return line;
        const { text, notes } = toMarked(line);
        const source = sources[i].replace(/<[^>]*>|\{\{.*?\}\}|`[^`]*`/g, '');
        const marked = text.replace(termPattern,
            (match, word, index) => {
                if (!word || seen.has(word)) return match;
                const [pattern, meaning] = termNotes[word];
                if (!pattern.test(source)) return match;
                seen.add(word);
                const suffix = text.slice(index + match.length);
                if (/^\[\^\d+\]/.test(suffix)) return match;
                const id = Math.max(0, ...notes.keys()) + 1;
                notes.set(id, meaning);
                return word + '[^' + id + ']';
            });
        return marked === text ? line : attachNotes(marked, notes);
    });
}
