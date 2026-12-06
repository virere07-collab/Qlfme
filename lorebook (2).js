/**
 * Quick Lorebook for SillyTavern: a pocket-sized lorebook menu.
 *
 * Active tab:   the lorebooks that apply to this chat (global, chat, persona, character, additional).
 *               Search, switch an entry on or off, open it, edit it, add or delete an entry.
 * Books tab:    every lorebook you have. Switch it on as a global lorebook, set it as this chat's lorebook,
 *               export it, import files, or start a new one.
 * Both tabs show how many tokens each lorebook (and entry) costs, and who uses it: "Used by Mia, Kai, +2 more".
 * Settings tab: the World Info settings (scan depth, budget, recursion...) and the Author's Note.
 *
 * Safety:
 * - Every write goes through SillyTavern's own save function, after re-reading the lorebook, so nothing
 *   you changed somewhere else is overwritten. If this SillyTavern cannot save from here, the panel is read-only.
 * - Import, new lorebook, global switches and settings use SillyTavern's own controls, so its checks still apply.
 * - Nothing is cached on disk or duplicated, and this tool stores no settings of its own.
 */

const PANEL_ID = 'qlv_panel';
const MAX_KEY_CHIPS = 5;
const CATEGORIES = ['All', 'Global', 'Chat', 'Character', 'Additional', 'Persona'];
const TABS = [['active', 'Active'], ['books', 'Books'], ['settings', 'Settings']];
// Where an entry goes in the prompt. A value this list does not know is kept as it is.
const POSITIONS = [
    [0, '↑ Before character'], [1, '↓ After character'], [2, "↑ Author's note top"], [3, "↓ Author's note bottom"],
    [4, '@ At depth'], [5, '↑ Example messages top'], [6, '↓ Example messages bottom'],
];
// Each is [label, selector of SillyTavern's own control, kind]. A control that does not exist is left out.
const WI_FIELDS = [
    ['Scan depth', '#world_info_depth', 'number'],
    ['Context budget (%)', '#world_info_budget', 'number'],
    ['Budget cap (tokens)', '#world_info_budget_cap', 'number'],
    ['Min activations', '#world_info_min_activations', 'number'],
    ['Max recursion steps', '#world_info_max_recursion_steps', 'number'],
    ['Insertion strategy', '#world_info_character_strategy', 'select'],
    ['Recursive scan', '#world_info_recursive', 'check'],
    ['Case sensitive', '#world_info_case_sensitive', 'check'],
    ['Match whole words', '#world_info_match_whole_words', 'check'],
    ['Include names', '#world_info_include_names', 'check'],
    ['Alert on overflow', '#world_info_overflow_alert', 'check'],
];
const NOTE_FIELDS = [
    ['Note', '#extension_floating_prompt', 'text'],
    ['Insert every N messages', '#extension_floating_interval', 'number'],
    ['Depth', '#extension_floating_depth', 'number'],
    ['Let the note trigger lorebook entries', '#extension_floating_allow_wi_scan', 'check'],
];

const state = {
    token: 0,
    tab: 'active',
    category: 'All',
    books: [],
    openEntries: new Set(), // UI state only, lives in memory
    editing: new Set(),     // entries whose edit form is showing
    dirty: new Set(),       // edit forms with unsaved typing
    ignoreUntil: 0,         // our own saves must not trigger a refresh that closes open forms
    run: 0,                 // bumps on every render, so old background counting stops
    usage: new Map(),       // lorebook name -> who uses it
};
const tokenNodes = new Map(); // entry id -> its small token label
const bookNodes = new Map();  // lorebook name -> its token label

let panel = null;
let listEl = null;
let searchEl = null;
let statusEl = null;
let menuEl = null;
let tabsEl = null;
let searchWrap = null;
let refreshTimer = null;

const ctx = () => SillyTavern.getContext();
const notify = (type, text) => globalThis.toastr?.[type](text, 'Lorebook');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const canEdit = () => typeof ctx().saveWorldInfo === 'function';

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
}

function button(label, cls, onClick) {
    const node = el('button', cls, label);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
}

function toArr(v) {
    if (Array.isArray(v)) return v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
    if (typeof v === 'string' && v.trim()) return v.split(',').map((s) => s.trim()).filter(Boolean);
    return [];
}

// "a, b, /c,d/i" -> ['a', 'b', '/c,d/i']. A regex key may contain commas, so it is kept whole.
function splitKeys(text) {
    const source = String(text ?? '');
    const regexKey = /\/(?:\\.|[^/\\\n])+\/[a-z]*(?=\s*(?:,|$))/y;
    const keys = [];
    let i = 0;
    while (i < source.length) {
        while (i < source.length && (source[i] === ',' || /\s/.test(source[i]))) i++;
        if (i >= source.length) break;
        regexKey.lastIndex = i;
        const match = source[i] === '/' ? regexKey.exec(source) : null;
        const end = match ? i + match[0].length : (source.indexOf(',', i) === -1 ? source.length : source.indexOf(',', i));
        const key = source.slice(i, end).trim();
        if (key) keys.push(key);
        i = end;
    }
    return keys;
}

