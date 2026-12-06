/**
 * Chat Navigator for SillyTavern.
 *
 * Messages tab: the current chat as a paged list (#id, who, preview), with keyword search,
 *               a who filter, a "go to #" box, and tap-to-jump.
 * Chats tab:    every chat of a character (the current one, or any other), with your own tags,
 *               a tag filter, a note of which greeting each chat started with, open, and delete.
 *
 * Tags and greeting notes are kept in SillyTavern's own extension settings, keyed by character and
 * chat file name. Chat files are only touched by Delete (always asks first), Rename (your tags move
 * with the new name) and Import (adds a file, never opens it). The chat that is open is never changed.
 */

const MODULE = 'chat_navigator';
const DEFAULTS = Object.freeze({ tags: {}, intro: {}, pageSize: 10 });
const MAX_TAGS = 12;
const MAX_ALT_GREETINGS = 12;

const ctx = () => SillyTavern.getContext();
const notify = (type, text) => globalThis.toastr?.[type](text, 'Chat Navigator');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stripExt = (file) => String(file).replace(/\.jsonl$/i, '');
const withExt = (file) => `${stripExt(file)}.jsonl`;
const keyOf = (char, file) => `${char.avatar}::${stripExt(file)}`;
const plain = (text) => String(text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

// SillyTavern's own script module, for functions that are not always on the context object.
let scriptModule = null;
const api = (name) => ctx()[name] ?? scriptModule?.[name];

/* ---------- settings ---------- */
function getSettings() {
    const { extensionSettings } = ctx();
    extensionSettings[MODULE] ??= structuredClone(DEFAULTS);
    const s = extensionSettings[MODULE];
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (s[key] === undefined) s[key] = structuredClone(value);
    }
    return s;
}
const save = () => ctx().saveSettingsDebounced();

/* ---------- characters and chats ---------- */
const characters = () => ctx().characters ?? [];

function currentCharacter() {
    const c = ctx();
    return c.characterId != null ? c.characters?.[c.characterId] ?? null : null;
}

const isCurrentChat = (char, file) => {
    const cur = currentCharacter();
    return Boolean(cur) && cur.avatar === char.avatar && ctx().chatId === stripExt(file);
};

function dateInfo(value) {
    try {
        const m = ctx().timestampToMoment?.(value);
        if (m?.isValid?.()) return { text: m.format('lll'), time: m.valueOf() };
    } catch { /* fall through */ }
    const t = Date.parse(value);
    return Number.isNaN(t) ? { text: String(value ?? ''), time: 0 } : { text: new Date(t).toLocaleString(), time: t };
}

