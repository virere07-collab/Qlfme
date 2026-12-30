/**
 * Context Indicator for SillyTavern (Chat Completion).
 * A small floating bubble shows how full the context is: green is fine, yellow is getting full, red is almost full.
 * Tap it to see where the tokens go: preset, persona, character sheet, each lorebook, chat history, and so on.
 * Drag it anywhere. The size and the colour limits are adjustable in the panel.
 *
 * Numbers come from SillyTavern's own prompt manager. With "Live update" on (default), the prompt is built
 * again in the background whenever something changes (a new message, the preset, the persona, a lorebook...),
 * using the same dry run the Prompt Manager uses, so the percentage is right without sending anything.
 * A dry run builds the prompt but never sends it to the AI.
 */
import { promptManager } from '/scripts/openai.js';
import { control } from './shared.js';

const MODULE = 'context_indicator';
const DEFAULTS = Object.freeze({ size: 40, warn: 75, danger: 90, pos: null, live: true, opacity: 100 });
const REFRESH_EVENTS = ['CHAT_COMPLETION_PROMPT_READY', 'GENERATION_ENDED', 'MESSAGE_RECEIVED', 'CHAT_CHANGED', 'SETTINGS_UPDATED', 'OAI_PRESET_CHANGED_AFTER'];
// Things that change what the next prompt will contain. Each one schedules a background measurement.
const LIVE_EVENTS = ['CHAT_CHANGED', 'MESSAGE_RECEIVED', 'MESSAGE_DELETED', 'MESSAGE_EDITED', 'MESSAGE_SWIPED', 'MESSAGE_UPDATED', 'CHARACTER_EDITED',
    'PERSONA_CHANGED', 'WORLDINFO_UPDATED', 'WORLDINFO_SETTINGS_UPDATED', 'OAI_PRESET_CHANGED_AFTER', 'SETTINGS_UPDATED', 'GROUP_UPDATED'];

// Prompt-manager entries that have a fixed home. Everything else is a preset prompt and is listed by its own name.
const SECTIONS = [
    ['preset', 'Preset'],
    ['persona', 'Persona'],
    ['character', 'Character sheet'],
    ['lorebook', 'Lorebook'],
    ['chat', 'Chat history'],
    ['extensions', 'Summary & extensions'],
];
const KNOWN = {
    chatHistory: ['chat', 'Chat history'],
    worldInfoBefore: ['lorebook'],
    worldInfoAfter: ['lorebook'],
    personaDescription: ['persona', 'Persona'],
    charDescription: ['character', 'Description'],
    charPersonality: ['character', 'Personality'],
    scenario: ['character', 'Scenario'],
    dialogueExamples: ['character', 'Examples'],
    summary: ['extensions', 'Summary'],
    authorsNote: ['extensions', "Author's note"],
    vectorsMemory: ['extensions', 'Vector memory'],
    vectorsDataBank: ['extensions', 'Data bank'],
    smartContext: ['extensions', 'Smart context'],
};
// Presets often paste the character and persona in with macros. Those parts are taken out of the prompt that holds them.
const MACROS = [
    { re: /\{\{\s*persona\s*\}\}/gi, section: 'persona', label: 'Persona', field: 'persona' },
    { re: /\{\{\s*description\s*\}\}/gi, section: 'character', label: 'Description', field: 'description' },
    { re: /\{\{\s*personality\s*\}\}/gi, section: 'character', label: 'Personality', field: 'personality' },
    { re: /\{\{\s*scenario\s*\}\}/gi, section: 'character', label: 'Scenario', field: 'scenario' },
    { re: /\{\{\s*mesExamples\s*\}\}/gi, section: 'character', label: 'Examples', field: 'mesExamples' },
];
const COLORS = { ok: '#4caf7a', warn: '#e0b341', danger: '#d9534f', idle: '#8a8f98' };

const ctx = () => SillyTavern.getContext();
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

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

