/**
 * Quick Persona Switcher for SillyTavern.
 * Pick a persona fast, with favorites (stars), recents, search, and grid/list view.
 * Only persona file names are stored (favorites and recents). No persona data is copied.
 */

import { el, btn, bar, form, native, control } from './shared.js';

const MODULE = 'quick_persona_switcher';
const MAX_RECENT = 8;
const DEFAULTS = Object.freeze({ favorites: [], recent: [], viewMode: 'grid' });

const ctx = () => SillyTavern.getContext();
const notify = (type, text) => globalThis.toastr?.[type](text, 'Quick Persona');

// SillyTavern's own modules, loaded once. Which one exports what differs between versions, so both are tried.
const modules = [];
const fromModules = (name) => modules.map((m) => m[name]).find((v) => v !== undefined);

async function loadModules() {
    for (const path of ['/scripts/personas.js', '/script.js', '/scripts/power-user.js', '/scripts/world-info.js']) {
        try {
            modules.push(await import(path));
        } catch (error) {
            console.warn(`[Quick Persona] could not load ${path}`, error);
        }
    }
}

/* ---------- settings (stored in SillyTavern's own extension settings) ---------- */
function getSettings() {
    const { extensionSettings } = ctx();
    if (!extensionSettings[MODULE]) extensionSettings[MODULE] = structuredClone(DEFAULTS);
    const s = extensionSettings[MODULE];
    for (const [k, v] of Object.entries(DEFAULTS)) {
        if (s[k] === undefined) s[k] = structuredClone(v);
    }
    return s;
}
const save = () => ctx().saveSettingsDebounced();

/* ---------- helpers ---------- */
function allPersonas() {
    const power = ctx().powerUserSettings ?? fromModules('power_user') ?? {};
    const names = power.personas ?? {};
    const descriptions = power.persona_descriptions ?? {};
    return Object.entries(names).map(([avatar, name]) => ({
        avatar,
        name: String(name ?? avatar),
        description: String(descriptions[avatar]?.description ?? ''),
    }));
}

function currentAvatar() {
    const live = fromModules('user_avatar');
    if (typeof live === 'string' && live) return live;
    const selected = document.querySelector('#user_avatar_block .avatar-container.selected');
    if (selected?.dataset.avatarId) return selected.dataset.avatarId;
    const name = ctx().name1;
    return allPersonas().find((p) => p.name === name)?.avatar ?? null;
}

function thumbUrl(avatar) {
    const c = ctx();
    if (typeof c.getThumbnailUrl === 'function') return c.getThumbnailUrl('persona', avatar);
    return `/thumbnail?type=persona&file=${encodeURIComponent(avatar)}`;
}

function trackRecent(avatar = currentAvatar()) {
    if (!avatar) return;
    const s = getSettings();
    if (s.recent[0] === avatar) return;
    s.recent = [avatar, ...s.recent.filter((a) => a !== avatar)].slice(0, MAX_RECENT);
    save();
}

async function runSlash(command) {
    const c = ctx();
    if (typeof c.executeSlashCommandsWithOptions === 'function') return c.executeSlashCommandsWithOptions(command);
    return c.executeSlashCommands?.(command);
}

async function switchTo(p) {
    try {
        const setUserAvatar = fromModules('setUserAvatar');
        if (typeof setUserAvatar === 'function') {
            await setUserAvatar(p.avatar, { toastPersonaNameChange: false });
        } else if (!p.name.includes('|')) {
            await runSlash(`/persona ${p.name}`);
        } else {
            throw new Error('No way to switch this persona from here.');
        }
        trackRecent(p.avatar);
    } catch (error) {
        console.error('[Quick Persona]', error);
        notify('error', 'Could not switch persona.');
    }
}

/* ---------- edit, create, delete ---------- */
const power = () => ctx().powerUserSettings ?? fromModules('power_user');

async function editPersona(avatar) {
    const p = power();
    if (!avatar || !p?.personas?.[avatar]) return notify('warning', 'Pick a persona first.');
    const d = p.persona_descriptions[avatar] ?? { description: '', position: 0 };
    const books = [['', 'None'], ...(fromModules('world_names') ?? []).map((n) => [n, n])];
    const values = await form('Edit persona', [
        ['name', 'Name', p.personas[avatar]],
        ['description', 'Description', d.description, 'area'],
        ['lorebook', 'Lorebook', d.lorebook ?? '', books],
        ['title', 'Title', d.title],
        ['position', 'Position', String(d.position ?? 0), [['0', 'In prompt'], ['2', "Top of Author's Note"], ['3', "Bottom of Author's Note"], ['4', 'In chat at depth'], ['9', 'None']]],
        ['depth', 'Depth', d.depth ?? 2],
        ['role', 'Role at depth', String(d.role ?? 0), [['0', 'System'], ['1', 'User'], ['2', 'Assistant']]],
    ]);
    if (!values) return;
    p.personas[avatar] = values.name.trim() || p.personas[avatar];
    p.persona_descriptions[avatar] = { ...d, description: values.description, lorebook: values.lorebook, title: values.title, position: Number(values.position), depth: Number(values.depth), role: Number(values.role) };
    if (avatar === currentAvatar()) {
        p.persona_description = values.description;
        p.persona_description_lorebook = values.lorebook;
        p.persona_description_position = Number(values.position);
        p.persona_description_depth = Number(values.depth);
        p.persona_description_role = Number(values.role);
        fromModules('setUserName')?.(p.personas[avatar], { toastPersonaNameChange: false });
    }
    save();
    paintChip();
    window.dispatchEvent(new CustomEvent('qt:preset-changed'));
    notify('success', 'Persona saved.');
}