async function post(url, body) {
    const response = await fetch(url, { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Request failed (${response.status}).`);
    return response;
}

const chatCache = new Map(); // avatar -> list

async function fetchChats(char, force = false) {
    if (!force && chatCache.has(char.avatar)) return chatCache.get(char.avatar);
    const data = await (await post('/api/characters/chats', { avatar_url: char.avatar })).json();
    const raw = data?.error ? [] : Array.isArray(data) ? data : Object.values(data ?? {});
    const list = raw.filter((x) => x?.file_name).map((x) => {
        const d = dateInfo(x.last_mes);
        return { file: stripExt(x.file_name), size: x.file_size, count: x.chat_items, preview: plain(x.mes), date: d.text, time: d.time };
    });
    list.sort((a, b) => b.time - a.time);
    chatCache.set(char.avatar, list);
    return list;
}

async function openChat(char, file) {
    const c = ctx();
    const index = characters().findIndex((x) => x.avatar === char.avatar);
    if (index < 0) throw new Error('That character was not found.');
    if (Number(c.characterId) !== index || c.characterId == null) {
        const select = api('selectCharacterById');
        if (typeof select !== 'function') throw new Error('This SillyTavern version cannot switch character from here.');
        await select(String(index));
    }
    const open = api('openCharacterChat');
    if (typeof open !== 'function') throw new Error('This SillyTavern version cannot open a chat from here.');
    await open(stripExt(file));
}

async function deleteChat(char, file) {
    if (isCurrentChat(char, file)) return notify('info', 'Open another chat first. The chat that is open cannot be deleted here.');
    const ok = await ctx().Popup.show.confirm('Delete chat?', `"${stripExt(file)}" of ${char.name} will be deleted for good. This cannot be undone.`);
    if (!ok) return;
    await post('/api/chats/delete', { chatfile: withExt(file), avatar_url: char.avatar });
    const s = getSettings();
    delete s.tags[keyOf(char, file)];
    delete s.intro[keyOf(char, file)];
    save();
    chatCache.delete(char.avatar);
}

// File-name safe text: no slashes or other characters a file name cannot hold.
const cleanName = (text) => stripExt(String(text ?? '').trim())
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120);

// Returns true when the chat was renamed. Tags and the greeting note follow the new name.
async function renameChat(char, file) {
    if (isCurrentChat(char, file)) return notify('info', 'Open another chat first. The chat that is open cannot be renamed here.') && false;
    const ask = ctx().Popup?.show?.input;
    const raw = ask
        ? await ask('Rename chat', 'New name (no .jsonl needed). Your tags and greeting note move with it.', stripExt(file))
        : globalThis.prompt('New name for this chat:', stripExt(file));
    if (raw == null) return false; // cancelled
    const name = cleanName(raw);
    if (!name) return notify('warning', 'That name is empty or not allowed.') && false;
    if (name === stripExt(file)) return false;
    const taken = (chatCache.get(char.avatar) ?? []).some((x) => x.file !== stripExt(file) && x.file.toLowerCase() === name.toLowerCase());
    if (taken) return notify('warning', `A chat called "${name}" already exists.`) && false;

    const response = await post('/api/chats/rename', {
        is_group: false,
        avatar_url: char.avatar,
        original_file: withExt(file),
        renamed_file: withExt(name),
    });
    let finalName = name;
    try {
        const data = await response.clone().json();
        if (data?.sanitizedFileName) finalName = stripExt(data.sanitizedFileName);
    } catch { /* the server may reply with no body */ }

    const s = getSettings();
    const from = keyOf(char, file);
    const to = keyOf(char, finalName);
    for (const store of [s.tags, s.intro]) {
        if (store[from] !== undefined) { store[to] = store[from]; delete store[from]; }
    }
    save();
    chatCache.delete(char.avatar);
    notify('success', `Renamed to "${finalName}".`);
    return true;
}

// Adds chat files to a character. Nothing is opened or switched, so the running chat is not touched.
async function importChats(char, files) {
    const c = ctx();
    const result = { ok: 0, failed: [] };
    for (const file of files) {
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        if (ext !== 'json' && ext !== 'jsonl') { result.failed.push(`${file.name} (only .json or .jsonl)`); continue; }
        try {
            const form = new FormData();
            form.append('file_type', ext);
            form.append('avatar_url', char.avatar);
            form.append('character_name', cleanName(char.name) || 'character');
            form.append('user_name', cleanName(c.name1) || 'User');
            form.append('avatar', file);
            const headers = { ...c.getRequestHeaders({ omitContentType: true }) };
            for (const key of Object.keys(headers)) if (key.toLowerCase() === 'content-type') delete headers[key]; // the browser sets the multipart boundary
            const response = await fetch('/api/chats/import', { method: 'POST', headers, body: form });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || data?.error) throw new Error(`Request failed (${response.status}).`);
            result.ok++;
        } catch (error) {
            console.error('[Chat Navigator] import failed', file.name, error);
            result.failed.push(file.name);
        }
    }
    chatCache.delete(char.avatar);
    return result;
}

// Which greeting a chat started with: 0 = the main greeting, 1+ = alternate greeting number, -1 = none.
async function detectIntro(char, file) {
    let first;
    if (isCurrentChat(char, file)) {
        first = ctx().chat?.[0];
    } else {
        const data = await (await post('/api/chats/get', { ch_name: char.name, file_name: stripExt(file), avatar_url: char.avatar })).json();
        first = Array.isArray(data) ? data.find((m) => typeof m?.mes === 'string') : null;
    }
    if (!first || first.is_user) return -1;
    return Number(first.swipe_id) || 0;
}

const introLabel = (n) => (n === undefined ? '' : n < 0 ? 'No greeting' : n === 0 ? 'Main greeting' : `Alt greeting #${n}`);

/* ---------- tags ---------- */
const tagsOf = (key) => getSettings().tags[key] ?? [];

function addTags(key, text) {
    const s = getSettings();
    const list = s.tags[key] ?? [];
    for (const raw of String(text).split(',')) {
        const tag = raw.trim().slice(0, 30);
        if (tag && list.length < MAX_TAGS && !list.some((t) => t.toLowerCase() === tag.toLowerCase())) list.push(tag);
    }
    s.tags[key] = list;
    save();
}

function removeTag(key, tag) {
    const s = getSettings();
    s.tags[key] = (s.tags[key] ?? []).filter((t) => t !== tag);
    if (!s.tags[key].length) delete s.tags[key];
    save();
}

const allTags = () => [...new Set(Object.values(getSettings().tags).flat())].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

/* ---------- small DOM helpers ---------- */
function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function button(label, className, onClick) {
    const node = el('button', `menu_button ${className}`, label);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
}

function field(type, placeholder) {
    const node = el('input', 'text_pole');
    node.type = type;
    node.placeholder = placeholder;
    node.autocomplete = 'off';
    return node;
}

function highlight(text, query) {
    const frag = document.createDocumentFragment();
    const q = query.trim().toLowerCase();
    if (!q) { frag.append(text); return frag; }
    const lower = text.toLowerCase();
    let at = 0;
    for (let hit = lower.indexOf(q); hit >= 0; hit = lower.indexOf(q, at)) {
        frag.append(text.slice(at, hit));
        frag.append(el('mark', 'qcn-mark', text.slice(hit, hit + q.length)));
        at = hit + q.length;
    }
    frag.append(text.slice(at));
    return frag;
}

/* ---------- state ---------- */
const view = {
    tab: 'messages',
    msg: { q: '', who: 'all', page: 0 }, // page 0 means "the last page"
    chats: { avatar: null, q: '', tag: '', picker: false, pickerQ: '', editing: null, busy: false },
};
let panel, content, listEl, pagerEl, tagsEl, statusEl, pickerEl, charButton;
let loadToken = 0;

/* ---------- Messages tab ---------- */
function messageItems() {
    return (ctx().chat ?? []).map((m, id) => ({ id, name: m.name ?? '', user: Boolean(m.is_user), hidden: Boolean(m.is_system), text: plain(m.mes) }));
}

function moreButton() {
    return document.querySelector('#show_more_messages');
}

async function jumpTo(id) {
    const find = () => document.querySelector(`#chat .mes[mesid="${id}"]`);
    let loaded = 0;
    while (!find() && moreButton() && loaded < 300) {
        moreButton().click();
        loaded++;
        await sleep(120);
    }
    const target = find();
    if (!target) return notify('warning', `Message #${id} could not be loaded.`);
    closePanel();
    target.scrollIntoView({ block: 'center', behavior: loaded ? 'auto' : 'smooth' });
    target.classList.add('qcn-flash');
    setTimeout(() => target.classList.remove('qcn-flash'), 1800);
}

function filteredMessages() {
    const { q, who } = view.msg;
    const needle = q.trim().toLowerCase();
    return messageItems().filter((m) => {
        if (who === 'user' && !m.user) return false;
        if (who === 'char' && m.user) return false;
        return !needle || m.text.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle);
    });
}

function renderMessages() {
    if (!listEl) return;
    const size = getSettings().pageSize;
    const items = filteredMessages();
    const pages = Math.max(1, Math.ceil(items.length / size));
    const page = view.msg.page === 0 ? pages : Math.min(Math.max(1, view.msg.page), pages);
    view.msg.page = page === pages && view.msg.page === 0 ? 0 : page;

    listEl.replaceChildren();
    if (!items.length) listEl.append(el('div', 'qcn-empty', ctx().chat?.length ? 'No messages match.' : 'This chat has no messages yet.'));
    for (const m of items.slice((page - 1) * size, page * size)) {
        const row = el('div', 'qcn-msg' + (m.hidden ? ' qcn-hidden' : ''));
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        const head = el('div', 'qcn-msg-head');
        head.append(el('span', 'qcn-id', `#${m.id}`), el('i', `fa-solid ${m.user ? 'fa-user' : 'fa-masks-theater'}`), el('span', 'qcn-who', m.name || (m.user ? 'You' : 'Character')));
        if (m.hidden) head.append(el('i', 'fa-solid fa-ghost qcn-ghost'));
        const text = el('div', 'qcn-msg-text');
        text.append(highlight(m.text.slice(0, 220) + (m.text.length > 220 ? '…' : ''), view.msg.q));
        row.append(head, text);
        row.addEventListener('click', () => jumpTo(m.id));
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter') jumpTo(m.id); });
        listEl.append(row);
    }

    pagerEl.replaceChildren();
    const go = (target) => { view.msg.page = target; renderMessages(); content.scrollTo({ top: 0 }); };
    const first = button('', 'qcn-pg fa-solid fa-angles-left', () => go(1));
    const prev = button('', 'qcn-pg fa-solid fa-angle-left', () => go(page - 1));
    const next = button('', 'qcn-pg fa-solid fa-angle-right', () => go(page + 1));
    const last = button('', 'qcn-pg fa-solid fa-angles-right', () => go(0));
    first.disabled = prev.disabled = page <= 1;
    next.disabled = last.disabled = page >= pages;
    pagerEl.append(first, prev, el('span', 'qcn-pg-label', `${page} / ${pages} · ${items.length}`), next, last);
}

function buildMessagesTab() {
    const bar = el('div', 'qcn-toolbar');

    const search = field('search', 'Search messages...');
    search.value = view.msg.q;
    search.addEventListener('input', () => {
        view.msg.q = search.value;
        view.msg.page = search.value.trim() ? 1 : 0;
        renderMessages();
    });

    const chips = el('div', 'qcn-chips');
    for (const [id, label] of [['all', 'All'], ['user', 'You'], ['char', 'Character']]) {
        const chip = button(label, 'qcn-chip', () => {
            view.msg.who = id;
            view.msg.page = view.msg.q.trim() ? 1 : 0;
            for (const node of chips.children) node.setAttribute('aria-pressed', String(node === chip));
            renderMessages();
        });
        chip.setAttribute('aria-pressed', String(view.msg.who === id));
        chips.append(chip);
    }

    const goBox = field('number', 'Go to #');
    goBox.min = '0';
    goBox.classList.add('qcn-go');
    const doGo = () => {
        const id = Number(goBox.value);
        const total = ctx().chat?.length ?? 0;
        if (!Number.isInteger(id) || id < 0 || id >= total) return notify('info', `Pick a number from 0 to ${Math.max(0, total - 1)}.`);
        jumpTo(id);
    };
    goBox.addEventListener('keydown', (e) => { if (e.key === 'Enter') doGo(); });

    const sizeSelect = el('select', 'text_pole qcn-size');
    for (const n of [10, 20, 50]) sizeSelect.append(new Option(`${n} / page`, String(n)));
    sizeSelect.value = String(getSettings().pageSize);
    sizeSelect.addEventListener('change', () => {
        getSettings().pageSize = Number(sizeSelect.value);
        save();
        view.msg.page = view.msg.q.trim() ? 1 : 0;
        renderMessages();
    });

    const row = el('div', 'qcn-row');
    row.append(goBox, button('Go', 'qcn-small', doGo), sizeSelect);
    bar.append(search, chips, row);

    listEl = el('div', 'qcn-list');
    pagerEl = el('div', 'qcn-pager');
    content.append(bar, listEl, pagerEl);
    renderMessages();
}

/* ---------- Chats tab ---------- */
function targetCharacter() {
    const list = characters();
    return list.find((c) => c.avatar === view.chats.avatar) ?? currentCharacter() ?? null;
}

function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
}

async function loadChats(force = false) {
    const char = targetCharacter();
    const token = ++loadToken;
    if (!char) {
        listEl.replaceChildren(el('div', 'qcn-empty', 'Pick a character to see its chats.'));
        return;
    }
    view.chats.avatar = char.avatar;
    charButton.textContent = char.name;
    listEl.replaceChildren(el('div', 'qcn-empty', 'Loading chats…'));
    try {
        await fetchChats(char, force);
    } catch (error) {
        if (token !== loadToken) return;
        console.error('[Chat Navigator]', error);
        listEl.replaceChildren(el('div', 'qcn-empty', 'Could not load the chats of this character.'));
        return;
    }
    if (token !== loadToken) return;
    renderTagChips();
    renderChats();
}

function visibleChats() {
    const char = targetCharacter();
    if (!char) return [];
    const q = view.chats.q.trim().toLowerCase();
    const tag = view.chats.tag;
    return (chatCache.get(char.avatar) ?? []).filter((item) => {
        const tags = tagsOf(keyOf(char, item.file));
        if (tag === '__none__' && tags.length) return false;
        if (tag && tag !== '__none__' && !tags.includes(tag)) return false;
        if (!q) return true;
        const intro = introLabel(getSettings().intro[keyOf(char, item.file)]);
        return [item.file, item.preview, intro, ...tags].join('\n').toLowerCase().includes(q);
    });
}

function renderTagChips() {
    if (!tagsEl) return;
    const char = targetCharacter();
    tagsEl.replaceChildren();
    if (!char) return;
    const present = new Set();
    for (const item of chatCache.get(char.avatar) ?? []) tagsOf(keyOf(char, item.file)).forEach((t) => present.add(t));
    const entries = [['', 'All'], ...[...present].sort((a, b) => a.localeCompare(b)).map((t) => [t, t]), ['__none__', 'Untagged']];
    for (const [value, label] of entries) {
        const chip = button(label, 'qcn-chip', () => {
            view.chats.tag = value;
            for (const node of tagsEl.children) node.setAttribute('aria-pressed', String(node === chip));
            renderChats();
        });
        chip.setAttribute('aria-pressed', String(view.chats.tag === value));
        tagsEl.append(chip);
    }
}

function editBox(char, item, key) {
    const box = el('div', 'qcn-edit');

    const tagField = field('text', 'Add tags, separated by commas');
    tagField.setAttribute('list', 'qcn_tag_list');
    const add = () => {
        if (!tagField.value.trim()) return;
        addTags(key, tagField.value);
        view.chats.editing = key;
        renderTagChips();
        renderChats();
    };
    tagField.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    const tagRow = el('div', 'qcn-row');
    tagRow.append(tagField, button('Add', 'qcn-small', add));

    const select = el('select', 'text_pole');
    select.append(new Option('Greeting: not set', ''), new Option('No greeting', '-1'), new Option('Main greeting', '0'));
    for (let n = 1; n <= MAX_ALT_GREETINGS; n++) select.append(new Option(`Alt greeting #${n}`, String(n)));
    const known = getSettings().intro[key];
    select.value = known === undefined ? '' : String(known);
    select.addEventListener('change', () => {
        const s = getSettings();
        if (select.value === '') delete s.intro[key];
        else s.intro[key] = Number(select.value);
        save();
        renderChats();
    });
    const detect = button('Detect', 'qcn-small', async () => {
        detect.disabled = true;
        try {
            const n = await detectIntro(char, item.file);
            getSettings().intro[key] = n;
            save();
            view.chats.editing = key;
            renderChats();
        } catch (error) {
            console.error('[Chat Navigator]', error);
            notify('error', 'Could not read this chat.');
            detect.disabled = false;
        }
    });
    const introRow = el('div', 'qcn-row');
    introRow.append(select, detect);

    box.append(tagRow, introRow);
    return box;
}

function chatCard(char, item) {
    const key = keyOf(char, item.file);
    const s = getSettings();
    const current = isCurrentChat(char, item.file);
    const editing = view.chats.editing === key;

    const card = el('div', 'qcn-card' + (current ? ' qcn-current' : ''));
    const title = el('div', 'qcn-card-title');
    title.append(highlight(item.file, view.chats.q));
    if (current) title.append(el('span', 'qcn-badge', 'Open now'));
    card.append(title);

    const meta = [item.date, item.size, item.count != null ? `${item.count} msgs` : ''].filter(Boolean).join(' · ');
    card.append(el('div', 'qcn-meta', meta));
    if (item.preview) card.append(el('div', 'qcn-preview', item.preview));

    const chips = el('div', 'qcn-taglist');
    const intro = introLabel(s.intro[key]);
    if (intro) chips.append(el('span', 'qcn-tag qcn-intro', intro));
    for (const tag of tagsOf(key)) {
        const chip = el('span', 'qcn-tag', tag);
        if (editing) {
            const x = el('i', 'fa-solid fa-xmark qcn-x');
            x.addEventListener('click', () => { removeTag(key, tag); renderTagChips(); renderChats(); });
            chip.append(x);
        }
        chips.append(chip);
    }
    if (chips.children.length) card.append(chips);

    const actions = el('div', 'qcn-actions');
    const open = button('Open', 'qcn-primary', async () => {
        try {
            await openChat(char, item.file);
            closePanel();
        } catch (error) {
            console.error('[Chat Navigator]', error);
            notify('error', error?.message || 'Could not open the chat.');
        }
    });
    open.disabled = current;
    const edit = button(editing ? 'Done' : 'Tags', 'qcn-secondary', () => { view.chats.editing = editing ? null : key; renderChats(); });
    const del = button('', 'qcn-secondary qcn-del fa-solid fa-trash-can', async () => {
        try {
            await deleteChat(char, item.file);
            await loadChats(true); // re-read the list from disk
        } catch (error) {
            console.error('[Chat Navigator]', error);
            notify('error', error?.message || 'Could not delete the chat.');
        }
    });
    del.title = current ? 'The chat that is open cannot be deleted here' : 'Delete chat';
    del.disabled = current;
    const ren = button('', 'qcn-secondary fa-solid fa-pen', async () => {
        try {
            if (await renameChat(char, item.file)) await loadChats(true);
        } catch (error) {
            console.error('[Chat Navigator]', error);
            notify('error', error?.message || 'Could not rename the chat. The name may already exist.');
        }
    });
    ren.title = current ? 'The chat that is open cannot be renamed here' : 'Rename chat';
    ren.disabled = current;
    actions.append(open, edit, ren, del);
    card.append(actions);

    if (editing) card.append(editBox(char, item, key));
    return card;
}

function renderChats() {
    if (!listEl) return;
    const char = targetCharacter();
    const items = visibleChats();
    listEl.replaceChildren();
    if (!char) return;
    const total = (chatCache.get(char.avatar) ?? []).length;
    setStatus(`${items.length} of ${total} chats`);
    if (!items.length) listEl.append(el('div', 'qcn-empty', total ? 'No chats match.' : 'This character has no chats yet.'));
    for (const item of items) listEl.append(chatCard(char, item));
}

async function detectAll() {
    const char = targetCharacter();
    if (!char) return;
    const todo = visibleChats().filter((item) => getSettings().intro[keyOf(char, item.file)] === undefined).slice(0, 30);
    if (!todo.length) return notify('info', 'Every chat in this list already has a greeting note.');
    let done = 0;
    for (const item of todo) {
        setStatus(`Reading chats… ${done + 1} / ${todo.length}`);
        try {
            getSettings().intro[keyOf(char, item.file)] = await detectIntro(char, item.file);
        } catch (error) {
            console.warn('[Chat Navigator] could not read', item.file, error);
        }
        done++;
    }
    save();
    renderChats();
}

function renderPicker() {
    pickerEl.replaceChildren();
    pickerEl.hidden = !view.chats.picker;
    if (pickerEl.hidden) return;
    const search = field('search', 'Find a character...');
    search.value = view.chats.pickerQ;
    const results = el('div', 'qcn-picker-list');
    const fill = () => {
        results.replaceChildren();
        const q = search.value.trim().toLowerCase();
        const matches = characters().filter((c) => !q || String(c.name).toLowerCase().includes(q)).slice(0, 40);
        if (!matches.length) results.append(el('div', 'qcn-empty', 'No character found.'));
        for (const c of matches) {
            const item = button(c.name, 'qcn-picker-item', () => {
                view.chats.avatar = c.avatar;
                view.chats.picker = false;
                view.chats.tag = '';
                view.chats.editing = null;
                renderPicker();
                loadChats();
            });
            results.append(item);
        }
    };
    search.addEventListener('input', () => { view.chats.pickerQ = search.value; fill(); });
    pickerEl.append(search, results);
    fill();
}

function buildChatsTab() {
    const bar = el('div', 'qcn-toolbar');

    const top = el('div', 'qcn-row');
    charButton = button('Character', 'qcn-charbtn', () => {
        view.chats.picker = !view.chats.picker;
        renderPicker();
    });
    top.append(charButton, button('', 'qcn-small fa-solid fa-rotate', () => loadChats(true)));
    pickerEl = el('div', 'qcn-picker');
    pickerEl.hidden = true;

    const search = field('search', 'Search chats or tags...');
    search.value = view.chats.q;
    search.addEventListener('input', () => { view.chats.q = search.value; renderChats(); });

    tagsEl = el('div', 'qcn-chips');

    const tools = el('div', 'qcn-row qcn-tools');
    const picker = el('input');
    picker.type = 'file';
    picker.accept = '.jsonl,.json';
    picker.multiple = true;
    picker.hidden = true;
    picker.addEventListener('change', async () => {
        const char = targetCharacter();
        const files = [...picker.files];
        picker.value = '';
        if (!char || !files.length) return;
        setStatus(`Importing ${files.length} file${files.length > 1 ? 's' : ''}…`);
        const { ok, failed } = await importChats(char, files);
        if (ok) notify('success', `Imported ${ok} chat${ok > 1 ? 's' : ''} into ${char.name}.`);
        if (failed.length) notify('error', `Could not import: ${failed.join(', ')}`);
        await loadChats(true);
    });
    tools.append(button('Detect greetings', 'qcn-small', detectAll), button('Import chat', 'qcn-small', () => picker.click()), picker);
    const cur = currentCharacter();
    if (cur && (!view.chats.avatar || view.chats.avatar === cur.avatar)) {
        tools.append(
            button('New chat', 'qcn-small', () => { closePanel(); document.getElementById('option_start_new_chat')?.click(); }),
            button('Chat files', 'qcn-small', () => { closePanel(); document.getElementById('option_select_chat')?.click(); }),
        );
    }
    statusEl = el('div', 'qcn-status');

    const datalist = el('datalist');
    datalist.id = 'qcn_tag_list';
    for (const tag of allTags()) datalist.append(new Option(tag));

    bar.append(top, pickerEl, search, tagsEl, tools, statusEl, datalist);
    listEl = el('div', 'qcn-list');
    pagerEl = null;
    content.append(bar, listEl);
    loadChats();
}

/* ---------- panel ---------- */
function renderTab() {
    content.replaceChildren();
    listEl = pagerEl = tagsEl = statusEl = pickerEl = charButton = null;
    for (const node of panel.querySelectorAll('.qcn-tab')) node.setAttribute('aria-pressed', String(node.dataset.tab === view.tab));
    if (view.tab === 'messages') buildMessagesTab();
    else buildChatsTab();
    place();
}

function place() {
    const form = document.querySelector('#send_form');
    if (!form || !panel) return;
    const top = form.getBoundingClientRect().top;
    panel.style.bottom = `${Math.max(0, innerHeight - top) + 6}px`;
    panel.style.maxHeight = `${Math.max(240, top - 16)}px`;
}

function buildPanel() {
    panel = el('div', 'qcn-panel');
    panel.id = 'qcn_panel';
    panel.hidden = true;

    const header = el('div', 'qcn-header');
    const tabs = el('div', 'qcn-tabs');
    for (const [id, label] of [['messages', 'Messages'], ['chats', 'Chats']]) {
        const tab = button(label, 'qcn-tab', () => { view.tab = id; renderTab(); });
        tab.dataset.tab = id;
        tabs.append(tab);
    }
    const close = button('', 'qcn-close fa-solid fa-xmark', closePanel);
    close.title = 'Close';
    header.append(tabs, close);

    content = el('div', 'qcn-content');
    panel.append(header, content);
    document.body.append(panel);

    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) closePanel(); });
    document.addEventListener('mousedown', (e) => {
        if (!panel.hidden && !panel.contains(e.target) && !e.target.closest?.('.qcn-ui, .qol-hub-ui')) closePanel();
    });
    window.addEventListener('resize', () => { if (!panel.hidden) place(); });
}

