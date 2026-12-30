import { promptManager } from '/scripts/openai.js';
import { listToggles, importable, importToggles, orderOf, blankToggle, saveToggle, moveToggle, deleteToggle } from './preset-data.js';
import { SETTINGS, capture, applyToggles, matches } from './preset-profiles.js';
import { bar, btn, native } from './shared.js';

const KEY = 'quickPreset';
const ctx = () => SillyTavern.getContext();
const manager = () => ctx().getPresetManager('openai');
const live = () => ctx().chatCompletionSettings;
const currentName = () => live().preset_settings_openai;
const notify = (type, text) => globalThis.toastr?.[type](text, 'Quick Preset');

function store() {
    const all = ctx().extensionSettings;
    all[KEY] ??= {};
    all[KEY].pins ??= {};
    all[KEY].profiles ??= {};
    return all[KEY];
}

function presetNames() {
    const { preset_names } = manager().getPresetList();
    return Object.keys(preset_names);
}

function storedPreset(name) {
    const { presets, preset_names } = manager().getPresetList();
    return presets[preset_names[name]];
}

// The current preset is read from the live settings, so unsaved changes are included.
const presetData = (name) => (name === currentName() ? live() : storedPreset(name));

const hasUnsaved = () => {
    const saved = storedPreset(currentName());
    const shape = (p) => JSON.stringify([listToggles(p).map((t) => [t.id, t.enabled]), (p?.prompts ?? []).map((x) => [x.identifier, x.name, x.content ?? '', x.role ?? 'system', x.injection_position ?? 0, x.injection_depth ?? 4])]);
    const changed = SETTINGS.some(([, key, presetKey]) => saved?.[presetKey] !== undefined && String(saved[presetKey]) !== String(live()[key]));
    return Boolean(saved) && (changed || shape(saved) !== shape(live()));
};

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

function button(text, onClick, className = 'menu_button') {
    const node = el('button', { type: 'button', className, textContent: text });
    node.addEventListener('click', onClick);
    return node;
}

function select(names, value, onChange) {
    const node = el('select', { className: 'text_pole' }, ...names.map((n) => el('option', { value: n, textContent: n })));
    node.value = value;
    node.addEventListener('change', () => onChange(node.value));
    return node;
}

const state = { tab: 'toggles', search: '', from: '', to: '', picked: new Set(), reorder: false, overwrite: false, busy: false, draft: null };
let panel;
let body;
let lastSignature = '';

async function refreshCore() {
    await promptManager?.saveServiceSettings();
    promptManager?.render(true); // rebuilds SillyTavern's list and recounts tokens
    window.dispatchEvent(new CustomEvent('qt:preset-changed'));
}

function setToggle(id, enabled) {
    const entry = orderOf(live())?.find((e) => e.identifier === id);
    if (!entry) return;
    entry.enabled = enabled;
    const counts = promptManager?.tokenHandler?.getCounts();
    if (counts) counts[id] = null;
    refreshCore();
    render();
    renderLater();
}

// SillyTavern re-counts the tokens a moment after a change, so the list is drawn once more afterwards.
function renderLater() {
    setTimeout(() => {
        if (panel && !panel.hidden && state.tab === 'toggles' && !state.draft && !panel.querySelector('input:not([type=checkbox]):focus, select:focus')) render();
    }, 1200);
}

const fmt = (n) => Math.round(n).toLocaleString();
const estimates = new Map();

// What a prompt would cost, worked out from its text. Used for toggles that are off or not counted yet.
function estimate(t) {
    if (t.prompt.marker) return Promise.resolve(null);
    const text = t.prompt.content ?? '';
    const key = `${t.id}\n${text}`;
    if (!estimates.has(key)) {
        const c = ctx();
        estimates.set(key, Promise.resolve(c.getTokenCountAsync?.(c.substituteParams?.(text) ?? text)).catch(() => null));
    }
    return estimates.get(key);
}

function tokenLabel(t) {
    const label = el('span', { className: 'qp-tokens' });
    const measured = Number(promptManager?.tokenHandler?.getCounts()?.[t.id]);
    if (t.enabled && measured > 0) {
        label.textContent = fmt(measured);
        label.title = 'Tokens in the last prompt';
        return label;
    }
    estimate(t).then((n) => {
        if (n > 0) {
            label.textContent = `~${fmt(n)}`;
            label.title = 'Estimated from the text';
        }
    });
    return label;
}