const safeFileName = (name) => String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim() || 'lorebook';

let wiModule; // SillyTavern's own World Info module, loaded once
async function worldInfoModule() {
    if (wiModule === undefined) {
        try { wiModule = await import('/scripts/world-info.js'); } catch (error) { console.warn('[Lorebook] could not load the World Info module', error); wiModule = null; }
    }
    return wiModule;
}

/* ------------------------------------------------------------------ */
/* Token counts (one at a time, in the background) and "used by"       */
/* ------------------------------------------------------------------ */

const tokenCache = new Map(); // text -> tokens, memory only
let tokenChain = Promise.resolve();
const enqueue = (job) => { tokenChain = tokenChain.then(job).catch((error) => console.debug('[Lorebook] token job failed', error)); return tokenChain; };
const fmtTokens = (n) => `${Math.round(n).toLocaleString()} tok`;

async function tokensOf(text) {
    const key = String(text ?? '');
    if (!key) return 0;
    if (tokenCache.has(key)) return tokenCache.get(key);
    let n;
    try { n = await ctx().getTokenCountAsync?.(key); } catch { n = undefined; }
    if (!Number.isFinite(n)) n = Math.ceil(key.length / 4);
    if (tokenCache.size > 1500) tokenCache.clear();
    tokenCache.set(key, n);
    return n;
}

const sumTokens = (entries) => ({
    total: entries.reduce((a, e) => a + (e.tokens ?? 0), 0),
    on: entries.reduce((a, e) => a + (e.disabled ? 0 : (e.tokens ?? 0)), 0),
});

function showBookTokens(name, total, on, hasDisabled) {
    const node = bookNodes.get(name);
    if (!node) return;
    node.textContent = hasDisabled && on !== total ? `${fmtTokens(total)} · ${on.toLocaleString()} on` : fmtTokens(total);
    node.title = `Token cost of every entry in this lorebook. ${on.toLocaleString()} of ${total.toLocaleString()} come from entries that are switched on.`;
}

// Counts every entry of a lorebook already loaded in the panel, and fills in the small labels.
async function countBook(run, book) {
    if (book.failed) return;
    let sinceYield = 0;
    for (const e of book.entries) {
        if (run !== state.run) return;
        e.tokens = await tokensOf(e.content);
        const node = tokenNodes.get(`${book.name}::${e.uid}`);
        if (node) node.textContent = fmtTokens(e.tokens);
        if (++sinceYield % 8 === 0) await sleep(0);
    }
    if (run !== state.run) return;
    const { total, on } = sumTokens(book.entries);
    showBookTokens(book.name, total, on, book.entries.some((e) => e.disabled));
}

// For the Books tab: loads the lorebook just to count it.
async function countNamed(run, name) {
    if (run !== state.run) return;
    const data = await fetchBook(name);
    if (run !== state.run) return;
    const entries = Object.values(data?.entries ?? {});
    let total = 0;
    let on = 0;
    let sinceYield = 0;
    for (const raw of entries) {
        const n = await tokensOf(typeof raw.content === 'string' ? raw.content : '');
        total += n;
        if (!raw.disable) on += n;
        if (++sinceYield % 8 === 0) await sleep(0);
        if (run !== state.run) return;
    }
    showBookTokens(name, total, on, entries.some((raw) => raw.disable));
}

// Which characters, personas and chats use each lorebook.
async function buildUsage() {
    const c = ctx();
    const usage = new Map();
    const add = (book, who) => {
        if (typeof book !== 'string' || !book.trim() || !who) return;
        const name = book.trim();
        const list = usage.get(name) ?? [];
        if (!list.includes(who)) list.push(who);
        usage.set(name, list);
    };
    const characters = c.characters ?? [];
    for (const ch of characters) add(ch.data?.extensions?.world, ch.name);
    const byAvatar = new Map(characters.map((ch) => [String(ch.avatar ?? '').replace(/\.[^/.]+$/, ''), ch.name]));
    for (const entry of await additionalLore()) {
        for (const book of entry.extraBooks ?? []) add(book, byAvatar.get(entry.name) ?? entry.name);
    }
    const descriptions = c.powerUserSettings?.persona_descriptions ?? {};
    const personas = c.powerUserSettings?.personas ?? {};
    for (const [avatar, description] of Object.entries(descriptions)) add(description?.lorebook, `${personas[avatar] ?? avatar} (persona)`);
    add(c.chatMetadata?.world_info, 'this chat');
    for (const name of allNames()) if (isGlobal(name)) add(name, 'global');
    state.usage = usage;
}