async function uploadAvatar(file, avatar) {
    const data = new FormData();
    data.append('avatar', file);
    data.append('overwrite_name', avatar);
    const headers = ctx().getRequestHeaders();
    delete headers['Content-Type'];
    const response = await fetch('/api/avatars/upload', { method: 'POST', headers, body: data });
    if (!response.ok) throw new Error('Upload failed.');
}

async function duplicatePersona(avatar) {
    const p = power();
    if (!p.personas[avatar]) return;
    try {
        const copy = `${Date.now()}-persona.png`;
        const image = await (await fetch(`/User Avatars/${encodeURIComponent(avatar)}`)).blob();
        await uploadAvatar(new File([image], copy, { type: image.type }), copy);
        p.personas[copy] = `${p.personas[avatar]} (copy)`;
        p.persona_descriptions[copy] = { ...structuredClone(p.persona_descriptions[avatar] ?? {}), connections: [] };
        save();
        notify('success', 'Persona duplicated.');
    } catch (error) { notify('error', error.message); }
}

async function createPersona(input) {
    const f = input.files[0];
    input.value = '';
    if (!f) return;
    const values = await form('New persona', [['name', 'Name', ''], ['description', 'Description', '', 'area']]);
    if (!values?.name.trim()) return;
    try {
        const avatar = `${Date.now()}-persona.png`;
        await uploadAvatar(f, avatar);
        power().personas[avatar] = values.name.trim();
        power().persona_descriptions[avatar] = { description: values.description, position: 0, lorebook: '' };
        save();
        await switchTo({ avatar, name: values.name.trim() });
    } catch (error) { notify('error', error.message); }
}

async function deletePersona(avatar) {
    if (!avatar) return;
    closePanel();
    if (!await ctx().Popup.show.confirm('Delete persona?', `${power().personas[avatar]} will be permanently deleted.`)) return;
    const response = await fetch('/api/avatars/delete', { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify({ avatar }) });
    if (!response.ok) return notify('error', 'Could not delete the persona.');
    delete power().personas[avatar];
    delete power().persona_descriptions[avatar];
    save();
    const next = allPersonas()[0];
    if (next) await switchTo(next);
}

/* ---------- "chatting as" indicator ---------- */
let chip;
let lastWarned = '';
function indicator() {
    const s = getSettings();
    s.chip ??= { photo: true, name: false, size: 28, opacity: 55, x: 0.04, y: 0.8 };
    return s.chip;
}

function paintChip() {
    if (!chip) return;
    const s = indicator();
    const avatar = currentAvatar();
    const p = allPersonas().find((x) => x.avatar === avatar);
    const character = ctx().characters[ctx().characterId]?.avatar;
    const wantedPersona = getSettings().expected?.[character];
    const wrong = Boolean(wantedPersona && avatar && wantedPersona !== avatar);
    const key = `${character}|${avatar}`;
    if (wrong && lastWarned !== key) notify('warning', `Wrong persona? You usually use ${power()?.personas?.[wantedPersona] ?? 'another one'} here.`);
    lastWarned = key;
    chip.style.outline = wrong ? '2px solid #e0b341' : '';
    const signature = JSON.stringify([avatar, p?.name, s, innerWidth, innerHeight]);
    if (chip.dataset.sig === signature) return;
    chip.dataset.sig = signature;
    chip.style.display = p && (s.photo || s.name) ? 'flex' : 'none';
    if (!p) return;
    chip.replaceChildren(
        ...(s.photo ? [el('img', { src: thumbUrl(avatar), alt: '', draggable: false, style: `width:${s.size}px;height:${s.size}px;border-radius:50%;object-fit:cover` })] : []),
        ...(s.name ? [el('span', { textContent: p.name, style: `font-size:${Math.max(10, s.size * 0.42)}px;padding:0 4px` })] : []));
    chip.title = `Chatting as ${p.name}`;
    chip.style.opacity = s.opacity / 100;
    chip.style.left = `${s.x * (innerWidth - chip.offsetWidth)}px`;
    chip.style.top = `${s.y * (innerHeight - chip.offsetHeight)}px`;
}

