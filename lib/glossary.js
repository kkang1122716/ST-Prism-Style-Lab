// A row groups spellings of ONE expression. Speaker aliases are a separate index.
export function termSources(g) {
    return String(g?.src || '').split(/[,，、;；\n]/).map(x => x.trim()).filter(Boolean);
}

const key = x => x.toLowerCase();
const han = /^\p{Script=Han}+$/u;
// These title endings are written identically in simplified and traditional
// characters. A surname plus 公 cannot be a script variant of a given name.
const titleEnding = /(?:公|侯|王|君|大人|先生|夫人)$/u;
function compatibleSpelling(source, variant) {
    if (!han.test(source) || !han.test(variant)) return true;
    return [...source].length === [...variant].length
        && source.match(titleEnding)?.[0] === variant.match(titleEnding)?.[0];
}

const unique = forms => [...new Map(forms.map(x => [key(x), x])).values()];

/** Only the rows the reader explicitly selected may be combined. */
export function compactGlossary(list, selected) {
    const rows = list.filter((_, i) => selected?.has(i));
    const dst = rows[0]?.dst.trim();
    if (rows.length < 2 || !dst || rows.some(g => g.dst.trim() !== dst || !termSources(g).length)) {
        return { glossary: list, merged: 0 };
    }
    const src = unique(rows.flatMap(termSources)).join(', ');
    const glossary = list.flatMap((g, i) => !selected.has(i) ? [g] : g === rows[0] ? [{ src, dst }] : []);
    return { glossary, merged: rows.length - 1 };
}

/**
 * Import by source spelling. A partial correction must leave its former neighbours
 * intact. Preserve the first matching row's position when splitting an old group.
 */
export function mergeTerms(current, incoming, overwrite) {
    const owners = new Map();
    current.forEach((g, i) => {
        for (const x of termSources(g)) if (!owners.has(key(x))) owners.set(key(x), i);
    });
    const claimed = new Set(), inserts = new Map();
    let added = 0, updated = 0;
    for (const g of incoming) {
        const dst = String(g?.dst || '').trim();
        if (!dst) continue;
        const forms = unique(termSources(g)).filter(x =>
            !claimed.has(key(x)) && (overwrite || !owners.has(key(x))));
        if (!forms.length) continue;
        let index = current.length;
        for (const x of forms) {
            claimed.add(key(x));
            index = Math.min(index, owners.get(key(x)) ?? current.length);
        }
        const src = forms.join(', ');
        if (!inserts.has(index)) inserts.set(index, []);
        inserts.get(index).push({ src, dst });
        if (index === current.length) added++;
        else if (current[index].src !== src || current[index].dst !== dst) updated++;
    }
    const glossary = [];
    current.forEach((g, i) => {
        glossary.push(...(inserts.get(i) || []));
        const original = termSources(g);
        const rest = original.filter(x => !claimed.has(key(x)));
        if (rest.length === original.length) glossary.push(g);
        else if (rest.length) glossary.push({ ...g, src: rest.join(', ') });
    });
    glossary.push(...(inserts.get(current.length) || []));
    return { glossary, added, updated };
}

// The model gets a separate field for alternate spellings. A legacy comma list
// can mix several addresses and has no trustworthy per-form rendering.
export function scanTerms(rows) {
    const terms = [];
    let skipped = 0;
    // Explicit standalone entries take precedence over inferred variants,
    // independent of the order in which the model listed them.
    const primary = new Set((rows || []).filter(g => g?.dst && termSources(g).length === 1)
        .map(g => key(termSources(g)[0])));
    for (const g of rows || []) {
        const forms = termSources(g);
        if (forms.length !== 1 || !String(g?.dst || '').trim()) { skipped++; continue; }
        const variants = Array.isArray(g.spellings) ? g.spellings : [];
        for (const v of variants) {
            if (typeof v !== 'string' || termSources({ src: v }).length !== 1) continue;
            const spelling = v.trim();
            if (primary.has(key(spelling))) continue;
            if (!compatibleSpelling(forms[0], spelling)) continue;
            forms.push(spelling);
        }
        terms.push({ src: unique(forms).join(', '), dst: g.dst });
    }
    return { terms, skipped };
}

/** A shorter form only counts if it also occurs outside the longer expression. */
export function matchingTerms(glossary, text) {
    const source = text.toLowerCase();
    const matches = [];
    for (const g of glossary || []) {
        if (!g.dst?.trim()) continue;
        for (const src of termSources(g)) {
            const needle = key(src);
            if (source.includes(needle)) matches.push({ src, needle, dst: g.dst.trim() });
        }
    }
    const covered = new Uint8Array(source.length);
    return matches.sort((a, b) => b.needle.length - a.needle.length).filter(({ needle }) => {
        let found = false;
        for (let at = source.indexOf(needle); at >= 0; at = source.indexOf(needle, at + needle.length)) {
            const end = at + needle.length;
            if (covered.subarray(at, end).some(Boolean)) continue;
            covered.fill(1, at, end);
            found = true;
        }
        return found;
    });
}