function usedByLine(name) {
    const list = state.usage.get(name) ?? [];
    const line = el('div', 'qlv-usedby');
    if (!list.length) {
        line.textContent = 'Not used by anything yet';
        return line;
    }
    line.textContent = `Used by ${list.slice(0, 4).join(', ')}${list.length > 4 ? `, +${list.length - 4} more` : ''}`;
    line.title = list.join(', ');
    return line;
}

/* ------------------------------------------------------------------ */
/* Data: which lorebooks apply, and loading them                       */
/* ------------------------------------------------------------------ */

// "Additional lorebooks" are kept in World Info settings, which getContext() does not expose.
async function additionalLore() {
    const mod = await worldInfoModule();
    return mod?.world_info?.charLore ?? [];
}

const globalSelect = () => document.getElementById('world_info');
const allNames = () => [...(globalSelect()?.options ?? [])].map((o) => o.textContent.trim()).filter(Boolean);
const isGlobal = (name) => [...(globalSelect()?.options ?? [])].some((o) => o.selected && o.textContent.trim() === name);
const chatBookName = () => ctx().chatMetadata?.world_info || '';

async function collectSources() {
    const c = ctx();
    const map = new Map(); // lorebook name -> Set of source tags
    const add = (name, tag) => {
        if (typeof name !== 'string' || !name.trim()) return;
        const n = name.trim();
        if (!map.has(n)) map.set(n, new Set());
        map.get(n).add(tag);
    };

    document.querySelectorAll('#world_info option:checked').forEach((o) => add(o.textContent, 'Global'));
    add(c.chatMetadata?.world_info, 'Chat');
    add(c.powerUserSettings?.persona_description_lorebook, 'Persona');

    const chars = [];
    if (c.groupId != null) {
        const group = c.groups?.find((g) => String(g.id) === String(c.groupId));
        for (const avatar of group?.members ?? []) {
            const ch = c.characters?.find((x) => x.avatar === avatar);
            if (ch) chars.push(ch);
        }
    } else if (c.characterId != null && c.characters?.[c.characterId]) {
        chars.push(c.characters[c.characterId]);
    }
    const extra = await additionalLore();
    for (const ch of chars) {
        const suffix = chars.length > 1 ? `: ${ch.name}` : '';
        add(ch.data?.extensions?.world, `Character${suffix}`);
        const fileName = ch.avatar?.replace(/\.[^/.]+$/, '');
        extra.find((x) => x.name === fileName)?.extraBooks?.forEach((book) => add(book, `Additional${suffix}`));
    }
    return [...map.entries()].map(([name, tags]) => ({ name, tags: [...tags] }));
}

async function fetchBook(name) {
    const c = ctx();
    if (typeof c.loadWorldInfo === 'function') {
        try {
            const data = await c.loadWorldInfo(name);
            if (data && data.entries) return data;
        } catch (err) {
            console.debug('[Lorebook] loadWorldInfo failed, falling back to API', err);
        }
    }
    const res = await fetch('/api/worldinfo/get', { method: 'POST', headers: c.getRequestHeaders(), body: JSON.stringify({ name }) });
    if (!res.ok) return null;
    return await res.json();
}

// A plain view-model of one entry. Never keeps a reference to the source data.
function entryVm(e) {
    const keys = toArr(e.key);
    const secondary = toArr(e.keysecondary);
    const name = typeof e.comment === 'string' ? e.comment.trim() : '';
    const display = name || keys[0] || `Entry #${e.uid}`;
    return {
        uid: e.uid,
        display,
        name,
        keys,
        secondary,
        content: typeof e.content === 'string' ? e.content : '',
        disabled: !!e.disable,
        constant: !!e.constant,
        position: Number(e.position) || 0,
        depth: Number.isFinite(Number(e.depth)) ? Number(e.depth) : 4,
        order: Number.isFinite(Number(e.order)) ? Number(e.order) : 100,
        hay: [display, name, ...keys, ...secondary].join('\n').toLowerCase(),
    };
}

function normalizeBook(src, data) {
    const raw = data && data.entries ? Object.values(data.entries) : [];
    const entries = raw.map(entryVm);
    entries.sort((a, b) => (Number(a.uid) || 0) - (Number(b.uid) || 0));
    return { name: src.name, tags: src.tags, entries, failed: data == null };
}

async function load() {
    const token = ++state.token;
    setStatus('Loading…');
    const sources = await collectSources();
    await buildUsage();
    if (token !== state.token) return;
    if (!sources.length) {
        state.books = [];
        render();
        return;
    }
    const results = await Promise.all(sources.map(async (s) => {
        try {
            return { src: s, data: await fetchBook(s.name) };
        } catch (err) {
            console.warn('[Lorebook] could not load lorebook', s.name, err);
            return { src: s, data: null };
        }
    }));
    if (token !== state.token) return; // a newer load started
    state.books = results.map((r) => normalizeBook(r.src, r.data));
    render();
}

/* ------------------------------------------------------------------ */
/* Writing (always re-read first, save through SillyTavern)            */
/* ------------------------------------------------------------------ */

