// Popup content lives outside the settings drawer. Copy only the active palette.
export function popupSurface(kind) {
    const el = document.createElement('div');
    const panel = document.getElementById('pz_settings');
    const theme = ['glass', 'soft', 'flat'].find(t => panel?.classList.contains('pz-t-' + t)) || 'glass';
    const mode = panel?.classList.contains('pz-dark') ? 'dark' : 'light';
    el.className = `pz-pop pz-${kind} pz-t-${theme} pz-${mode}`;
    for (const prop of ['--pz-label', '--pz-caption']) {
        const value = panel?.style.getPropertyValue(prop);
        if (value) el.style.setProperty(prop, value);
    }
    return el;
}
