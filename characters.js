/**
 * Quick Character Switcher - SillyTavern third-party extension.
 * Uses only the public SillyTavern.getContext() API. No core files are touched,
 * and no character data is copied: only avatar filenames are stored (favorites/recents).
 */

const MODULE = 'quick_character_switcher';
const MAX_RECENT = 8;
const DEFAULTS = Object.freeze({ favorites: [], recent: [], viewMode: 'grid' });

const ctx = () => SillyTavern.getContext();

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
function currentAvatar() {
    const c = ctx();
    if (c.groupId) return null;
    const id = c.characterId;
    if (id === undefined || id === null || id === '') return null;
    return c.characters[Number(id)]?.avatar ?? null;
}

function thumbUrl(avatar) {
    const c = ctx();
    if (typeof c.getThumbnailUrl === 'function') return c.getThumbnailUrl('avatar', avatar);
    return `/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}`;
}

function trackRecent() {
    const avatar = currentAvatar();
    if (!avatar) return;
    const s = getSettings();
    s.recent = [avatar, ...s.recent.filter(a => a !== avatar)].slice(0, MAX_RECENT);
    save();
}

async function switchTo(index) {
    const c = ctx();
    try {
        let fn = c.selectCharacterById;
        if (typeof fn !== 'function') {
            // Older builds: use the exported native function directly.
            fn = (await import('/script.js')).selectCharacterById;
        }
        // switchMenu:false keeps the user in the chat instead of opening the character panel.
        await fn(String(index), { switchMenu: false });
    } catch (err) {
        console.error('[Quick Character Switcher]', err);
        window.toastr?.error('Could not switch character.', 'Quick Character Switcher');
    }
}

/* ---------- UI ---------- */
let panel, body, searchInput, viewBtn;

function buildPanel() {
    panel = document.createElement('div');
    panel.id = 'qcs_panel';
    panel.className = 'qcs-panel';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Quick Character Switcher');

    const header = document.createElement('div');
    header.className = 'qcs-header';

    searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'text_pole qcs-search';
    searchInput.placeholder = 'Search characters...';
    searchInput.autocomplete = 'off';
    searchInput.addEventListener('input', render);

    viewBtn = document.createElement('button');
    viewBtn.className = 'menu_button qcs-icon-btn';
    viewBtn.addEventListener('click', () => {
        const s = getSettings();
        s.viewMode = s.viewMode === 'grid' ? 'list' : 'grid';
        save();
        render();
    });

    const closeBtn = document.createElement('button');
    closeBtn.className = 'menu_button qcs-icon-btn fa-solid fa-xmark';
    closeBtn.title = 'Close';
    closeBtn.addEventListener('click', closePanel);

    header.append(searchInput, viewBtn, closeBtn);

    body = document.createElement('div');
    body.className = 'qcs-body';

    panel.append(header, body);
    document.body.appendChild(panel);

    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !panel.hidden) closePanel();
    });
    document.addEventListener('mousedown', e => {
        if (!panel.hidden && !panel.contains(e.target) && !e.target.closest?.('.qol-hub-ui')) closePanel();
    });
}

function openPanel() {
    panel.hidden = false;
    searchInput.value = '';
    render();
    if (!matchMedia('(pointer: coarse)').matches) searchInput.focus();
}

function closePanel() {
    panel.hidden = true; // purely visual; chat state is untouched
}

function makeTile(entry, isFav, isCurrent, mode) {
    const { c, i } = entry;
    const tile = document.createElement('div');
    tile.className = `qcs-tile qcs-${mode}` + (isCurrent ? ' qcs-current' : '');
    tile.tabIndex = 0;
    tile.setAttribute('role', 'button');
    tile.title = c.name;
    if (isCurrent) tile.setAttribute('aria-current', 'true');

    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = '';
    img.src = thumbUrl(c.avatar);
    img.addEventListener('error', () => {
        const fallback = `/characters/${encodeURIComponent(c.avatar)}`;
        if (!img.src.endsWith(fallback)) img.src = fallback;
    }, { once: true });

    const name = document.createElement('span');
    name.className = 'qcs-name';
    name.textContent = c.name;

    const star = document.createElement('button');
    star.className = 'qcs-star fa-star ' + (isFav ? 'fa-solid qcs-on' : 'fa-regular');
    star.title = isFav ? 'Remove from favorites' : 'Add to favorites';
    star.addEventListener('click', e => {
        e.stopPropagation();
        const s = getSettings();
        s.favorites = isFav ? s.favorites.filter(a => a !== c.avatar) : [...s.favorites, c.avatar];
        save();
        render();
    });

    tile.append(img, name, star);

    const activate = async () => {
        if (!isCurrent) await switchTo(i);
        closePanel();
    };
    tile.addEventListener('click', activate);
    tile.addEventListener('keydown', e => {
        if (e.target === tile && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); activate(); }
    });
    return tile;
}

function addSection(title, entries, mode, favSet, cur) {
    if (!entries.length) return;
    const h = document.createElement('div');
    h.className = 'qcs-section-title';
    h.textContent = title;
    const wrap = document.createElement('div');
    wrap.className = `qcs-${mode}-wrap`;
    for (const e of entries) wrap.appendChild(makeTile(e, favSet.has(e.c.avatar), e.c.avatar === cur, mode));
    body.append(h, wrap);
}

function render() {
    if (!panel || !body) return;
    const s = getSettings();
    const mode = s.viewMode;
    viewBtn.className = 'menu_button qcs-icon-btn fa-solid ' + (mode === 'grid' ? 'fa-list' : 'fa-table-cells');
    viewBtn.title = mode === 'grid' ? 'Switch to list view' : 'Switch to grid view';

    const q = searchInput.value.trim().toLowerCase();
    const cur = currentAvatar();
    const favSet = new Set(s.favorites);
    const all = ctx().characters.map((c, i) => ({ c, i }));
    const byAvatar = new Map(all.map(e => [e.c.avatar, e]));

    body.replaceChildren();

    const matches = all
        .filter(e => !q || (e.c.name || '').toLowerCase().includes(q))
        .sort((a, b) => (a.c.name || '').localeCompare(b.c.name || '', undefined, { sensitivity: 'base' }));

    if (!q) {
        addSection('Favorites', s.favorites.map(a => byAvatar.get(a)).filter(Boolean), mode, favSet, cur);
        addSection('Recent', s.recent.map(a => byAvatar.get(a)).filter(Boolean), mode, favSet, cur);
    }
    if (!matches.length) {
        const empty = document.createElement('div');
        empty.className = 'qcs-empty';
        empty.textContent = q ? 'No characters match your search.' : 'No characters found.';
        body.appendChild(empty);
        return;
    }
    addSection(q ? 'Results' : 'All characters', matches, mode, favSet, cur);
}

/* ---------- init ---------- */
export function init() {
    const { eventSource, eventTypes } = ctx();
    getSettings();
    buildPanel();
    trackRecent();

    const refresh = () => { if (!panel.hidden) render(); };
    eventSource.on(eventTypes.CHAT_CHANGED, () => { trackRecent(); refresh(); });
    for (const t of ['CHARACTER_EDITED', 'CHARACTER_DELETED', 'CHARACTER_PAGE_LOADED']) {
        if (eventTypes[t]) eventSource.on(eventTypes[t], refresh);
    }
}

export const isOpen = () => Boolean(panel) && !panel.hidden;
export const close = () => { if (panel) closePanel(); };
export const toggle = () => { if (panel) (panel.hidden ? openPanel() : closePanel()); };