// Re-reads the lorebook, lets `change` edit a copy, then saves the copy through SillyTavern's own function.
async function mutateBook(name, change) {
    const c = ctx();
    if (!canEdit()) throw new Error('This SillyTavern version cannot save lorebooks from here.');
    const fresh = await fetchBook(name);
    if (!fresh?.entries) throw new Error('Could not load that lorebook.');
    const copy = structuredClone(fresh);
    await change(copy);
    state.ignoreUntil = Date.now() + 1500;
    await c.saveWorldInfo(name, copy, true);
    try { c.reloadWorldInfoEditor?.(name); } catch { /* the editor may not be open */ }
}

async function patchEntry(name, uid, patch) {
    let updated;
    await mutateBook(name, (data) => {
        const raw = data.entries?.[uid];
        if (!raw) throw new Error('That entry no longer exists.');
        Object.assign(raw, patch);
        updated = raw;
    });
    return entryVm(updated);
}

async function addEntry(name) {
    const mod = await worldInfoModule();
    if (typeof mod?.createWorldInfoEntry !== 'function') throw new Error('This SillyTavern version cannot add entries from here.');
    let uid;
    await mutateBook(name, (data) => {
        const entry = mod.createWorldInfoEntry(name, data);
        if (!entry || data.entries?.[entry.uid] === undefined) throw new Error('Could not create the entry.');
        entry.comment = 'New entry';
        uid = entry.uid;
    });
    return uid;
}

async function removeEntry(name, uid) {
    await mutateBook(name, (data) => {
        if (!data.entries?.[uid]) throw new Error('That entry no longer exists.');
        delete data.entries[uid];
    });
}

function setGlobal(name, on) {
    const select = globalSelect();
    const option = [...(select?.options ?? [])].find((o) => o.textContent.trim() === name);
    if (!option) throw new Error('That lorebook is not in the global list.');
    option.selected = on;
    $(select).trigger('change'); // SillyTavern's own handler saves the choice
}

async function setChatBook(name) {
    const c = ctx();
    if (!c.chatMetadata) throw new Error('Open a chat first.');
    if (name) c.chatMetadata.world_info = name; else delete c.chatMetadata.world_info;
    await c.saveMetadata?.();
    $('.chat_lorebook_button').toggleClass('world_set', Boolean(name));
}

