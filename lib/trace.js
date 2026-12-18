// Session-only numeric metadata. Never pass prompts, replies, IDs of chats or exceptions.
const events = [];
let sends = 0;
export function trace(event, id, count) {
    if (event.startsWith('send-')) sends++;
    const entry = { ms: Math.round(performance.now()), at: Date.now(), event, message: Number.isInteger(id) ? id : null,
        ...(Number.isFinite(count) ? { count } : {}) };
    events.push(entry);
    if (events.length > 200) events.shift();
    if (globalThis.document?.dispatchEvent && typeof CustomEvent === 'function') {
        document.dispatchEvent(new CustomEvent('prism:trace', { detail: { ...entry } }));
    }
}
export function report() {
    return JSON.stringify({ version: 'lab.41', translationDispatches: sends, events }, null, 2);
}