function buildChip() {
    chip = el('div', { className: 'qps-ui' });
    chip.style.cssText = 'position:fixed;z-index:2999;align-items:center;padding:2px;border-radius:99px;touch-action:none;cursor:pointer;background:var(--SmartThemeBlurTintColor,#222);color:var(--SmartThemeBodyColor,#eee)';
    let start = null;
    chip.addEventListener('pointerdown', (e) => {
        chip.setPointerCapture(e.pointerId);
        start = { x: e.clientX, y: e.clientY, left: chip.offsetLeft, top: chip.offsetTop, moved: false };
    });
    chip.addEventListener('pointermove', (e) => {
        if (!start) return;
        const dx = e.clientX - start.x, dy = e.clientY - start.y;
        if (!start.moved && Math.hypot(dx, dy) < 6) return;
        start.moved = true;
        const roomX = innerWidth - chip.offsetWidth, roomY = innerHeight - chip.offsetHeight;
        const left = Math.min(Math.max(0, start.left + dx), roomX), top = Math.min(Math.max(0, start.top + dy), roomY);
        chip.style.left = `${left}px`;
        chip.style.top = `${top}px`;
        Object.assign(indicator(), { x: left / roomX, y: top / roomY });
    });
    chip.addEventListener('pointerup', () => {
        if (!start) return;
        if (start.moved) save(); else openPanel();
        start = null;
    });
    chip.addEventListener('pointercancel', () => { start = null; });
    document.body.append(chip);
    setInterval(paintChip, 1000); // follows persona locks and switches made elsewhere
}

/* ---------- UI ---------- */
let panel, body, searchInput, viewBtn;

function buildPanel() {
    panel = document.createElement('div');
    panel.id = 'qps_panel';
    panel.className = 'qps-panel';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Quick Persona');

    const header = document.createElement('div');
    header.className = 'qps-header';

    searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'text_pole qps-search';
    searchInput.placeholder = 'Search personas...';
    searchInput.autocomplete = 'off';
    searchInput.addEventListener('input', render);

    viewBtn = document.createElement('button');
    viewBtn.type = 'button';
    viewBtn.className = 'menu_button qps-icon-btn';
    viewBtn.addEventListener('click', () => {
        const s = getSettings();
        s.viewMode = s.viewMode === 'grid' ? 'list' : 'grid';
        save();
        render();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'menu_button qps-icon-btn fa-solid fa-xmark';
    closeBtn.title = 'Close';
    closeBtn.addEventListener('click', closePanel);

    header.append(searchInput, viewBtn, closeBtn);

    body = document.createElement('div');
    body.className = 'qps-body';

    const file = el('input', { type: 'file', accept: 'image/*', hidden: true });
    file.addEventListener('change', () => createPersona(file));
    const lock = (label, type) => btn(label, async () => { await runSlash(`/persona-lock type=${type} toggle`); }, `Lock or unlock the current persona (${type})`);
    const actions = bar(
        btn('Full menu', () => { closePanel(); native('#persona-management-button .drawer-icon'); }, 'Connections and everything else'),
        btn('New', () => file.click()),
        btn('Edit current', () => { closePanel(); editPersona(currentAvatar()); }),
        lock('🔒 Chat', 'chat'), lock('🔒 Character', 'character'), lock('🔒 Default', 'default'),
        btn('Change photo', () => {
            const avatar = currentAvatar();
            const input = el('input', { type: 'file', accept: 'image/*' });
            input.addEventListener('change', async () => {
                await uploadAvatar(input.files[0], avatar).catch((e) => notify('error', e.message));
                await fetch(thumbUrl(avatar), { cache: 'reload' });
                if (chip) chip.dataset.sig = '';
                render();
            });
            input.click();
        }),
        btn('Duplicate', () => duplicatePersona(currentAvatar())),
        btn('Remember for this character', () => {
            const character = ctx().characters[ctx().characterId]?.avatar;
            if (!character) return notify('warning', 'Open a character chat first.');
            (getSettings().expected ??= {})[character] = currentAvatar();
            save();
            notify('success', 'You will be warned if another persona is used here.');
        }),
        btn('Backup', () => native('#personas_backup')),
        btn('Restore', () => native('#personas_restore')),
        btn('Delete current', () => deletePersona(currentAvatar())),
        btn('Indicator', () => { options.hidden = !options.hidden; }),
    );
    const s = indicator();
    const set = (key) => (value) => { s[key] = value; save(); paintChip(); };
    const options = el('div', { hidden: true },
        control('Show photo', s.photo, set('photo')),
        control('Show name', s.name, set('name')),
        control('Size', s.size, set('size'), 18, 64),
        control('Opacity', s.opacity, set('opacity'), 10, 100));
    panel.append(header, actions, options, file, body);
    document.body.appendChild(panel);

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !panel.hidden) closePanel();
    });
    document.addEventListener('mousedown', (e) => {
        if (!panel.hidden && !panel.contains(e.target) && !e.target.closest?.('.qps-ui, .qol-hub-ui')) closePanel();
    });
}

