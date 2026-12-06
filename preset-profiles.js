// Profiles: several setups (toggles + quick settings) for one preset.
import { listToggles, orderOf } from './preset-data.js';

// [label, key in live settings, key in a saved preset, input in SillyTavern's own menu]
export const SETTINGS = [
    ['Temperature', 'temp_openai', 'temperature', '#temp_openai'],
    ['Top P', 'top_p_openai', 'top_p', '#top_p_openai'],
    ['Top K', 'top_k_openai', 'top_k', '#top_k_openai'],
    ['Min P', 'min_p_openai', 'min_p', '#min_p_openai'],
    ['Frequency penalty', 'freq_pen_openai', 'frequency_penalty', '#freq_pen_openai'],
    ['Presence penalty', 'pres_pen_openai', 'presence_penalty', '#pres_pen_openai'],
    ['Context size', 'openai_max_context', 'openai_max_context', '#openai_max_context'],
    ['Max response tokens', 'openai_max_tokens', 'openai_max_tokens', '#openai_max_tokens'],
    ['Reasoning effort', 'reasoning_effort', 'reasoning_effort', '#openai_reasoning_effort'],
];

export const capture = (live) => ({
    toggles: Object.fromEntries(listToggles(live).map((t) => [t.id, t.enabled])),
    settings: Object.fromEntries(SETTINGS.filter(([, key]) => live[key] !== undefined).map(([, key]) => [key, live[key]])),
});

/** Applies a profile's toggles in place. Toggles added after it was saved are left as they are. */
export function applyToggles(live, profile) {
    for (const entry of orderOf(live) ?? []) {
        if (Object.hasOwn(profile.toggles, entry.identifier)) entry.enabled = profile.toggles[entry.identifier];
    }
}

export const matches = (live, profile) => {
    const now = capture(live);
    return Object.entries(profile.toggles).every(([id, on]) => now.toggles[id] === undefined || now.toggles[id] === on)
        && Object.entries(profile.settings).every(([key, value]) => String(now.settings[key]) === String(value));
};
                                                                                                         