function openPanel() {
    panel.hidden = false;
    view.msg.page = view.msg.q.trim() ? view.msg.page : 0; // newest messages first
    view.chats.avatar = currentCharacter()?.avatar ?? view.chats.avatar;
    view.chats.picker = false;
    renderTab();
}

function closePanel() {
    panel.hidden = true;
}

/* ---------- public ---------- */
let timer = null;

function refreshMessages() {
    if (!panel || panel.hidden || view.tab !== 'messages') return;
    if (panel.contains(document.activeElement) && document.activeElement.matches('input, select')) return;
    renderMessages();
}

export function init() {
    if (document.querySelector('#qcn_panel')) return;
    getSettings();
    buildPanel();
    import('/script.js').then((m) => { scriptModule = m; }).catch((error) => console.warn('[Chat Navigator] could not load script.js', error));

    const { eventSource, eventTypes } = ctx();
    const later = () => { clearTimeout(timer); timer = setTimeout(refreshMessages, 300); };
    for (const name of ['MESSAGE_RECEIVED', 'MESSAGE_SENT', 'MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_SWIPED', 'CHAT_CHANGED']) {
        if (eventTypes[name]) eventSource.on(eventTypes[name], later);
    }
    eventSource.on(eventTypes.CHAT_CHANGED, () => chatCache.clear());
}

export const isOpen = () => Boolean(panel) && !panel.hidden;
export const close = () => { if (panel) closePanel(); };
export const toggle = () => { if (panel) (panel.hidden ? openPanel() : closePanel()); };
