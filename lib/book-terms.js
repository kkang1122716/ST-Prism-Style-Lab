import { termSources } from './glossary.js';

const hangul = /[가-힣]/;
const han = /^\p{Script=Han}+$/u;
const korean = /^[가-힣]{3}$/;
const norm = s => s.normalize('NFC').replace(/\s+/g, '').toLowerCase();

// Drop only redundant forms in stored data. Keep hand-written cross-language
// mappings, including explicitly entered Korean -> foreign forms.
export function cleanTerms(rows, { target = '', story = '', voices = [], collecting = false } = {}) {
    const terms = [], shortNames = new Map();
    const speakers = voices.map(v => [v.name, ...termSources({ src: v.aliases })]);
    const seen = new Set();
    for (const g of rows) {
        const dst = g.dst?.trim();
        if (!dst || !g.src?.trim()) {
            if (!collecting) terms.push(g);
            continue;
        }
        const forms = termSources(g).filter(x => norm(x) !== norm(dst)
            && !(collecting && target === 'Korean' && hangul.test(x) && hangul.test(dst)));
        // A name may be present only in a voice card, while the glossary repeats
        // its translation. Use an attested spelling from the same speaker.
        if (target === 'Korean' && korean.test(dst)) {
            for (const names of speakers) {
                if (!names.includes(dst)) continue;
                for (const n of names) {
                    if (han.test(n) && n.length === 3 && story.includes(n) && !forms.includes(n)) forms.push(n);
                }
            }
            for (const n of forms) {
                if (!han.test(n) || n.length !== 3 || !speakers.some(names => names.includes(dst) && (names.includes(dst.slice(1)) || names.includes(n.slice(1))))) continue;
                const short = n.slice(1);
                if (!story.includes(n) || !story.replaceAll(n, '').includes(short)) continue;
                if (!shortNames.has(short)) shortNames.set(short, new Set());
                shortNames.get(short).add(dst.slice(1));
            }
        }
        if (!forms.length) continue;
        if (story) forms.sort((a,b) => Number(story.includes(b)) - Number(story.includes(a)));
        terms.push({ src: forms.join(', '), dst });
        for (const f of forms) seen.add(f);
    }
    for (const [src, names] of shortNames) {
        if (names.size === 1 && !seen.has(src)) terms.push({ src, dst: [...names][0] });
    }
    return terms;
}

// During input translation, use the first spelling in the requested script.
// Explicit forward entries win. Omit ambiguous reverse mappings.
export function directionalTerms(rows = [], from, to) {
    if (to === 'Korean') return rows.map(g => ({
        ...g, src: termSources(g).filter(x => norm(x) !== norm(g.dst || '')).join(', '),
    }));
    if (from !== 'Korean' || !to) return rows;
    const matches = s => to.startsWith('Chinese') ? han.test(s)
        : to === 'English' ? /^[\p{Script=Latin}\s.'’-]+$/u.test(s)
        : to === 'Japanese' && /[ぁ-ヿ]/u.test(s);
    const direct = [], reverse = new Map();
    for (const g of rows) {
        if (!g.dst) continue;
        const forms = termSources(g);
        if (matches(g.dst)) {
            for (const src of forms) if (hangul.test(src)) direct.push({ src, dst: g.dst });
        }
        const dst = forms.find(matches);
        if (!hangul.test(g.dst) || !dst) continue;
        if (!reverse.has(g.dst)) reverse.set(g.dst, dst);
        else if (reverse.get(g.dst) !== dst) reverse.set(g.dst, null);
    }
    const explicit = new Set(direct.map(g => g.src));
    for (const [src, dst] of reverse) if (dst && !explicit.has(src)) direct.push({ src, dst });
    return direct;
}
