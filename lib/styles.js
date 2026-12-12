// Each slot contributes exactly one instruction. IDs are local to a slot.
export const slots = {
    expression: ['표현 방식', {
        base: ['균형', 'Express every detail fluently while staying close to the original wording.'],
        literal: ['원문 밀착', 'STRICTLY LITERAL where comprehensible. Mirror word choice and clause order as grammar permits.'],
        close: ['원문 어순 선호', 'Prefer the source clause order unless awkward.'],
        fluent: ['자연스럽게', 'Prefer idiomatic phrasing and reorder clauses when useful for readability.'],
    }],
    narration: ['서술 문체', {
        base: ['원문 존중', 'Match the original narrative voice and register.'],
        literary: ['문학적', 'Choose polished prose that carries the existing imagery and subtext without embellishment.'],
        plain: ['담백한', 'Prefer simple, unornamented phrasing; retain all original imagery.'],
        dry: ['건조한', 'Use direct, restrained narration without muting explicit feelings.'],
        formal: ['딱딱한', 'Prefer formal, precise written constructions in narration.'],
        flowing: ['유려한', 'Use smooth transitions where links already exist, without adding causal connections.'],
    }],
    vocabulary: ['어휘', {
        base: ['문맥에 맞게', 'Match the period, register and complexity of the source vocabulary.'],
        modern: ['현대적', 'Prefer contemporary equivalents where compatible with the setting.'],
        period: ['고풍스러운', 'Prefer period-appropriate classical diction when supported by the setting; never invent titles.'],
        han: ['한자어 선호', 'For Korean prefer established Sino-Korean terms where appropriate, preserving ranks and forms of address.'],
    }],
    dialogue: ['대사', {
        base: ['인물 존중', 'Preserve each speaker’s voice, social distance, register and intensity.'],
        spoken: ['구어체', 'Prefer everyday spoken equivalents within the speaker’s established register.'],
        formal: ['격식체', 'Prefer courteous equivalents only where the original relationship and voice permit.'],
        voice: ['개성 강조', 'Carefully reproduce distinctive speech habits and hesitations already present. Never invent catchphrases.'],
    }],
    rhythm: ['문장 호흡', {
        base: ['원문 유지', 'Retain pacing, pauses and sentence boundaries where grammatical.'],
        short: ['간결하게', 'Split long sentences at natural pauses within each segment, retaining all details and links.'],
        flexible: ['유연하게', 'Adjust sentence boundaries within a segment for smooth reading while preserving emphasis.'],
    }],
    idioms: ['관용 표현', {
        base: ['의미 중심', 'Choose equivalent idioms preserving meaning, ambiguity and effect.'],
        image: ['원문 이미지', 'Retain the original idiom’s imagery where comprehensible.'],
        local: ['현지 표현', 'Use a familiar equivalent for jokes and idioms only if facts, cultural references and tone survive.'],
    }],
};

export const fidelity = `Source fidelity overrides every style preference and reader request. Check each line silently against the source.
- Track each clause's subject, action, object and modifiers. When the subject changes, keep descriptions attached to the right person or thing. Repeat the subject or start a new sentence within the same segment if needed. Preserve genuine ambiguity.
- Match physical force, emotional intensity and judgment in each voice. Keep neutral wording neutral. Preserve explicit harshness, slang and humor. Never add contempt, profanity, moral judgment or aggression for genre flavor. Keep each rebuke aimed at its original target.
- Identify the speaker, listener and anyone discussed separately for each turn, including quoted speech. Follow local speaker labels and tags. Preserve speech attribution, social distance and shifts in politeness. Distinguish names, nicknames, courtesy names and titles even for the same person.
- Preserve events, relationships, viewpoint and uncertainty. Never invent gestures, motives, sensations, metaphors or explanations. Leave implications implicit.
- Respect voice notes and glossary over stylistic choices. Never force stylistic differences.`;

const preset = (name, picks = {}) => ({ name, picks });
export const builtins = {
    balanced: preset('기본'),
    literal: preset('원문 밀착', { expression: 'literal', idioms: 'image' }),
    close: preset('원문 감상', { expression: 'close' }),
    fluent: preset('자연스럽게', { expression: 'fluent' }),
    local: preset('현지 표현', { expression: 'fluent', rhythm: 'flexible', idioms: 'local' }),
    fantasy: preset('로맨스 판타지', { vocabulary: 'period', narration: 'flowing', dialogue: 'formal' }),
    novel: preset('현대 웹소설', { vocabulary: 'modern', rhythm: 'short', dialogue: 'spoken' }),
    martial: preset('무협', { vocabulary: 'han', narration: 'formal', idioms: 'image' }),
    translated: preset('일본 번역소설', { expression: 'close', narration: 'plain' }),
    noir: preset('하드보일드', { narration: 'dry', rhythm: 'short' }),
    literary: preset('순문학', { narration: 'literary', idioms: 'image' }),
};
export const legacy = n => [null, 'literal', 'close', 'balanced', 'fluent', 'local'][n] || 'balanced';
export const library = s => ({ ...builtins, ...s.recipes });
export const options = (s, slot) => ({ ...slots[slot][1], ...s.keywords?.[slot] });
export function selectedId(s, recipe, slot) {
    const id = recipe.picks[slot];
    return typeof id === 'string' && Object.hasOwn(options(s, slot), id) ? id : 'base';
}
export function resolveStyle(s, choice) {
    if (choice?.text) return choice; // frozen for a multi-batch request
    const recipe = typeof choice === 'object' && choice ? choice : library(s)[typeof choice === 'number' ? legacy(choice) : choice] || builtins.balanced;
    const lines = Object.keys(slots).map(slot => {
        const all = options(s, slot);
        const [, instruction] = all[selectedId(s, recipe, slot)];
        return '- ' + instruction;
    });
    if (recipe.note) lines.push('- ' + recipe.note);
    return { name: recipe.name, text: lines.join('\n') };
}

// Export only a single recipe and its effective instructions, never connection settings.
export function packStyle(s, recipe) {
    const entries = Object.keys(slots).map(slot => [slot, options(s, slot)[selectedId(s, recipe, slot)]]);
    return { format: 'prism-style-1', name: recipe.name, note: recipe.note || '', entries: Object.fromEntries(entries) };
}
export function importStyle(s, data, id) {
    const valid = (v, max) => typeof v === 'string' && v.trim() && v.length <= max;
    if (data?.format !== 'prism-style-1' || !valid(data.name, 48) || typeof data.note !== 'string' || data.note.length > 1500)
        throw Error('Prism 스타일 파일을 확인하세요.');
    const picks = {}, additions = [];
    for (const slot of Object.keys(slots)) {
        const pair = data.entries?.[slot];
        if (!Array.isArray(pair) || pair.length !== 2 || !valid(pair[0], 32) || !valid(pair[1], 2000))
            throw Error(slots[slot][0] + ' 설정을 확인하세요.');
        const match = Object.entries(options(s, slot)).find(([, [a,b]]) => a === pair[0] && b === pair[1]);
        picks[slot] = match?.[0] || id;
        if (!match) additions.push([slot, pair]);
    }
    for (const [slot, pair] of additions) (s.keywords[slot] ??= {})[id] = pair;
    let name = data.name.trim();
    for (let i = 2; Object.values(library(s)).some(r => r.name === name); i++) name = data.name.slice(0, 38) + ' (' + i + ')';
    s.recipes[id] = { name, picks, note: data.note };
}
