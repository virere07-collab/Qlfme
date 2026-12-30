// Pure helpers for Chat Completion preset data. No DOM, no SillyTavern calls.
export const ORDER_ID = 100001; // SillyTavern's global prompt order

export const orderOf = (preset) => preset?.prompt_order?.find((o) => String(o.character_id) === String(ORDER_ID))?.order ?? null;

/** Prompts in list order, with their on/off state. */
export function listToggles(preset) {
    return (orderOf(preset) ?? []).flatMap((entry) => {
        const prompt = preset.prompts?.find((p) => p.identifier === entry.identifier);
        return prompt ? [{ id: entry.identifier, name: prompt.name || entry.identifier, enabled: !!entry.enabled, prompt }] : [];
    });
}

/** Only user-made prompts can be copied; built-in ones and markers exist in every preset. */
export const importable = (preset) => listToggles(preset).filter((t) => !t.prompt.marker && !t.prompt.system_prompt);

/**
 * Copies the chosen prompts from `source` into `target` (modified in place).
 * New prompts go to the end of the list in source order.
 * Existing ones (same identifier) are skipped unless `overwrite`, and keep their position.
 */
export function importToggles(source, target, ids, overwrite = false) {
    const order = orderOf(target);
    if (!order || !Array.isArray(target.prompts)) throw new Error('The target preset has no prompt list. Open and save it in SillyTavern first.');
    const result = { added: 0, replaced: 0, skipped: 0 };
    const fresh = [];
    for (const item of importable(source)) {
        if (!ids.has(item.id)) continue;
        const index = target.prompts.findIndex((p) => p.identifier === item.id);
        const entry = order.find((e) => e.identifier === item.id);
        if (index >= 0 && entry && !overwrite) { result.skipped++; continue; }
        // A prompt that exists but is not listed is only added to the list unless overwriting.
        if (index < 0) target.prompts.push(structuredClone(item.prompt));
        else if (overwrite) target.prompts[index] = structuredClone(item.prompt);
        if (entry) entry.enabled = item.enabled;
        else fresh.push({ identifier: item.id, enabled: item.enabled });
        result[index >= 0 ? 'replaced' : 'added']++;
    }
    order.unshift(...fresh);
    return result;
}

export const blankToggle = () => ({ name: '', role: 'system', content: '', injection_position: 0, injection_depth: 4 });

/** Creates (id null) or updates a toggle in `preset`, in place. Returns its id. */
export function saveToggle(preset, id, fields) {
    const order = orderOf(preset);
    if (!order || !Array.isArray(preset.prompts)) throw new Error('This preset has no prompt list.');
    if (id === null) {
        const identifier = `qp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        preset.prompts.push({ identifier, system_prompt: false, marker: false, injection_order: 100, forbid_overrides: false, ...fields });
        order.unshift({ identifier, enabled: false }); // on top, switched off
        return identifier;
    }
    const prompt = preset.prompts.find((p) => p.identifier === id);
    if (!prompt) throw new Error('That toggle no longer exists.');
    Object.assign(prompt, fields);
    return id;
}

/** Removes a user-made toggle from the preset. Built-in ones are refused. */
export function deleteToggle(preset, id) {
    const prompt = preset.prompts?.find((p) => p.identifier === id);
    if (!prompt || prompt.system_prompt || prompt.marker) throw new Error('This toggle cannot be deleted.');
    preset.prompts.splice(preset.prompts.indexOf(prompt), 1);
    for (const list of preset.prompt_order ?? []) {
        const index = list.order.findIndex((e) => e.identifier === id);
        if (index >= 0) list.order.splice(index, 1);
    }
                     }

/** Moves a toggle to another position in the prompt order, in place. */
export function moveToggle(preset, id, index) {
    const order = orderOf(preset) ?? [];
    const from = order.findIndex((e) => e.identifier === id);
    if (from < 0) return;
    const [entry] = order.splice(from, 1);
    order.splice(index, 0, entry);
}