// Built-in markers that SillyTavern does not let you switch off are left out.
const canToggle = (t) => (promptManager ? promptManager.isPromptToggleAllowed(t.prompt) : !t.prompt.marker);

function toggleRow(t, pins) {
    const pinned = pins.includes(t.id);
    const box = el('input', { type: 'checkbox', checked: t.enabled });
    box.addEventListener('change', () => setToggle(t.id, box.checked));
    const star = button(pinned ? '★' : '☆', () => {
        const all = store().pins;
        all[currentName()] = pinned ? pins.filter((x) => x !== t.id) : [...pins, t.id];
        ctx().saveSettingsDebounced();
        render();
    }, 'qp-star');
    star.title = pinned ? 'Unpin' : 'Pin to the top';
    const edit = button('✎', () => openEditor(t), 'qp-star');
    edit.title = 'View or edit';
    return el('div', { className: 'qp-row' }, el('label', {}, box, el('span', { textContent: t.name })), tokenLabel(t), edit, star);
}

function openEditor(toggle) {
    const fields = blankToggle();
    if (toggle) for (const key of Object.keys(fields)) fields[key] = toggle.prompt[key] ?? fields[key];
    state.draft = { preset: currentName(), id: toggle?.id ?? null, marker: Boolean(toggle?.prompt.marker),
        builtIn: Boolean(toggle?.prompt.system_prompt || toggle?.prompt.marker), fields, original: JSON.stringify(fields) };
    render();
}

async function closeEditor() {
    const { draft } = state;
    if (JSON.stringify(draft.fields) !== draft.original && !await ctx().Popup.show.confirm('Discard changes?', 'Your edits to this toggle will be lost.')) return;
    state.draft = null;
    render();
}

// Applies a change to the current preset, unless the preset was switched meanwhile.
function commit(change) {
    if (state.draft.preset !== currentName()) return notify('error', `Switch back to "${state.draft.preset}" first.`);
    try {
        change();
    } catch (error) {
        return notify('error', error.message);
    }
    state.draft = null;
    refreshCore();
    render();
    notify('success', 'Done. Press "Save preset" to keep it.');
}

function editorView() {
    const { draft } = state;
    const { fields } = draft;
    const bind = (node, key, numeric) => {
        node.value = fields[key];
        node.addEventListener('input', () => { fields[key] = numeric ? Number(node.value) : node.value; });
        return node;
    };
    const options = (list) => list.map(([value, textContent]) => el('option', { value, textContent }));
    const title = el('b', { textContent: draft.id === null ? 'New toggle' : 'Toggle contents' });
    const back = button('Back', closeEditor);

    if (draft.marker) {
        return [title, el('p', { textContent: `"${fields.name}" is a placeholder. SillyTavern fills it from the character, persona, World Info or chat, so there is no text to edit here.` }), back];
    }
    const save = button('Apply', () => {
        if (!fields.name.trim()) return notify('warning', 'Give the toggle a name.');
        commit(() => saveToggle(live(), draft.id, { ...fields }));
    });
    const remove = button('Delete', async () => {
        if (!await ctx().Popup.show.confirm('Delete toggle?', `"${fields.name}" will be removed from this preset.`)) return;
        commit(() => deleteToggle(live(), draft.id));
    });
    remove.hidden = draft.id === null || draft.builtIn;
    return [el('div', { className: 'qp-editor' },
        title,
        el('label', {}, 'Name', bind(el('input', { type: 'text', className: 'text_pole' }), 'name')),
        el('label', {}, 'Contents', bind(el('textarea', { className: 'text_pole', rows: 8 }), 'content')),
        el('label', {}, 'Send as', bind(el('select', { className: 'text_pole' }, ...options([['system', 'System'], ['user', 'User'], ['assistant', 'AI Assistant']])), 'role')),
        el('label', {}, 'Position', bind(el('select', { className: 'text_pole' }, ...options([['0', 'Relative (list order)'], ['1', 'In chat, at depth']])), 'injection_position', true)),
        el('label', {}, 'Depth (only for "In chat")', bind(el('input', { type: 'number', min: 0, className: 'text_pole' }), 'injection_depth', true)),
        el('div', { className: 'qp-actions' }, save, remove, back))];
}

