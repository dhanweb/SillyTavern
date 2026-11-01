/** Shared by the Node broker and the browser; no host/runtime imports. */
function stable(value) {
    if (value?.toJSON) value = value.toJSON();
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, stable(value[key])]));
    }
    return value;
}
export async function fingerprint(chat) {
    const bytes = new TextEncoder().encode(JSON.stringify(stable(chat)));
    return Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function snapshot(chat) {
    return { length: chat.length, hash: await fingerprint(chat), prefixHash: await fingerprint(chat.slice(0, -1)), last: structuredClone(chat.at(-1) ?? null) };
}
export async function restoreBaseline(chat, context, id) {
    const { base, type } = context;
    if (chat.some(message => (message.extra?.generation_recovery_done ?? message.extra?.safari_resume_done) === id)) return 'saved';
    if (chat.length === base.length && await fingerprint(chat) === base.hash) return 'unchanged';
    if ((chat.at(-1)?.extra?.generation_recovery_job ?? chat.at(-1)?.extra?.safari_resume_job) !== id) return 'conflict';
    if (['normal', 'regenerate'].includes(type) && chat.length === base.length + 1 && await fingerprint(chat.slice(0, -1)) === base.hash) {
        chat.pop(); return 'restored';
    }
    if (['continue', 'swipe'].includes(type) && chat.length === base.length && await fingerprint(chat.slice(0, -1)) === base.prefixHash) {
        chat[chat.length - 1] = structuredClone(base.last); return 'restored';
    }
    return 'conflict';
}
