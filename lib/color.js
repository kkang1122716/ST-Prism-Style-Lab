// Reading the active theme's colours.

/** [r, g, b] from "#rgb", "#rrggbb(aa)", "rgb(...)" or "rgba(...)"; null when it can't be read. */
export function parseColor(text) {
    const t = String(text || '').trim().toLowerCase();
    let m = t.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
        let h = m[1];
        if (h.length === 3 || h.length === 4) h = [...h.slice(0, 3)].map(c => c + c).join('');
        if (h.length !== 6 && h.length !== 8) return null;
        return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
    }
    m = t.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/);
    if (m) return [m[1], m[2], m[3]].map(v => Math.max(0, Math.min(255, Number(v))));
    return null;
}

/** True when the theme's text is light, so the panel should be dark. Unknown counts as dark (SillyTavern's default). */
export function textIsLight(text) {
    const c = parseColor(text);
    if (!c) return true;
    const [r, g, b] = c.map(v => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3;
}