/* ---------- measuring ---------- */
let measuredAt = 0;
let activeBooks = new Map(); // lorebook name -> tokens of the entries that fired in the last prompt
let activeEntries = new Map(); // lorebook name -> [{ label, tokens }] for each entry that fired
const tokenCache = new Map();

async function countTokens(text) {
    const value = String(text ?? '');
    if (!value) return 0;
    if (!tokenCache.has(value)) {
        const generate = ctx().getTokenCountAsync;
        tokenCache.set(value, typeof generate === 'function' ? Promise.resolve(generate(value)).catch(() => 0) : Promise.resolve(0));
    }
    return Number(await tokenCache.get(value)) || 0;
}

// What to call an entry: its title (memo), else its first keys, else its number.
function entryLabel(entry) {
    const title = String(entry?.comment ?? '').trim();
    if (title) return title;
    const keys = (Array.isArray(entry?.key) ? entry.key : []).map((k) => String(k).trim()).filter(Boolean);
    if (keys.length) return keys.slice(0, 3).join(', ');
    return `Entry ${entry?.uid ?? '?'}`;
}

async function onLorebookActivated(entries) {
    try {
        const books = new Map();
        const detail = new Map();
        for (const entry of Array.isArray(entries) ? entries : []) {
            const name = String(entry?.world ?? 'Lorebook');
            const tokens = await countTokens(entry?.content);
            books.set(name, (books.get(name) ?? 0) + tokens);
            const list = detail.get(name) ?? [];
            list.push({ label: entryLabel(entry), tokens });
            detail.set(name, list);
        }
        activeBooks = books;
        activeEntries = detail;
        scheduleRefresh();
    } catch (error) {
        console.warn('[Context Indicator] could not read the lorebook entries', error);
    }
}

const promptName = (id) => promptManager?.getPromptById?.(id)?.name || id;

// Which role each lorebook plays for this chat: the character's primary book, its additional books, the chat book, or a global one.
let worldMod = null;
async function loadWorldMod() {
    if (worldMod === null) {
        try { worldMod = await import('/scripts/world-info.js'); } catch { worldMod = false; }
    }
    return worldMod;
}
async function bookRoles() {
    const roles = new Map();
    try {
        const c = ctx();
        const mod = await loadWorldMod();
        const ch = c.characters?.[c.characterId];
        const primary = ch?.data?.extensions?.world;
        if (primary) roles.set(String(primary), 'primary');
        const avatar = String(ch?.avatar ?? '');
        const names = [avatar, avatar.replace(/\.[^/.]+$/, '')];
        const entry = (mod?.world_info?.charLore ?? []).find((x) => names.includes(String(x?.name)));
        for (const n of entry?.extraBooks ?? []) if (!roles.has(String(n))) roles.set(String(n), 'additional');
        const chatBook = c.chatMetadata?.world_info;
        if (chatBook && !roles.has(String(chatBook))) roles.set(String(chatBook), 'chat');
        for (const n of mod?.selected_world_info ?? []) if (!roles.has(String(n))) roles.set(String(n), 'global');
    } catch (error) {
        console.debug('[Context Indicator] could not read lorebook roles', error);
    }
    return roles;
}
const ROLE_LABEL = { primary: 'primary', additional: 'additional', chat: 'chat', global: 'global' };
function roleBadge(role, silent) {
    if (!role) return null;
    return el('span', 'qci-role', ` ${ROLE_LABEL[role]}${silent ? ' · nothing fired' : ''}`);
}