async function exportBook(name) {
    const data = await fetchBook(name);
    if (!data?.entries) throw new Error('Could not load that lorebook.');
    const blob = new Blob([JSON.stringify(data, null, 4)], { type: 'application/json' });
    const link = el('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${safeFileName(name)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

// Hands each file to SillyTavern's own import box, so its conversion and overwrite checks apply.
async function importFiles(files) {
    const input = document.getElementById('world_import_file');
    if (!input) return notify('error', 'This SillyTavern version has no import box to use.');
    for (const file of files) {
        const list = new DataTransfer();
        list.items.add(file);
        input.files = list.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(1200);
    }
    notify('info', `Sent ${files.length} file${files.length > 1 ? 's' : ''} to SillyTavern's importer.`);
    await sleep(500);
    render();
}

// Copies a value into SillyTavern's own control, so the same handlers run as if you used its menu.
function pushValue(selector, value, kind) {
    const node = $(selector);
    if (!node.length) return;
    if (kind === 'check') node.prop('checked', Boolean(value)); else node.val(value);
    node.trigger('input').trigger('change');
}

/* ------------------------------------------------------------------ */
/* UI: entries                                                         */
/* ------------------------------------------------------------------ */

function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
}

function field(label, control) {
    const wrap = el('label', 'qlv-field');
    wrap.append(el('span', 'qlv-field-label', label), control);
    return wrap;
}

function replaceEntry(book, vm, node) {
    const index = book.entries.findIndex((x) => String(x.uid) === String(vm.uid));
    if (index >= 0) book.entries[index] = vm;
    const fresh = buildEntry(book, vm);
    node.replaceWith(fresh);
    applyFilter();
    const run = state.run;
    enqueue(() => countBook(run, book));
}

function viewBox(book, e, node) {
    const box = el('div', 'qlv-content');
    if (e.keys.length > MAX_KEY_CHIPS) box.append(el('div', 'qlv-meta', `Keywords: ${e.keys.join(', ')}`));
    if (e.secondary.length) box.append(el('div', 'qlv-meta', `Secondary: ${e.secondary.join(', ')}`));
    box.append(el('div', 'qlv-text', e.content || '(empty)'));
    if (canEdit() && !book.failed) {
        const id = `${book.name}::${e.uid}`;
        box.append(el('div', 'qlv-actions', ''));
        box.lastChild.append(button('Edit', 'menu_button qlv-btn', () => {
            state.editing.add(id);
            node.querySelector('.qlv-content')?.replaceWith(editForm(book, e, node));
        }));
    }
    return box;
}

function editForm(book, e, node) {
    const id = `${book.name}::${e.uid}`;
    const box = el('div', 'qlv-content qlv-form');
    const mark = () => state.dirty.add(id);

    const title = el('input', 'text_pole'); title.value = e.name; title.placeholder = e.keys[0] || 'Title';
    const keys = el('textarea', 'text_pole'); keys.rows = 2; keys.value = e.keys.join(', ');
    const secondary = el('textarea', 'text_pole'); secondary.rows = 1; secondary.value = e.secondary.join(', ');
    const content = el('textarea', 'text_pole qlv-textarea'); content.rows = 8; content.value = e.content;

    const position = el('select', 'text_pole');
    const known = POSITIONS.some(([value]) => value === e.position);
    for (const [value, label] of [...POSITIONS, ...(known ? [] : [[e.position, `Other (${e.position})`]])]) position.append(new Option(label, String(value)));
    position.value = String(e.position);
    const depth = el('input', 'text_pole'); depth.type = 'number'; depth.min = '0'; depth.value = String(e.depth);
    const order = el('input', 'text_pole'); order.type = 'number'; order.value = String(e.order);
    const constant = el('input'); constant.type = 'checkbox'; constant.checked = e.constant;

    const depthField = field('Depth', depth);
    const syncDepth = () => { depthField.hidden = Number(position.value) !== 4; };
    position.addEventListener('change', syncDepth);
    syncDepth();

    box.append(
        field('Title', title), field('Keywords (comma separated)', keys), field('Secondary keywords', secondary),
        field('Content', content), field('Position', position), depthField, field('Order', order),
        field('Always active (constant)', constant),
    );
    box.addEventListener('input', mark);
    box.addEventListener('change', mark);

    const finish = () => { state.editing.delete(id); state.dirty.delete(id); };
    const actions = el('div', 'qlv-actions');
    actions.append(
        button('Save', 'menu_button qlv-btn qlv-primary', async () => {
            const patch = {
                comment: title.value.trim(),
                key: splitKeys(keys.value),
                keysecondary: splitKeys(secondary.value),
                content: content.value,
                position: Number(position.value),
                order: Number(order.value) || 0,
                constant: constant.checked,
            };
            if (patch.position === 4) patch.depth = Math.max(0, Number(depth.value) || 0);
            if (patch.keysecondary.length) patch.selective = true;
            try {
                const vm = await patchEntry(book.name, e.uid, patch);
                finish();
                notify('success', 'Saved.');
                replaceEntry(book, vm, node);
            } catch (error) {
                console.error('[Lorebook]', error);
                notify('error', error?.message || 'Could not save.');
            }
        }),
        button('Cancel', 'menu_button qlv-btn', () => {
            finish();
            node.querySelector('.qlv-content')?.replaceWith(viewBox(book, e, node));
        }),
        button('', 'menu_button qlv-btn qlv-danger fa-solid fa-trash-can', async () => {
            const ok = await ctx().Popup.show.confirm('Delete entry?', `"${e.display}" will be deleted from "${book.name}". This cannot be undone.`);
            if (!ok) return;
            try {
                await removeEntry(book.name, e.uid);
                finish();
                state.openEntries.delete(id);
                await load();
            } catch (error) {
                console.error('[Lorebook]', error);
                notify('error', error?.message || 'Could not delete the entry.');
            }
        }),
    );
    actions.lastChild.title = 'Delete entry';
    box.append(actions);
    return box;
}

function buildEntry(book, e) {
    const id = `${book.name}::${e.uid}`;
    const d = el('details', 'qlv-entry');
    d.dataset.hay = e.hay;
    d.dataset.id = id;
    if (e.disabled) d.classList.add('qlv-disabled');

    const sum = el('summary', 'qlv-entry-sum');
    const row = el('div', 'qlv-entry-row');
    row.append(el('span', 'qlv-entry-title', e.display));
    const tok = el('span', 'qlv-etok', e.tokens !== undefined ? fmtTokens(e.tokens) : '');
    tokenNodes.set(id, tok);
    row.append(tok);
    if (e.constant) row.append(el('span', 'qlv-badge', 'Constant'));
    if (e.disabled) row.append(el('span', 'qlv-badge qlv-badge-off', 'Off'));

    if (canEdit() && !book.failed) {
        const sw = el('button', 'qlv-switch');
        sw.type = 'button';
        sw.title = e.disabled ? 'Off. Tap to switch on' : 'On. Tap to switch off';
        sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-checked', String(!e.disabled));
        sw.addEventListener('click', async (event) => {
            event.preventDefault(); // do not open or close the entry
            event.stopPropagation();
            sw.disabled = true;
            try {
                const vm = await patchEntry(book.name, e.uid, { disable: !e.disabled });
                replaceEntry(book, vm, d);
            } catch (error) {
                console.error('[Lorebook]', error);
                notify('error', error?.message || 'Could not switch the entry.');
                sw.disabled = false;
            }
        });
        row.append(sw);
    }
    sum.append(row);

    const keysRow = el('div', 'qlv-keys');
    if (e.keys.length) {
        e.keys.slice(0, MAX_KEY_CHIPS).forEach((k) => keysRow.append(el('span', 'qlv-key', k)));
        if (e.keys.length > MAX_KEY_CHIPS) keysRow.append(el('span', 'qlv-key qlv-key-more', `+${e.keys.length - MAX_KEY_CHIPS}`));
    } else {
        keysRow.append(el('span', 'qlv-nokeys', e.constant ? 'always active' : 'no keywords'));
    }
    sum.append(keysRow);
    d.append(sum);

    // The body is built only when the entry is first opened.
    const ensureContent = () => {
        if (d.querySelector('.qlv-content')) return;
        d.append(state.editing.has(id) ? editForm(book, e, d) : viewBox(book, e, d));
    };
    d.addEventListener('toggle', () => {
        if (d.open) { state.openEntries.add(id); ensureContent(); } else state.openEntries.delete(id);
    });
    if (state.openEntries.has(id) || state.editing.has(id)) {
        d.open = true;
        ensureContent();
    }
    return d;
}

/* ------------------------------------------------------------------ */
/* UI: tabs                                                            */
/* ------------------------------------------------------------------ */

const inCategory = (tags, category) => category === 'All' || tags.some((t) => t.split(':')[0] === category);

function renderCategories() {
    menuEl.replaceChildren(...CATEGORIES.map((category) => {
        const count = state.books.filter((b) => inCategory(b.tags, category)).length;
        const btn = el('button', 'qlv-tab', `${category} ${count}`);
        btn.type = 'button';
        btn.setAttribute('aria-pressed', String(category === state.category));
        btn.addEventListener('click', () => { state.category = category; render(); });
        return btn;
    }));
}

function renderTabs() {
    tabsEl.replaceChildren(...TABS.map(([id, label]) => {
        const btn = el('button', 'qlv-toptab', label);
        btn.type = 'button';
        btn.setAttribute('aria-pressed', String(id === state.tab));
        btn.addEventListener('click', () => { state.tab = id; render(); });
        return btn;
    }));
}

function renderActive() {
    renderCategories();
    if (!state.books.length) {
        listEl.append(el('div', 'qlv-empty', 'No lorebook is attached. Attach one in the Books tab.'));
        setStatus('0 lorebooks');
        return;
    }
    const books = state.books.filter((b) => inCategory(b.tags, state.category));
    if (!books.length) listEl.append(el('div', 'qlv-empty', `No ${state.category} lorebook here.`));

    for (const book of books) {
        const bk = el('details', 'qlv-book');
        bk.open = true;
        const sum = el('summary', 'qlv-book-sum');
        sum.append(el('span', 'qlv-book-name', book.name));
        const tags = el('span', 'qlv-book-tags');
        book.tags.forEach((t) => tags.append(el('span', 'qlv-tag', t)));
        const bookTok = el('span', 'qlv-btok', '');
        bookNodes.set(book.name, bookTok);
        sum.append(tags, bookTok, el('span', 'qlv-count', String(book.entries.length)));
        bk.append(sum);

        if (book.failed) {
            bk.append(el('div', 'qlv-empty', 'Could not load this lorebook (it may have been renamed or deleted).'));
        } else {
            const body = el('div', 'qlv-book-body');
            body.append(usedByLine(book.name));
            if (!book.entries.length) body.append(el('div', 'qlv-empty', 'No entries.'));
            book.entries.forEach((e) => body.append(buildEntry(book, e)));
            if (canEdit()) {
                body.append(button('+ Add entry', 'menu_button qlv-btn qlv-add', async () => {
                    try {
                        const uid = await addEntry(book.name);
                        const id = `${book.name}::${uid}`;
                        state.openEntries.add(id);
                        state.editing.add(id);
                        await load();
                    } catch (error) {
                        console.error('[Lorebook]', error);
                        notify('error', error?.message || 'Could not add an entry.');
                    }
                }));
            }
            bk.append(body);
        }
        listEl.append(bk);
    }
    applyFilter();
    const run = state.run;
    for (const book of books) enqueue(() => countBook(run, book));
}

// The Books tab: every lorebook, with its switches. Tags come from what applies to this chat.
async function renderBooks() {
    const token = state.token;
    const run = state.run;
    const names = allNames();
    const sources = await collectSources();
    await buildUsage();
    if (state.tab !== 'books' || token !== state.token || run !== state.run) return;
    const tagsOf = new Map(sources.map((s) => [s.name, s.tags]));

    const bar = el('div', 'qlv-toolbar');
    const picker = el('input');
    picker.type = 'file';
    picker.accept = '.json,.lorebook';
    picker.multiple = true;
    picker.hidden = true;
    picker.addEventListener('change', async () => {
        const files = [...picker.files];
        picker.value = '';
        if (files.length) await importFiles(files);
    });
    bar.append(
        button('Import', 'menu_button qlv-btn', () => picker.click()),
        button('New lorebook', 'menu_button qlv-btn', () => {
            const create = document.getElementById('world_create_button');
            if (create) create.click(); else notify('error', 'This SillyTavern version has no button to start a new lorebook.');
        }),
        picker,
    );
    listEl.append(bar);

    if (!names.length) {
        listEl.append(el('div', 'qlv-empty', 'No lorebooks found yet. Import one or start a new one.'));
        setStatus('0 lorebooks');
        return;
    }
    for (const name of names) {
        const row = el('div', 'qlv-bookrow');
        row.dataset.name = name.toLowerCase();
        const head = el('div', 'qlv-bookrow-head');
        head.append(el('span', 'qlv-book-name', name));
        const tags = el('span', 'qlv-book-tags');
        (tagsOf.get(name) ?? []).forEach((t) => tags.append(el('span', 'qlv-tag', t)));
        const bookTok = el('span', 'qlv-btok', '…');
        bookNodes.set(name, bookTok);
        head.append(tags, bookTok);

        const actions = el('div', 'qlv-actions');
        const chip = (label, pressed, onClick) => {
            const node = button(label, 'qlv-chip', onClick);
            node.setAttribute('aria-pressed', String(pressed));
            return node;
        };
        const globalChip = chip('Global', isGlobal(name), () => {
            try {
                setGlobal(name, globalChip.getAttribute('aria-pressed') !== 'true');
                globalChip.setAttribute('aria-pressed', String(isGlobal(name)));
            } catch (error) { notify('error', error?.message || 'Could not change it.'); }
        });
        const chatChip = chip('This chat', chatBookName() === name, async () => {
            try {
                await setChatBook(chatBookName() === name ? '' : name);
                scheduleRefresh(true);
                render();
            } catch (error) { notify('error', error?.message || 'Could not change it.'); }
        });
        const exportBtn = button('Export', 'qlv-chip', async () => {
            try { await exportBook(name); } catch (error) { notify('error', error?.message || 'Could not export.'); }
        });
        actions.append(globalChip, chatChip, exportBtn);
        row.append(head, usedByLine(name), actions);
        listEl.append(row);
    }
    applyFilter();
    for (const name of names) enqueue(() => countNamed(run, name));
}

// Mirrors one of SillyTavern's own controls. Changing it here runs the same handlers as its own menu.
function mirrorRow([label, selector, kind]) {
    const original = document.querySelector(selector);
    if (!original) return null;
    let input;
    if (kind === 'select') {
        input = original.cloneNode(true);
        input.removeAttribute('id');
        input.value = original.value;
        input.className = 'text_pole';
    } else if (kind === 'check') {
        input = el('input');
        input.type = 'checkbox';
        input.checked = original.checked;
    } else if (kind === 'text') {
        input = el('textarea', 'text_pole qlv-textarea');
        input.rows = 6;
        input.value = original.value;
    } else {
        input = el('input', 'text_pole');
        input.type = 'number';
        for (const attr of ['min', 'max', 'step']) if (original.getAttribute(attr) != null) input.setAttribute(attr, original.getAttribute(attr));
        input.value = original.value;
    }
    const send = () => {
        const value = kind === 'check' ? input.checked : input.value;
        if (kind === 'number' && (value === '' || (!input.checkValidity() && !input.validity.stepMismatch))) { input.value = original.value; return; }
        pushValue(selector, value, kind);
    };
    input.addEventListener(kind === 'text' ? 'input' : 'change', send);
    return field(label, input);
}

function renderSettings() {
    const section = (title, specs, emptyText) => {
        const box = el('div', 'qlv-section');
        box.append(el('div', 'qlv-section-title', title));
        const rows = specs.map(mirrorRow).filter(Boolean);
        if (rows.length) box.append(...rows); else box.append(el('div', 'qlv-empty', emptyText));
        return box;
    };
    listEl.append(
        section('World Info settings', WI_FIELDS, 'SillyTavern\'s World Info settings were not found.'),
        section("Author's Note (this chat)", NOTE_FIELDS, "SillyTavern's Author's Note was not found."),
    );
    setStatus('These are the same settings as in SillyTavern\'s own menus.');
}

function render() {
    if (!listEl) return;
    state.run++;
    tokenNodes.clear();
    bookNodes.clear();
    renderTabs();
    listEl.replaceChildren();
    const active = state.tab === 'active';
    menuEl.hidden = !active;
    searchWrap.hidden = state.tab === 'settings';
    searchEl.placeholder = active ? 'Search name or keyword…' : 'Search lorebooks…';
    if (state.tab === 'active') renderActive();
    else if (state.tab === 'books') renderBooks();
    else renderSettings();
}

// Instant filter. Only toggles `hidden`, so open entries and forms stay as they are.
function applyFilter() {
    if (!listEl) return;
    const terms = (searchEl?.value || '').toLowerCase().split(/\s+/).filter(Boolean);
    const searching = terms.length > 0;

    if (state.tab === 'books') {
        let shown = 0;
        listEl.querySelectorAll('.qlv-bookrow').forEach((row) => {
            const ok = terms.every((t) => row.dataset.name.includes(t));
            row.hidden = !ok;
            if (ok) shown++;
        });
        setStatus(`${shown} lorebook${shown === 1 ? '' : 's'}${canEdit() ? '' : ' · read-only here'}`);
        return;
    }
    if (state.tab !== 'active') return;

    let shown = 0;
    let total = 0;
    let booksShown = 0;
    listEl.querySelectorAll('.qlv-book').forEach((bk) => {
        const entries = bk.querySelectorAll('.qlv-entry');
        let visible = 0;
        entries.forEach((en) => {
            const ok = terms.every((t) => en.dataset.hay.includes(t));
            en.hidden = !ok;
            if (ok) visible++;
        });
        total += entries.length;
        shown += visible;
        bk.hidden = searching && visible === 0;
        if (!bk.hidden) booksShown++;
        if (searching && visible > 0) bk.open = true;
        const countEl = bk.querySelector('.qlv-count');
        if (countEl) countEl.textContent = searching ? `${visible}/${entries.length}` : String(entries.length);
    });

    listEl.querySelector('.qlv-nomatch')?.remove();
    if (searching && total > 0 && shown === 0) listEl.append(el('div', 'qlv-empty qlv-nomatch', 'No entries match your search.'));
    if (state.books.length) {
        const note = canEdit() ? '' : ' · read-only here';
        setStatus(searching ? `${shown} of ${total} entries match` : `${total} entries · ${booksShown} lorebook${booksShown === 1 ? '' : 's'}${note}`);
    }
}

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

function buildPanel() {
    panel = el('div', 'qlv-panel');
    panel.id = PANEL_ID;
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Lorebook');

    const header = el('div', 'qlv-header');
    const title = el('div', 'qlv-title');
    title.append(el('i', 'fa-solid fa-book-open'), el('span', '', 'Lorebook'));
    const refreshBtn = el('button', 'qlv-iconbtn');
    refreshBtn.type = 'button';
    refreshBtn.title = 'Refresh';
    refreshBtn.append(el('i', 'fa-solid fa-rotate'));
    refreshBtn.addEventListener('click', () => { state.dirty.clear(); load(); });
    const closeBtn = el('button', 'qlv-iconbtn');
    closeBtn.type = 'button';
    closeBtn.title = 'Close';
    closeBtn.append(el('i', 'fa-solid fa-xmark'));
    closeBtn.addEventListener('click', closePanel);
    header.append(title, el('div', 'qlv-spacer'), refreshBtn, closeBtn);

    tabsEl = el('div', 'qlv-toptabs');
    searchWrap = el('div', 'qlv-search');
    searchEl = el('input', 'text_pole qlv-search-input');
    searchEl.type = 'search';
    searchEl.autocomplete = 'off';
    searchEl.spellcheck = false;
    searchEl.addEventListener('input', applyFilter);
    searchWrap.append(searchEl);

    menuEl = el('div', 'qlv-menu');
    statusEl = el('div', 'qlv-status');
    listEl = el('div', 'qlv-list');
    panel.append(header, tabsEl, menuEl, searchWrap, statusEl, listEl);
    document.body.append(panel);
}

function onKeyDown(e) {
    if (e.key === 'Escape' && panel && !panel.hidden && !e.defaultPrevented) closePanel();
}

function openPanel() {
    if (!panel) buildPanel();
    panel.hidden = false;
    document.addEventListener('keydown', onKeyDown);
    load(); // always fresh on open
    if (window.matchMedia?.('(pointer: fine)').matches) searchEl.focus();
}

function closePanel() {
    if (!panel) return;
    panel.hidden = true;
    document.removeEventListener('keydown', onKeyDown);
}

function togglePanel() {
    if (panel && !panel.hidden) closePanel(); else openPanel();
}

// Refresh while open when the chat or lorebook setup changes. Never while a form has unsaved typing,
// and not for the changes this panel just made itself.
function scheduleRefresh(force = false) {
    if (!panel || panel.hidden) return;
    if (force !== true && (state.dirty.size > 0 || Date.now() < state.ignoreUntil)) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(load, 250);
}

export function init() {
    const { eventSource, eventTypes } = ctx();
    for (const name of ['CHAT_CHANGED', 'WORLDINFO_UPDATED', 'WORLDINFO_SETTINGS_UPDATED', 'GROUP_UPDATED', 'CHARACTER_EDITED', 'PERSONA_CHANGED']) {
        if (eventTypes?.[name]) eventSource.on(eventTypes[name], () => scheduleRefresh());
    }
    $(document).on('change', '#world_info', () => scheduleRefresh());
}

export const isOpen = () => Boolean(panel) && !panel.hidden;
export { togglePanel as toggle, closePanel as close };