function openPanel() {
    panel.hidden = false;
    searchInput.value = '';
    render();
    if (!matchMedia('(pointer: coarse)').matches) searchInput.focus();
}

function closePanel() {
    panel.hidden = true; // purely visual
}

function makeTile(p, isFav, isCurrent, mode) {
    const tile = document.createElement('div');
    tile.className = `qps-tile qps-${mode}` + (isCurrent ? ' qps-current' : '');
    tile.tabIndex = 0;
    tile.setAttribute('role', 'button');
    tile.title = p.description ? `${p.name}\n${p.description.slice(0, 160)}` : p.name;
    if (isCurrent) tile.setAttribute('aria-current', 'true');

    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = '';
    img.src = thumbUrl(p.avatar);
    img.addEventListener('error', () => {
        const fallback = `/User Avatars/${encodeURIComponent(p.avatar)}`;
        if (!img.src.endsWith(fallback)) img.src = fallback;
    }, { once: true });

    const name = document.createElement('span');
    name.className = 'qps-name';
    name.textContent = p.name;

    const star = document.createElement('button');
    star.type = 'button';
    star.className = 'qps-star fa-star ' + (isFav ? 'fa-solid qps-on' : 'fa-regular');
    star.title = isFav ? 'Remove from favorites' : 'Add to favorites';
    star.addEventListener('click', (e) => {
        e.stopPropagation();
        const s = getSettings();
        s.favorites = isFav ? s.favorites.filter((a) => a !== p.avatar) : [...s.favorites, p.avatar];
        save();
        render();
    });

    tile.append(img, name, star);

    const activate = async () => {
        if (!isCurrent) await switchTo(p);
        closePanel();
    };
    tile.addEventListener('click', activate);
    tile.addEventListener('keydown', (e) => {
        if (e.target === tile && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); activate(); }
    });
    return tile;
}

function addSection(title, entries, mode, favSet, cur) {
    if (!entries.length) return;
    const h = document.createElement('div');
    h.className = 'qps-section-title';
    h.textContent = title;
    const wrap = document.createElement('div');
    wrap.className = `qps-${mode}-wrap`;
    for (const p of entries) wrap.appendChild(makeTile(p, favSet.has(p.avatar), p.avatar === cur, mode));
    body.append(h, wrap);
}

function render() {
    if (!panel || !body) return;
    const s = getSettings();
    const mode = s.viewMode;
    viewBtn.className = 'menu_button qps-icon-btn fa-solid ' + (mode === 'grid' ? 'fa-list' : 'fa-table-cells');
    viewBtn.title = mode === 'grid' ? 'Switch to list view' : 'Switch to grid view';

    const q = searchInput.value.trim().toLowerCase();
    const cur = currentAvatar();
    const favSet = new Set(s.favorites);
    const all = allPersonas();
    const byAvatar = new Map(all.map((p) => [p.avatar, p]));

    body.replaceChildren();

    const matches = all
        .filter((p) => !q || p.name.toLowerCase().includes(q))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

    if (!q) {
        addSection('Favorites', s.favorites.map((a) => byAvatar.get(a)).filter(Boolean), mode, favSet, cur);
        addSection('Recent', s.recent.map((a) => byAvatar.get(a)).filter(Boolean), mode, favSet, cur);
    }
    if (!matches.length) {
        const empty = document.createElement('div');
        empty.className = 'qps-empty';
        empty.textContent = q ? 'No personas match your search.' : 'No personas found.';
        body.appendChild(empty);
        return;
    }
    addSection(q ? 'Results' : 'All personas', matches, mode, favSet, cur);
}

/* ---------- init ---------- */
export function init() {
    if (document.querySelector('#qps_panel')) return;
    getSettings();
    buildPanel();
    buildChip();

    const refresh = () => { if (!panel.hidden) render(); };
    loadModules().then(() => { trackRecent(); refresh(); });

    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.CHAT_CHANGED, () => { trackRecent(); refresh(); });
    if (eventTypes.SETTINGS_UPDATED) eventSource.on(eventTypes.SETTINGS_UPDATED, refresh);

    // Persona picked in SillyTavern's own persona list.
    $(document).on('click', '#user_avatar_block .avatar-container', () => setTimeout(() => { trackRecent(); refresh(); }, 500));
}

export const isOpen = () => Boolean(panel) && !panel.hidden;
export const close = () => { if (panel) closePanel(); };
export const toggle = () => { if (panel) (panel.hidden ? openPanel() : closePanel()); };