async function measure() {
    const c = ctx();
    if (c.mainApi !== 'openai') return { supported: false };

    const live = c.chatCompletionSettings ?? {};
    const max = Number(live.openai_max_context) || 0;
    const reserve = Number(live.openai_max_tokens) || 0;
    const counts = promptManager?.tokenHandler?.getCounts?.() ?? {};
    const card = c.getCharacterCardFields?.() ?? {};

    const sections = new Map(SECTIONS.map(([key, label]) => [key, { key, label, total: 0, rows: new Map() }]));
    const add = (key, label, tokens, approx = false, children = null, source = '') => {
        if (!(tokens > 0)) return;
        const section = sections.get(key);
        const row = section.rows.get(label) ?? { label, tokens: 0, approx: false, sources: [] };
        row.tokens += tokens;
        row.approx ||= approx;
        if (source) row.sources.push({ label: source, tokens, approx });
        if (children?.length) row.children = children;
        section.rows.set(label, row);
        section.total += tokens;
    };

    let used = 0;
    let lorebook = 0;
    const raw = [];
    for (const [id, value] of Object.entries(counts)) {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) continue;
        used += n;
        raw.push([id, promptName(id), n]);

        const known = KNOWN[id];
        if (known?.[0] === 'lorebook') { lorebook += n; continue; }
        if (known) { add(known[0], known[1], n, false, null, promptName(id)); continue; }

        // A preset prompt. Take out what its character and persona macros expand to.
        let remaining = n;
        const template = String(promptManager?.getPromptById?.(id)?.content ?? '');
        for (const macro of MACROS) {
            const hits = (template.match(macro.re) ?? []).length;
            if (!hits) continue;
            const take = Math.min(remaining, hits * await countTokens(card[macro.field]));
            if (take > 0) { add(macro.section, macro.label, take, true, null, `${promptName(id)} (${macro.label.toLowerCase()} macro${hits > 1 ? ` ×${hits}` : ''})`); remaining -= take; }
        }
        add('preset', promptName(id), remaining);
    }

    // Lorebook: split by book. Each book is tagged primary / additional / chat / global.
    const roles = await bookRoles();
    const estimated = [...activeBooks.values()].reduce((sum, v) => sum + v, 0);
    let primaryName = '';
    let primaryTokens = 0;
    if (lorebook > 0) {
        const remainder = lorebook - estimated;
        // If SillyTavern did not report some of the text (a book that never showed up), do not hide it by scaling: show it as its own row.
        const gap = estimated > 0 && remainder > Math.max(150, lorebook * 0.1);
        const share = estimated > 0 && !gap ? lorebook / estimated : 1;
        for (const [name, tokens] of activeBooks) {
            const entries = (activeEntries.get(name) ?? []).map((e) => ({ label: e.label, tokens: e.tokens * share })).filter((e) => e.tokens > 0).sort((a, b) => b.tokens - a.tokens);
            add('lorebook', name, tokens * share, true, entries);
            const row = sections.get('lorebook').rows.get(name);
            if (row) row.role = roles.get(name);
            if (roles.get(name) === 'primary') { primaryName = name; primaryTokens = tokens * share; }
        }
        if (estimated <= 0) add('lorebook', 'Lorebook', lorebook);
        else if (gap) add('lorebook', 'Not itemised', remainder, true);
        // Character books that put nothing in the prompt this time.
        for (const [name, role] of roles) {
            if ((role !== 'primary' && role !== 'additional') || activeBooks.has(name)) continue;
            const section = sections.get('lorebook');
            if (!section.rows.has(name)) section.rows.set(name, { label: name, tokens: 0, approx: false, sources: [], role, silent: true });
            if (role === 'primary' && !primaryName) primaryName = name;
        }
        sections.get('lorebook').note = gap ? `About ${fmt(remainder)} tokens of lorebook text are in the prompt but SillyTavern did not say which entries they are. That is usually a book whose entries were not reported.` : '';
    }
    const primaryNote = primaryName ? `This character's primary lorebook "${primaryName}" is counted under Lorebook${primaryTokens ? ` (about ${fmt(primaryTokens)} tokens)` : ' (nothing from it is in the prompt right now)'}, not here.` : '';

    // The same text can reach the prompt more than once (the character block AND a preset prompt with {{description}}).
    // Say so, and show where each copy comes from.
    const fields = { Description: 'description', Personality: 'personality', Scenario: 'scenario', Examples: 'mesExamples', Persona: 'persona' };
    const cardOnce = (await countTokens(card.description)) + (await countTokens(card.personality)) + (await countTokens(card.scenario));
    for (const section of sections.values()) {
        const notes = [];
        for (const row of section.rows.values()) {
            if (row.sources.length < 2) continue;
            row.children = [...row.sources].sort((a, b) => b.tokens - a.tokens);
            row.countLabel = `×${row.sources.length}`;
            row.dup = true;
            const once = fields[row.label] ? await countTokens(card[fields[row.label]]) : 0;
            notes.push(`${row.label} is in the prompt ${row.sources.length} times (${row.sources.map((x) => x.label).join(' + ')}).${once > 0 ? ` One copy is about ${fmt(once)} tokens, so the repeat costs about ${fmt(once * (row.sources.length - 1))} extra.` : ''}`);
        }
        if (section.key === 'character' && cardOnce > 0) notes.push(`On the card, description + personality + scenario is about ${fmt(cardOnce)} tokens.`);
        if (section.key === 'character' && primaryNote) notes.push(primaryNote);
        if (section.key === 'lorebook' && section.note) notes.push(section.note);
        section.note = notes.join(' ');
        section.copies = Math.max(0, ...[...section.rows.values()].filter((r) => r.dup).map((r) => r.sources.length));
        section.warn = section.copies > 1;
    }

    if (used > 0) measuredAt = Date.now();
    const list = [...sections.values()].filter((s) => s.total > 0).map((s) => ({ ...s, rows: [...s.rows.values()].sort((a, b) => b.tokens - a.tokens) }));
    return { supported: true, max, reserve, used, sections: list, raw: raw.sort((a, b) => b[2] - a[2]) };
}

