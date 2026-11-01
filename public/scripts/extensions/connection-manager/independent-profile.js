// Connection identity is separate from generation/prompt presets.
export const CONNECTION_FIELDS = ['api', 'api-url', 'model', 'proxy', 'secret-id'];
export const INDEPENDENT_EXCLUDES = [
    'preset', 'sysprompt', 'sysprompt-state', 'instruct', 'instruct-state', 'context',
    'tokenizer', 'stop-strings', 'start-reply-with', 'reasoning-template',
    'prompt-post-processing', 'regex-preset',
];

/** Apply the new default once, while preserving a later explicit opt-in. */
export function migrateConnectionDefaults(settings) {
    if (settings.connection_defaults_version === 1) return;
    settings.bind_preset_to_connection = false;
    settings.connection_defaults_version = 1;
}

/** Create a value snapshot with a fresh identity; never reuse the selected object. */
export function independentSnapshot(current, id, name) {
    const profile = { id, name, mode: current.mode, exclude: [...new Set([...INDEPENDENT_EXCLUDES, ...(current.exclude ?? [])])] };
    for (const key of CONNECTION_FIELDS) {
        if (current[key] !== undefined) profile[key] = structuredClone(current[key]);
    }
    return profile;
}

export function profileCommands(commands, bindPresets) {
    return bindPresets ? commands : commands.filter(command => command !== 'preset');
}
