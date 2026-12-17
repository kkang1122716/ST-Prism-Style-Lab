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

// Keep the frame separate from the content. Review can rebuild its rows while open.
export async function showPanel(c, root, options) {
    const dialog = document.createElement('dialog');
    if (!dialog.showModal) {
        const alt = options.altButton ? { customButtons: [{ text: options.altButton, result: 2 }] } : {};
        const result = await new c.Popup(root, c.POPUP_TYPE.TEXT, '', { ...options, ...alt }).show();
        return options.altButton && result === 2 ? 'alt' : result;
    }
    dialog.className = 'pz-panel';
    const compact = root.classList.contains('pz-confirm');
    dialog.classList.toggle('pz-compact', compact);
    const frame = popupSurface('frame');
    const scroll = document.createElement('div');
    scroll.className = 'pz-scroll';
    scroll.tabIndex = 0;
    scroll.autofocus = true;
    scroll.append(root);
    const footer = document.createElement('div');
    footer.className = 'pz-actions';
    const yes = c.POPUP_RESULT.AFFIRMATIVE;
    let result = null;
    function button(label, value) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = label;
        if (value === yes) btn.className = 'pz-primary';
        btn.onclick = () => {
            if (options.onClosing?.({ result: value }) === false) {
                root.querySelector('[role=status]')?.scrollIntoView({ block: 'nearest' });
                return;
            }
            result = value;
            dialog.close();
        };
        footer.append(btn);
    }
    if (options.cancelButton) button(options.cancelButton, false);
    if (options.altButton) button(options.altButton, 'alt');
    button(options.okButton, yes);
    frame.append(scroll, footer);
    dialog.setAttribute('aria-label', root.querySelector('b')?.textContent || 'Prism');
    dialog.append(frame);
    document.body.append(dialog);
    const viewport = window.visualViewport;
    const fit = () => {
        dialog.style.setProperty('--pz-height', (viewport?.height || innerHeight) + 'px');
        dialog.style.top = (viewport?.offsetTop || 0) + 'px';
        dialog.style.bottom = Math.max(0, innerHeight - (viewport?.height || innerHeight) - (viewport?.offsetTop || 0)) + 'px';
    };
    try {
        fit();
        viewport?.addEventListener('resize', fit);
        viewport?.addEventListener('scroll', fit);
        await new Promise(resolve => { dialog.onclose = resolve; dialog.showModal(); });
        return result;
    } finally {
        viewport?.removeEventListener('resize', fit);
        viewport?.removeEventListener('scroll', fit);
        dialog.remove();
    }
}

export function confirmPanel(title, message = '', okButton = '확인', cancelButton = '취소') {
    const root = popupSurface('confirm');
    const heading = document.createElement('b');
    heading.textContent = title;
    root.append(heading);
    if (message) root.append(document.createTextNode(message));
    return showPanel(SillyTavern.getContext(), root, { okButton, cancelButton });
}