function level(percent) {
    const s = getSettings();
    if (percent >= s.danger) return 'danger';
    if (percent >= s.warn) return 'warn';
    return 'ok';
}

/* ---------- bubble ---------- */
let bubble, textNode, panel;
let lastData = { supported: false };
let showRaw = false;
let refreshTicket = 0;
const openSections = new Set(['lorebook']);
const openBooks = new Set(); // lorebooks whose entries are showing
const warnedOnce = new Set(); // a repeated block opens by itself the first time, then stays as you leave it

function sizePx() {
    return clamp(Number(getSettings().size) || DEFAULTS.size, 28, 72);
}

function placeBubble(left, top) {
    const size = sizePx();
    bubble.style.left = `${clamp(left, 4, Math.max(4, innerWidth - size - 4))}px`;
    bubble.style.top = `${clamp(top, 4, Math.max(4, innerHeight - size - 4))}px`;
}

function applyPosition() {
    const size = sizePx();
    const pos = getSettings().pos ?? { x: 0.88, y: 0.2 };
    placeBubble(pos.x * (innerWidth - size), pos.y * (innerHeight - size));
}

function savePosition() {
    const size = sizePx();
    const room = (total) => Math.max(1, total - size);
    getSettings().pos = {
        x: clamp(bubble.offsetLeft / room(innerWidth), 0, 1),
        y: clamp(bubble.offsetTop / room(innerHeight), 0, 1),
    };
    save();
}

function enableDrag() {
    let start = null;
    bubble.addEventListener('pointerdown', (e) => {
        bubble.setPointerCapture(e.pointerId);
        start = { x: e.clientX, y: e.clientY, left: bubble.offsetLeft, top: bubble.offsetTop, moved: false };
    });
    bubble.addEventListener('pointermove', (e) => {
        if (!start) return;
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        if (!start.moved && Math.hypot(dx, dy) < 6) return;
        start.moved = true;
        placeBubble(start.left + dx, start.top + dy);
        if (isOpen()) placePanel();
    });
    bubble.addEventListener('pointerup', () => {
        if (!start) return;
        const moved = start.moved;
        start = null;
        if (moved) savePosition();
        else toggle();
    });
    bubble.addEventListener('pointercancel', () => { start = null; });
    bubble.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    });
}