// Drag the ≡ handle to move a toggle. This changes the real prompt order.
function reorderView() {
    const list = el('div', { className: 'qp-list' });
    for (const t of listToggles(live())) {
        const handle = el('span', { textContent: '≡', style: 'touch-action:none;cursor:grab;padding:8px 16px;font-size:20px' });
        const row = el('div', { className: 'qp-row' }, handle, el('span', { textContent: t.name, style: 'flex:1' }));
        row.dataset.id = t.id;
        handle.addEventListener('pointerdown', (e) => { handle.setPointerCapture(e.pointerId); state.busy = true; row.style.opacity = '0.5'; });
        handle.addEventListener('pointermove', (e) => {
            if (!handle.hasPointerCapture(e.pointerId)) return;
            const box = list.getBoundingClientRect();
            if (e.clientY < box.top + 40) list.scrollTop -= 12;
            if (e.clientY > box.bottom - 40) list.scrollTop += 12;
            const next = [...list.children].find((n) => n !== row && e.clientY < n.getBoundingClientRect().top + n.offsetHeight / 2);
            list.insertBefore(row, next ?? null);
        });
        const drop = () => {
            if (!state.busy) return;
            state.busy = false;
            moveToggle(live(), t.id, [...list.children].indexOf(row));
            row.style.opacity = '';
            refreshCore();
        };
        handle.addEventListener('pointerup', drop);
        handle.addEventListener('pointercancel', drop);
        list.append(row);
    }
    return [list, button('Done', () => { state.reorder = false; render(); })];
}

function togglesTab() {
    if (state.draft) return editorView();
    if (state.reorder) return reorderView();
    const name = currentName();
    const pins = store().pins[name] ?? [];
    const list = el('div', { className: 'qp-list' });
    const fill = () => {
        const items = listToggles(live()).filter((t) => canToggle(t) && t.name.toLowerCase().includes(state.search.toLowerCase()));
        const top = items.filter((t) => pins.includes(t.id));
        const rest = items.filter((t) => !pins.includes(t.id));
        const counts = promptManager?.tokenHandler?.getCounts() ?? {};
        const total = items.reduce((sum, t) => sum + (t.enabled ? Number(counts[t.id]) || 0 : 0), 0);
        list.replaceChildren(
            ...(total > 0 ? [el('small', { textContent: `Toggles that are on: ${fmt(total)} tokens` })] : []),
            ...(top.length ? [el('small', { textContent: 'Quick toggles' }), ...top.map((t) => toggleRow(t, pins)), el('hr')] : []),
            ...rest.map((t) => toggleRow(t, pins)),
        );
        if (!items.length) list.append(el('small', { textContent: 'No toggles found.' }));
    };
    const search = el('input', { type: 'search', className: 'text_pole', placeholder: 'Search toggles…', value: state.search });
    search.addEventListener('input', () => { state.search = search.value; fill(); });
    fill();

    const save = button(hasUnsaved() ? 'Save preset ●' : 'Save preset', () => {
        // Same as SillyTavern's own "Update current preset" button.
        document.querySelector('#update_oai_preset')?.click();
    });
    return [select(presetNames(), name, changePreset), fileActions(), search, list, el('div', { className: 'qp-actions' }, button('+ New toggle', () => openEditor(null)), button('⇅ Reorder', () => { state.reorder = true; render(); }), save)];
}

// Goes through SillyTavern's own inputs so its menu and settings stay in step.
function setSetting(key, selector, value) {
    if (document.querySelector(selector)) $(selector).val(value).trigger('input');
    else live()[key] = value;
}

const profilesOf = (name) => store().profiles[name] ?? [];

function saveProfiles(list) {
    store().profiles[currentName()] = list;
    ctx().saveSettingsDebounced();
    render();
}

function applyProfile(profile) {
    applyToggles(live(), profile);
    for (const [, key, , selector] of SETTINGS) {
        if (profile.settings[key] !== undefined) setSetting(key, selector, profile.settings[key]);
    }
    const counts = promptManager?.tokenHandler?.getCounts();
    if (counts) Object.keys(profile.toggles).forEach((id) => { counts[id] = null; });
    refreshCore();
    notify('success', `Profile "${profile.name}" applied.`);
    render();
    renderLater();
}

async function newProfile() {
    const preset = currentName();
    const name = String(await ctx().Popup.show.input('New profile', 'Name it, for example Smut or Angst:') ?? '').trim();
    if (!name || preset !== currentName()) return;
    const list = profilesOf(preset);
    if (list.some((x) => x.name === name)) return notify('warning', 'That name is already used. Use "Update" instead.');
    saveProfiles([...list, { name, ...capture(live()) }]);
}

