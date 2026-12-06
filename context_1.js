/**
 * Context Indicator for SillyTavern (Chat Completion).
 * A small floating bubble shows how full the context is: green is fine, yellow is getting full, red is almost full.
 * Tap it to see where the tokens go: preset, persona, character sheet, each lorebook, chat history, and so on.
 * Drag it anywhere. The size and the colour limits are adjustable in the panel.
 *
 * Numbers come from SillyTavern's own prompt manager, measured the last time a prompt was built.
 */
import { promptManager } from '/scripts/openai.js';

const MODULE = 'context_indicator';
const DEFAULTS = Object.freeze({ size: 40, warn: 75, danger: 90, pos: null });
const REFRESH_EVENTS = ['CHAT_COMPLETION_PROMPT_READY', 'GENERATION_ENDED', 'MESSAGE_RECEIVED', 'CHAT_CHANGED', 'SETTINGS_UPDATED', 'OAI_PRESET_CHANGED_AFTER'];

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

async function measure() {
    const c = ctx();
    if (c.mainApi !== 'openai') return { supported: false };

    const live = c.chatCompletionSettings ?? {};
    const max = Number(live.openai_max_context) || 0;
    const reserve = Number(live.openai_max_tokens) || 0;
    const counts = promptManager?.tokenHandler?.getCounts?.() ?? {};
    const card = c.getCharacterCardFields?.() ?? {};

    const sections = new Map(SECTIONS.map(([key, label]) => [key, { key, label, total: 0, rows: new Map() }]));
    const add = (key, label, tokens, approx = false, children = null) => {
        if (!(tokens > 0)) return;
        const section = sections.get(key);
        const row = section.rows.get(label) ?? { label, tokens: 0, approx: false };
        row.tokens += tokens;
        row.approx ||= approx;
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
        if (known) { add(known[0], known[1], n); continue; }

        // A preset prompt. Take out what its character and persona macros expand to.
        let remaining = n;
        const template = String(promptManager?.getPromptById?.(id)?.content ?? '');
        for (const macro of MACROS) {
            const hits = (template.match(macro.re) ?? []).length;
            if (!hits) continue;
            const take = Math.min(remaining, hits * await countTokens(card[macro.field]));
            if (take > 0) { add(macro.section, macro.label, take, true); remaining -= take; }
        }
        add('preset', promptName(id), remaining);
    }

    // Lorebook: split by book, in proportion to the entries that fired.
    const estimated = [...activeBooks.values()].reduce((sum, v) => sum + v, 0);
    if (lorebook > 0 && estimated > 0) {
        const share = lorebook / estimated;
        for (const [name, tokens] of activeBooks) {
            const entries = (activeEntries.get(name) ?? []).map((e) => ({ label: e.label, tokens: e.tokens * share })).filter((e) => e.tokens > 0).sort((a, b) => b.tokens - a.tokens);
            add('lorebook', name, tokens * share, true, entries);
        }
    } else {
        add('lorebook', 'Lorebook', lorebook);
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
    const block = el('div', 'qci-book');
    const head = barRow(book.label, book.tokens, max, 'qci-subfill', book.approx);
    const list = el('div', 'qci-sub qci-entries');
    for (const entry of book.children) {
        const row = barRow(entry.label, entry.tokens, max, 'qci-entryfill', true);
        row.querySelector('.qci-row-label').title = entry.label;
        list.append(row);
    }
    const set = (open) => {
        list.hidden = !open;
        head.classList.toggle('qci-open', open);
        if (open) openBooks.add(book.label); else openBooks.delete(book.label);
    };
    head.querySelector('.qci-row-label').prepend(el('i', 'fa-solid fa-chevron-right qci-chev'));
    head.querySelector('.qci-row-label').append(el('span', 'qci-count', ` ${book.children.length}`));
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
    block.append(head);

    const expandable = section.rows.length > 1 || section.rows[0]?.label !== section.label;
    if (!expandable) return block;

    const sub = el('div', 'qci-sub');
    for (const r of section.rows) sub.append(r.children?.length ? bookBlock(r, max) : barRow(r.label, r.tokens, max, 'qci-subfill', r.approx));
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
        panel.append(el('p', 'qci-note', 'Nothing measured yet. Send a message and this fills in.'));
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
        panel.append(el('p', 'qci-note', `Measured from the last prompt${when ? ` at ${when}` : ''}. Percent is of your context size setting. ≈ means estimated from the text.`));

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
    settings.append(
        sizeLabel,
        numberField('Yellow from %', s.warn, 1, 99, (v) => { s.warn = Math.min(v, s.danger - 1); save(); refresh(); }),
        numberField('Red from %', s.danger, 2, 100, (v) => { s.danger = Math.max(v, s.warn + 1); save(); refresh(); }),
    );
    panel.append(settings);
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
}

function closePanel() {
    panel.hidden = true;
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
    // Catches changes that fire no event, such as the context size slider.
    setInterval(() => { if (!document.hidden) refresh(); }, 3000);
    window.addEventListener('resize', () => { applyPosition(); if (isOpen()) placePanel(); });
}

export const isOpen = () => Boolean(panel) && !panel.hidden;
export const close = () => { if (panel) closePanel(); };
export const toggle = () => { if (panel) (panel.hidden ? openPanel() : closePanel()); };