function buildBubble() {
    bubble = el('div', 'qci-bubble');
    bubble.id = 'qci_bubble';
    bubble.tabIndex = 0;
    bubble.setAttribute('role', 'button');
    bubble.title = 'Context';
    textNode = el('span', 'qci-text', '--');
    bubble.append(textNode);
    document.body.append(bubble);
    enableDrag();
}

function updateBubble(data) {
    const size = sizePx();
    bubble.style.setProperty('--qci-size', `${size}px`);
    bubble.style.opacity = String(getSettings().opacity / 100);

    let percent = 0;
    let state = 'idle';
    let label = '--';
    if (data.supported && data.max > 0 && data.used > 0) {
        percent = (data.used / data.max) * 100;
        state = level(percent);
        label = `${Math.round(percent)}%`;
    }
    bubble.style.setProperty('--qci-p', String(clamp(percent, 0, 100)));
    bubble.style.setProperty('--qci-color', COLORS[state]);
    textNode.textContent = label;
    bubble.title = data.supported ? (data.used ? `Context ${label}` : 'Context: not measured yet') : 'Context indicator works with Chat Completion only';
}

/* ---------- panel ---------- */
const fmt = (n) => Math.round(n).toLocaleString();

function placePanel() {
    const rect = bubble.getBoundingClientRect();
    const width = Math.min(320, innerWidth - 16);
    panel.style.width = `${width}px`;
    panel.style.left = `${clamp(rect.left + rect.width / 2 - width / 2, 8, innerWidth - width - 8)}px`;

    const below = innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    if (below >= above) {
        panel.style.top = `${rect.bottom + 8}px`;
        panel.style.bottom = 'auto';
        panel.style.maxHeight = `${Math.max(160, below - 8)}px`;
    } else {
        panel.style.bottom = `${innerHeight - rect.top + 8}px`;
        panel.style.top = 'auto';
        panel.style.maxHeight = `${Math.max(160, above - 8)}px`;
    }
}

function barRow(label, tokens, max, extra = '', approx = false) {
    const percent = max > 0 ? (tokens / max) * 100 : 0;
    const row = el('div', 'qci-row');
    const head = el('div', 'qci-row-head');
    head.append(el('span', 'qci-row-label', label), el('span', 'qci-row-value', `${approx ? '≈' : ''}${fmt(tokens)} · ${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`));
    const track = el('div', 'qci-track');
    const fill = el('div', `qci-fill ${extra}`);
    fill.style.width = `${clamp(percent, 0, 100)}%`;
    track.append(fill);
    row.append(head, track);
    return row;
}

// A lorebook with its entries. Tap the book to show or hide the entries and what each one costs.
function bookBlock(book, max) {
    if (book.dup && !warnedOnce.has(`row:${book.label}`)) { warnedOnce.add(`row:${book.label}`); openBooks.add(book.label); }
    const block = el('div', 'qci-book');
    const head = barRow(book.label, book.tokens, max, 'qci-subfill', book.approx);
    const list = el('div', 'qci-sub qci-entries');
    for (const entry of book.children) {
        const row = barRow(entry.label, entry.tokens, max, 'qci-entryfill', entry.approx ?? true);
        row.querySelector('.qci-row-label').title = entry.label;
        list.append(row);
    }
    const set = (open) => {
        list.hidden = !open;
        head.classList.toggle('qci-open', open);
        if (open) openBooks.add(book.label); else openBooks.delete(book.label);
    };
    head.querySelector('.qci-row-label').prepend(el('i', 'fa-solid fa-chevron-right qci-chev'));
    head.querySelector('.qci-row-label').append(el('span', book.dup ? 'qci-count qci-dup' : 'qci-count', ` ${book.countLabel ?? book.children.length}`));
    const badge = roleBadge(book.role);
    if (badge) head.querySelector('.qci-row-label').append(badge);
    head.classList.add('qci-expandable');
    head.tabIndex = 0;
    head.setAttribute('role', 'button');
    head.addEventListener('click', () => set(list.hidden));
    head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); set(list.hidden); } });
    set(openBooks.has(book.label));
    block.append(head, list);
    return block;
}