function profileBar() {
    const list = profilesOf(currentName());
    const active = list.find((x) => matches(live(), x));
    const rows = list.map((profile) => {
        const apply = button(profile.name, () => applyProfile(profile), 'menu_button qp-profile');
        apply.setAttribute('aria-pressed', String(profile === active));
        const update = button('Update', async () => {
            const preset = currentName();
            if (!await ctx().Popup.show.confirm('Update profile?', 'Replace it with the current toggles and settings.') || preset !== currentName()) return;
            saveProfiles(profilesOf(preset).map((x) => (x.name === profile.name ? { name: x.name, ...capture(live()) } : x)));
        });
        const remove = button('🗑', async () => {
            const preset = currentName();
            if (!await ctx().Popup.show.confirm('Delete profile?', 'The preset itself is not changed.') || preset !== currentName()) return;
            saveProfiles(profilesOf(preset).filter((x) => x.name !== profile.name));
        });
        remove.title = 'Delete profile';
        return el('div', { className: 'qp-row' }, apply, update, remove);
    });
    return [el('small', { textContent: 'Profiles for this preset' }), ...rows, button('+ Save current as profile', newProfile)];
}

function settingsTab() {
    const rows = SETTINGS.filter(([, key]) => live()[key] !== undefined).map(([label, key, , selector]) => {
        // Copy SillyTavern's own control, so limits and choices are the same.
        const original = document.querySelector(selector);
        let input;
        if (original?.tagName === 'SELECT') {
            input = original.cloneNode(true);
            input.removeAttribute('id');
        } else {
            input = el('input', { type: 'number', step: original?.step || 'any', min: key === 'openai_max_tokens' ? 0 : original?.min ?? '', max: original?.max ?? '' });
        }
        input.className = 'text_pole qp-value';
        input.value = live()[key];
        input.addEventListener('change', () => {
            if (input.value === '' || (input.type === 'number' && !input.checkValidity() && !input.validity.stepMismatch)) return render();
            setSetting(key, selector, input.value);
            render();
        });
        return el('div', { className: 'qp-row' }, el('label', {}, el('span', { textContent: label }), input));
    });
    return [select(presetNames(), currentName(), changePreset), el('div', { className: 'qp-list' }, ...profileBar(), el('hr'), ...rows)];
}

// SillyTavern's own buttons, so files and confirmations behave exactly like the full menu.
function fileActions() {
    return bar(
        btn('Import', () => native('#import_oai_preset')),
        btn('Export', () => native('#export_oai_preset')),
        btn('Save as', () => native('#new_oai_preset')),
        btn('Rename', () => native('[data-preset-manager-rename="openai"]')),
        btn('Delete', () => native('#delete_oai_preset')),
    );
}

async function changePreset(value) {
    if (hasUnsaved() && !await ctx().Popup.show.confirm('Quick Preset', 'This preset has unsaved changes. Switch and lose them?')) return render();
    const { preset_names } = manager().getPresetList();
    await manager().selectPreset(String(preset_names[value]));
    render();
}

async function runImport() {
    const { from, to } = state;
    if (state.busy || from === to || !state.picked.size) return;
    state.busy = true;
    try {
        const ok = await ctx().Popup.show.confirm('Import toggles?',
            `${state.picked.size} selected. ${state.overwrite ? 'Matching toggles WILL be overwritten.' : 'Matching toggles are skipped.'}`);
        if (!ok) return;
        const source = presetData(from);
        const isCurrent = to === currentName();
        const target = structuredClone(isCurrent ? live() : storedPreset(to));
        const result = importToggles(source, target, state.picked, state.overwrite);

        if (isCurrent) {
            live().prompts = target.prompts;
            live().prompt_order = target.prompt_order;
            await refreshCore();
        } else {
            const response = await fetch('/api/presets/save', {
                method: 'POST',
                headers: ctx().getRequestHeaders(),
                body: JSON.stringify({ apiId: 'openai', name: to, preset: target }),
            });
            if (!response.ok) throw new Error('SillyTavern could not save the target preset.');
            Object.assign(storedPreset(to), target);
        }
        state.picked.clear();
        notify('success', `Added ${result.added}, replaced ${result.replaced}, skipped ${result.skipped}.${isCurrent ? ' Press "Save preset" to keep it.' : ' Saved.'}`);
    } catch (error) {
        console.error('[Quick Preset]', error);
        notify('error', error.message);
    } finally {
        state.busy = false;
        render();
    }
}

