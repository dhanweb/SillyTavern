// Keep only Quick Reply presets, only while their parent settings load is active.
let quickReplyPresets;

export function getStartupQuickReplyPresets() {
    return quickReplyPresets === undefined ? undefined : structuredClone(quickReplyPresets);
}

export async function withStartupQuickReplyPresets(presets, callback) {
    const previous = quickReplyPresets;
    quickReplyPresets = Array.isArray(presets) ? presets : [];
    try {
        return await callback();
    } finally {
        quickReplyPresets = previous;
    }
}