// One block per source (preset, persona, character sheet, lorebook...). Tap it to see what is inside.
function sectionBlock(section, max) {
    const block = el('div', 'qci-section');
    const approx = section.rows.some((r) => r.approx);
    const head = barRow(section.label, section.total, max, '', approx);
    if (section.warn) head.querySelector('.qci-row-label').append(el('span', 'qci-dup', ` repeated ×${section.copies}`));
    block.append(head);

    const expandable = section.rows.length > 1 || section.rows[0]?.label !== section.label;
    if (!expandable) return block;

    if (section.warn && !warnedOnce.has(`section:${section.key}`)) { warnedOnce.add(`section:${section.key}`); openSections.add(section.key); }
    const sub = el('div', 'qci-sub');
    if (section.note) sub.append(el('p', section.warn ? 'qci-sectionnote qci-warn' : 'qci-sectionnote', section.note));
    for (const r of section.rows) {
        if (r.children?.length) { sub.append(bookBlock(r, max)); continue; }
        const row = barRow(r.label, r.tokens, max, 'qci-subfill', r.approx);
        const badge = roleBadge(r.role, r.silent);
        if (badge) row.querySelector('.qci-row-label').append(badge);
        sub.append(row);
    }
    const set = (open) => {
        sub.hidden = !open;
        head.classList.toggle('qci-open', open);
        if (open) openSections.add(section.key); else openSections.delete(section.key);
    };
    const chev = el('i', 'fa-solid fa-chevron-right qci-chev');
    head.querySelector('.qci-row-label').prepend(chev);
    head.classList.add('qci-expandable');
    head.tabIndex = 0;
    head.setAttribute('role', 'button');
    head.addEventListener('click', () => set(sub.hidden));
    head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); set(sub.hidden); } });
    set(openSections.has(section.key));
    block.append(sub);
    return block;
}

function numberField(label, value, min, max, onChange) {
    const wrap = el('label', 'qci-field');
    const input = el('input', 'text_pole');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.value = String(value);
    input.addEventListener('change', () => {
        const n = Number(input.value);
        if (Number.isFinite(n)) onChange(clamp(Math.round(n), min, max));
    });
    wrap.append(el('span', '', label), input);
    return wrap;
}