function importTab() {
    const names = presetNames();
    if (!names.includes(state.from)) state.from = names.find((n) => n !== currentName()) ?? currentName();
    if (!names.includes(state.to)) state.to = currentName();
    const items = importable(presetData(state.from));
    const existing = new Set(listToggles(presetData(state.to)).map((t) => t.id));

    const go = button('', runImport);
    const updateGo = () => {
        go.textContent = state.from === state.to ? 'Pick two different presets' : `Import ${state.picked.size} toggle(s)`;
        go.disabled = state.from === state.to || !state.picked.size;
    };
    const rows = items.map((t) => {
        const box = el('input', { type: 'checkbox', checked: state.picked.has(t.id) });
        box.addEventListener('change', () => {
            if (box.checked) state.picked.add(t.id); else state.picked.delete(t.id);
            updateGo();
        });
        const label = `${t.name}${existing.has(t.id) ? ' (already there)' : ''}`;
        return el('div', { className: 'qp-row' }, el('label', {}, box, el('span', { textContent: label })));
    });
    const list = el('div', { className: 'qp-list' }, ...rows);
    if (!rows.length) list.append(el('small', { textContent: 'No custom toggles in this preset.' }));
    const overwrite = el('input', { type: 'checkbox', checked: state.overwrite });
    overwrite.addEventListener('change', () => { state.overwrite = overwrite.checked; });
    updateGo();

    return [
        el('label', {}, 'From', select(names, state.from, (v) => { state.from = v; state.picked.clear(); render(); })),
        el('label', {}, 'To', select(names, state.to, (v) => { state.to = v; render(); })),
        el('div', { className: 'qp-actions' },
            button('Select all', () => { items.forEach((t) => state.picked.add(t.id)); render(); }),
            button('Clear', () => { state.picked.clear(); render(); })),
        list,
        el('label', { className: 'checkbox_label' }, overwrite, el('span', { textContent: 'Overwrite matching toggles' })),
        go,
    ];
}

const signature = () => JSON.stringify([currentName(), hasUnsaved(), capture(live()).settings, listToggles(live()).map((t) => [t.id, t.name, t.enabled])]);

function render() {
    if (!panel || panel.hidden || (state.reorder && state.busy)) return;
    const scroll = body.querySelector('.qp-list')?.scrollTop ?? 0;
    for (const tab of panel.querySelectorAll('[data-tab]')) tab.setAttribute('aria-pressed', String(tab.dataset.tab === state.tab));
    if (ctx().mainApi !== 'openai') {
        body.replaceChildren(el('p', { textContent: 'Quick Preset works with Chat Completion only.' }));
    } else {
        const tabs = { toggles: togglesTab, settings: settingsTab, import: importTab };
        body.replaceChildren(...tabs[state.tab]());
        const list = body.querySelector('.qp-list');
        if (list) list.scrollTop = scroll;
    }
    lastSignature = signature();
}

function place() {
    const form = document.querySelector('#send_form');
    if (!form) return;
    const top = form.getBoundingClientRect().top;
    panel.style.bottom = `${Math.max(0, window.innerHeight - top) + 6}px`;
    panel.style.maxHeight = `${Math.max(180, top - 16)}px`;
}

export function toggle() {
    if (!panel) return;
    panel.hidden = !panel.hidden;
    if (!panel.hidden) { place(); render(); }
}

export const close = () => { if (panel) panel.hidden = true; };
export const isOpen = () => Boolean(panel) && !panel.hidden;

export function init() {
    if (document.querySelector('.qp-panel')) return;
    body = el('div', { className: 'qp-body' });
    const tab = (id, text) => {
        const node = button(text, () => { state.tab = id; render(); });
        node.dataset.tab = id;
        return node;
    };
    panel = el('div', { className: 'qp-panel', hidden: true },
        el('div', { className: 'qp-actions' }, tab('toggles', 'Toggles'), tab('settings', 'Profiles'), tab('import', 'Import'), button('✕', () => { panel.hidden = true; })),
        body);
    document.body.append(panel);
    // Keeps SillyTavern from treating taps here as "outside" clicks.
    for (const type of ['mousedown', 'touchstart', 'click']) panel.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    window.addEventListener('resize', () => { if (!panel.hidden) place(); });
    // Follows changes made in SillyTavern's own preset menu.
    setInterval(() => {
        if (!panel.hidden && state.tab !== 'import' && !(state.tab === 'toggles' && state.draft) && !panel.querySelector('input:not([type=checkbox]):focus, select:focus') && signature() !== lastSignature) render();
    }, 800);
}