function renderPanel(data = lastData) {
    if (!panel) return;
    const scroll = panel.scrollTop;
    const s = getSettings();
    panel.replaceChildren();

    const header = el('div', 'qci-header');
    const close = el('button', 'menu_button qci-close fa-solid fa-xmark');
    close.type = 'button';
    close.title = 'Close';
    close.addEventListener('click', closePanel);
    header.append(el('b', '', 'Context'), close);
    panel.append(header);

    if (!data.supported) {
        panel.append(el('p', 'qci-note', 'The context indicator works with Chat Completion only.'));
    } else if (!data.used) {
        panel.append(el('p', 'qci-note', s.live && canDryRun() ? 'Nothing measured yet. Measuring now…' : 'Nothing measured yet. Send a message and this fills in.'));
    } else {
        const percent = data.max ? (data.used / data.max) * 100 : 0;
        const summary = el('div', 'qci-summary');
        summary.style.setProperty('--qci-color', COLORS[level(percent)]);
        summary.append(el('span', 'qci-big', `${Math.round(percent)}%`), el('span', 'qci-small', `${fmt(data.used)} of ${fmt(data.max)} tokens`));
        panel.append(summary);

        const list = el('div', 'qci-rows');
        for (const section of data.sections) list.append(sectionBlock(section, data.max));
        if (data.reserve > 0) list.append(barRow('Reply reserve', data.reserve, data.max, 'qci-reserve'));
        panel.append(list);

        const when = measuredAt ? new Date(measuredAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        const how = measuredKind === 'live' ? `Measured live${when ? ` at ${when}` : ''} (nothing was sent)` : `Measured from the last prompt that was sent${when ? ` at ${when}` : ''}`;
        panel.append(el('p', 'qci-note', `${how}. Percent is of your context size setting. ≈ means estimated from the text.`));

        const rawToggle = el('button', 'qci-link', showRaw ? 'Hide raw list' : 'Show raw list');
        rawToggle.type = 'button';
        rawToggle.addEventListener('click', () => { showRaw = !showRaw; renderPanel(lastData); });
        panel.append(rawToggle);
        if (showRaw) {
            const raw = el('div', 'qci-raw');
            for (const [id, name, tokens] of data.raw) raw.append(el('div', '', `${fmt(tokens)}  ${name}${name !== id ? ` (${id})` : ''}`));
            panel.append(raw);
        }
    }

    const settings = el('div', 'qci-settings');
    const size = el('input');
    size.type = 'range';
    size.min = '28';
    size.max = '72';
    size.step = '2';
    size.value = String(sizePx());
    const sizeLabel = el('label', 'qci-field');
    sizeLabel.append(el('span', '', 'Bubble size'), size);
    size.addEventListener('input', () => {
        s.size = Number(size.value);
        save();
        applyPosition();
        updateBubble(lastData);
        placePanel();
    });
    const liveLabel = el('label', 'qci-field qci-check');
    const live = el('input');
    live.type = 'checkbox';
    live.checked = Boolean(s.live);
    live.addEventListener('change', () => {
        s.live = live.checked;
        save();
        if (s.live) measureLive(true); else { liveProblem = ''; renderPanel(lastData); }
    });
    liveLabel.append(el('span', '', 'Live update (measure without sending)'), live);
    const nowBtn = el('button', 'menu_button qci-now', 'Measure now');
    nowBtn.type = 'button';
    nowBtn.addEventListener('click', () => measureLive(true));
    const fade = control('Bubble opacity', s.opacity, (v) => { s.opacity = v; save(); updateBubble(lastData); }, 15, 100);
    settings.append(
        fade,
        liveLabel,
        nowBtn,
        sizeLabel,
        numberField('Yellow from %', s.warn, 1, 99, (v) => { s.warn = Math.min(v, s.danger - 1); save(); refresh(); }),
        numberField('Red from %', s.danger, 2, 100, (v) => { s.danger = Math.max(v, s.warn + 1); save(); refresh(); }),
    );
    panel.append(settings);
    if (liveProblem && s.live) panel.append(el('p', 'qci-note', liveProblem));
    panel.scrollTop = scroll;
}

function buildPanel() {
    panel = el('div', 'qci-panel');
    panel.id = 'qci_panel';
    panel.hidden = true;
    document.body.append(panel);

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && isOpen()) closePanel();
    });
    document.addEventListener('mousedown', (e) => {
        if (isOpen() && !panel.contains(e.target) && !bubble.contains(e.target) && !e.target.closest?.('.qol-hub-ui')) closePanel();
    });
}

function openPanel() {
    renderPanel(lastData);
    panel.hidden = false;
    placePanel();
    refresh();
    measureLive(true);
}

function closePanel() {
    panel.hidden = true;
}

/* ---------- live measuring (dry run) ---------- */
let generating = false;
let measuredKind = 'sent'; // 'live' = built in the background, 'sent' = from a prompt that was really sent
let liveTimer = null;
let liveBusy = false;
let lastLiveAt = 0;
let liveProblem = '';

const canDryRun = () => ctx().mainApi === 'openai' && typeof promptManager?.tryGenerate === 'function' && ctx().groupId == null;
const generationRunning = () => {
    if (generating) return true;
    const stop = document.getElementById('mes_stop');
    return Boolean(stop && stop.offsetParent !== null); // SillyTavern's stop button is visible while it generates
};

// Builds the prompt the same way the Prompt Manager does, without sending it, then reads the numbers.
async function measureLive(force = false) {
    if (!force && !getSettings().live) return;
    if (liveBusy || (document.hidden && !force)) return;
    if (ctx().mainApi !== 'openai') return;
    if (!canDryRun()) {
        liveProblem = ctx().groupId != null ? 'Live update works in single chats. In a group chat it updates after each message.' : 'Live update is not available in this SillyTavern version. It updates after each message instead.';
        if (force) await refresh();
        return;
    }
    if (generationRunning()) return;
    if (!force && Date.now() - lastLiveAt < 1500) return;
    liveBusy = true;
    lastLiveAt = Date.now();
    try {
        await promptManager.tryGenerate();
        if (!promptManager.tokenHandler) throw new Error('no token counts after the dry run');
        measuredKind = 'live';
        liveProblem = '';
    } catch (error) {
        console.debug('[Context Indicator] live measure failed', error);
        liveProblem = 'Live update could not run just now. The number updates after each message instead.';
    } finally {
        liveBusy = false;
    }
    await refresh();
}

function scheduleLive() {
    if (!getSettings().live) return;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => measureLive(), 1200);
}

/* ---------- refresh ---------- */
let timer = null;

async function refresh() {
    const ticket = ++refreshTicket;
    const data = await measure();
    if (ticket !== refreshTicket) return;
    lastData = data;
    updateBubble(data);
    if (isOpen()) {
        // Do not rebuild the panel while a field in it is being edited.
        if (!panel.contains(document.activeElement)) renderPanel(data);
        placePanel();
    }
}

function scheduleRefresh() {
    clearTimeout(timer);
    timer = setTimeout(refresh, 300);
}

/* ---------- public ---------- */
export function init() {
    if (document.querySelector('#qci_bubble')) return;
    getSettings();
    buildBubble();
    buildPanel();
    applyPosition();
    refresh();

    const { eventSource, eventTypes } = ctx();
    for (const name of REFRESH_EVENTS) {
        if (eventTypes[name]) eventSource.on(eventTypes[name], scheduleRefresh);
    }
    if (eventTypes.WORLD_INFO_ACTIVATED) eventSource.on(eventTypes.WORLD_INFO_ACTIVATED, onLorebookActivated);

    // Live update: remember when a real generation runs, and measure in the background when something changes.
    if (eventTypes.GENERATION_STARTED) eventSource.on(eventTypes.GENERATION_STARTED, (type, params, dryRun) => { if (!dryRun) { generating = true; measuredKind = 'sent'; } });
    for (const name of ['GENERATION_ENDED', 'GENERATION_STOPPED']) {
        if (eventTypes[name]) eventSource.on(eventTypes[name], () => { generating = false; });
    }
    for (const name of LIVE_EVENTS) {
        if (eventTypes[name]) eventSource.on(eventTypes[name], scheduleLive);
    }
    // A new chat or character starts with a clean slate, so books from the previous chat do not linger.
    if (eventTypes.CHAT_CHANGED) eventSource.on(eventTypes.CHAT_CHANGED, () => { activeBooks = new Map(); activeEntries = new Map(); });
    $(document).on('change', '#world_info', scheduleLive);
    // Prompt Manager toggles, character lorebook pickers and the context sliders do not always fire an event.
    $(document).on('click change', '#completion_prompt_manager, #character_world, #extra_character_books, .chat_lorebook_button, #chat_lorebook_button', scheduleLive);
    $(document).on('change input', '#openai_max_context, #openai_max_tokens, #openai_max_context_counter, #openai_max_tokens_counter', () => { scheduleRefresh(); scheduleLive(); });
    window.addEventListener('qt:preset-changed', () => { scheduleRefresh(); scheduleLive(); });
    setTimeout(() => measureLive(), 4000);
    // Catches changes that fire no event, such as the context size slider.
    setInterval(() => { if (!document.hidden) refresh(); }, 3000);
    window.addEventListener('resize', () => { applyPosition(); if (isOpen()) placePanel(); });
}

export const isOpen = () => Boolean(panel) && !panel.hidden;
export const close = () => { if (panel) closePanel(); };
export const toggle = () => { if (panel) (panel.hidden ? openPanel() : closePanel()); };
