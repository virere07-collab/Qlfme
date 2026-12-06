/**
 * Impersonate & Enhance for SillyTavern.
 *
 * Impersonate: the AI writes your next message as your persona (SillyTavern's own impersonation).
 * Enhance:     the AI rewrites the draft you typed, keeping your meaning, your voice and the story's tone.
 *
 * Both go through SillyTavern's normal generation, with your current connection, so the preset, persona,
 * character, scenario and lorebook are all part of the request. Nothing is ever sent for you:
 * the result is shown first, and only goes into the message box when you press "Use this".
 *
 * "Only write as you" (on by default): the request says to write only your side, never the character's,
 * and anything the model still writes for the character ("Name: ..." turns) is cut off the result.
 */

const ctx = () => SillyTavern.getContext();
const notify = (type, text) => globalThis.toastr?.[type](text, 'Impersonate & Enhance');
const textarea = () => document.getElementById('send_textarea');

const TABS = {
    impersonate: {
        label: 'Impersonate',
        hint: 'Writes your next message as your persona. What is in the message box is not used.',
        placeholder: 'Direction (optional), e.g. he pushes back politely',
        action: 'Write as me',
        chips: [['Short', 'Keep it short.'], ['Longer', 'Make it longer and more detailed.'], ['Dialogue', 'Focus on dialogue.'], ['Action', 'Focus on physical action.']],
    },
    enhance: {
        label: 'Enhance',
        hint: 'Rewrites the draft in the message box. Same meaning, same voice, better writing.',
        placeholder: 'Direction (optional), e.g. more tension',
        action: 'Enhance my draft',
        chips: [['Polish', 'Polish the wording and flow.'], ['Detail', 'Add sensory and physical detail.'], ['Emotion', 'Bring out the emotion more.'], ['Tighter', 'Make it tighter and more concise.']],
    },
};

const state = {
    tab: 'impersonate',
    busy: false,
    cancelled: false,
    onlyUser: true,
    direction: { impersonate: '', enhance: '' },
    result: { impersonate: null, enhance: null }, // { text, original }
};

/* ---------- generation ---------- */
const fire = (node) => node.dispatchEvent(new Event('input', { bubbles: true }));

async function runSlash(command) {
    const c = ctx();
    if (typeof c.executeSlashCommandsWithOptions === 'function') return c.executeSlashCommandsWithOptions(command);
    if (typeof c.executeSlashCommands === 'function') return c.executeSlashCommands(command);
    throw new Error('This SillyTavern version cannot run slash commands from extensions.');
}

/* ---------- only {{user}} ---------- */
const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plain = (text) => String(text ?? '').replace(/[|\n]/g, ' ').trim(); // a pipe or a line break would split a slash command

function names() {
    const c = ctx();
    const user = plain(c.name1) || 'the user';
    let others = [];
    if (c.groupId != null) {
        const group = c.groups?.find((g) => String(g.id) === String(c.groupId));
        others = (group?.members ?? []).map((avatar) => c.characters?.find((x) => x.avatar === avatar)?.name).filter(Boolean);
    } else if (c.name2) {
        others = [c.name2];
    }
    others = [...new Set(others.map(plain))].filter((n) => n && n.toLowerCase() !== user.toLowerCase());
    return { user, others };
}

// The instruction that keeps the reply on your side of the scene.
function guard() {
    const { user, others } = names();
    const them = others.length === 1 ? others[0] : others.length ? 'the other characters' : 'anyone else';
    const theirs = others.length === 1 ? `${others[0]}'s` : others.length ? "the other characters'" : "anyone else's";
    return `Write only ${user}'s side: ${user}'s own words, actions and thoughts, in ${user}'s voice. `
        + `Do not write ${theirs} dialogue, actions, thoughts, feelings or reactions, and do not describe what ${them} says or does next. `
        + `Stop when ${user}'s part is done and leave the scene open for ${them} to answer.`;
}

// Safety net: if the model still wrote a turn for the character ("Name: ..."), cut it off.
// Returns { text, cut, all }. `all` means the whole reply was the character's.
function keepUserSide(raw) {
    const { user, others } = names();
    let text = String(raw ?? '').trim();
    text = text.replace(new RegExp(`^\\s*(?:\\*\\*|\\*|_)?${escapeRegex(user)}(?:\\*\\*|\\*|_)?\\s*:\\s*(?:\\*\\*|\\*|_)?\\s*`, 'i'), '');
    let at = -1;
    for (const name of others) {
        const label = new RegExp(`(?:^|\\n)[ \\t]*(?:\\*\\*|\\*|_)?${escapeRegex(name)}(?:\\*\\*|\\*|_)?[ \\t]*:`, 'i').exec(text);
        if (label && (at === -1 || label.index < at)) at = label.index;
    }
    if (at === -1) return { text, cut: false, all: false };
    if (at === 0 || !text.slice(0, at).trim()) return { text: '', cut: true, all: true };
    return { text: text.slice(0, at).trim(), cut: true, all: false };
}

// SillyTavern's own impersonation (it uses the preset's impersonation prompt) writes into the message box.
// The box is emptied for the run and restored afterwards, so the result can be reviewed first.
async function impersonate(direction) {
    const box = textarea();
    const stash = box.value;
    box.value = '';
    try {
        const parts = [state.onlyUser ? guard() : '', plain(direction)].filter(Boolean);
        const extra = parts.length ? ` ${parts.join(' ')}` : '';
        await runSlash(`/impersonate${extra}`);
        return box.value.trim();
    } finally {
        box.value = stash;
        fire(box);
    }
}

// Quiet generation: the full context is sent, plus one extra instruction. Nothing is added to the chat.
async function quiet(prompt) {
    const c = ctx();
    const generate = c.generateQuietPrompt;
    if (typeof generate !== 'function') throw new Error('This SillyTavern version cannot generate from extensions.');
    // Newer versions take an options object, older ones positional arguments.
    const text = generate.length >= 1 ? await generate(prompt) : await generate({ quietPrompt: prompt });
    return String(text ?? '').trim();
}

function enhancePrompt(draft, direction) {
    const lines = [
        "[Rewrite {{user}}'s draft message below so it reads better.",
        "Stay in character as {{user}} and stay consistent with the story so far: the persona, the scenario, the established tone and the formatting used in the chat.",
        'Keep the same events, intent and point of view. Do not add new plot events, do not decide what other characters do or say, and do not answer as them.',
        ...(state.onlyUser ? [guard()] : []),
        "Keep the draft's language, and keep its formatting conventions (for example *actions* and \"dialogue\").",
        'Reply with the rewritten message only, with no notes or commentary.',
    ];
    if (direction) lines.push(`Extra direction: ${direction}`);
    lines.push('', 'Draft:', draft, ']');
    const text = lines.join('\n');
    return ctx().substituteParams?.(text) ?? text;
}

async function run() {
    if (state.busy) return;
    const tab = state.tab;
    const direction = state.direction[tab].trim();

    let original = '';
    if (tab === 'enhance') {
        original = textarea().value.trim();
        if (!original) return notify('info', 'Type your message in the message box first.');
    }

    state.busy = true;
    state.cancelled = false;
    render();
    try {
        const raw = tab === 'impersonate' ? await impersonate(direction) : await quiet(enhancePrompt(original, direction));
        if (state.cancelled) return;
        const kept = state.onlyUser ? keepUserSide(raw) : { text: raw, cut: false, all: false };
        if (kept.all) notify('warning', `The model wrote the whole reply as ${names().others[0] ?? 'the character'}. Nothing was kept. Try again, or add a direction.`);
        else if (!kept.text) notify('warning', 'The model returned nothing. Try again.');
        else {
            state.result[tab] = { text: kept.text, original };
            if (kept.cut) notify('info', `Cut the part written for ${names().others.join(', ') || 'the character'}.`);
        }
    } catch (error) {
        console.error('[Impersonate & Enhance]', error);
        notify('error', error?.message || 'Generation failed.');
    } finally {
        state.busy = false;
        render();
    }
}

function stop() {
    state.cancelled = true;
    try {
        ctx().stopGeneration?.();
    } catch (error) {
        console.warn('[Impersonate & Enhance] stop failed', error);
    }
}

function useResult() {
    const result = state.result[state.tab];
    if (!result?.text.trim()) return;
    const box = textarea();
    box.value = result.text;
    fire(box);
    box.focus();
    state.result[state.tab] = null;
    closePanel();
}

/* ---------- UI ---------- */
let panel;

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

function place() {
    const form = document.querySelector('#send_form');
    if (!form) return;
    const top = form.getBoundingClientRect().top;
    panel.style.bottom = `${Math.max(0, innerHeight - top) + 6}px`;
    panel.style.maxHeight = `${Math.max(200, top - 16)}px`;
}

function syncButton() {
    const node = document.getElementById('qiw_button');
    if (!node) return;
    node.classList.toggle('qiw-busy', state.busy);
    node.classList.toggle('qiw-ready', !state.busy && Boolean(state.result.impersonate || state.result.enhance) && panel?.hidden);
}

function render() {
    syncButton();
    if (!panel || panel.hidden) return;
    const tab = state.tab;
    const def = TABS[tab];
    panel.replaceChildren();

    // header: tabs + close
    const header = el('div', 'qiw-header');
    const tabs = el('div', 'qiw-tabs');
    for (const [id, info] of Object.entries(TABS)) {
        const b = button(info.label, 'qiw-tab', () => { if (!state.busy) { state.tab = id; render(); } });
        b.setAttribute('aria-pressed', String(id === tab));
        tabs.append(b);
    }
    const close = button('', 'qiw-close fa-solid fa-xmark', closePanel);
    close.title = 'Close';
    header.append(tabs, close);
    panel.append(header, el('p', 'qiw-hint', def.hint));

    const only = el('label', 'qiw-only checkbox_label');
    const onlyBox = el('input');
    onlyBox.type = 'checkbox';
    onlyBox.checked = state.onlyUser;
    onlyBox.disabled = state.busy;
    onlyBox.addEventListener('change', () => { state.onlyUser = onlyBox.checked; });
    only.append(onlyBox, el('span', '', `Only write as ${names().user} (never the character)`));
    panel.append(only);

    // direction
    const direction = el('textarea', 'text_pole qiw-direction');
    direction.rows = 2;
    direction.placeholder = def.placeholder;
    direction.value = state.direction[tab];
    direction.disabled = state.busy;
    direction.addEventListener('input', () => { state.direction[tab] = direction.value; });
    panel.append(direction);

    const chips = el('div', 'qiw-chips');
    for (const [label, phrase] of def.chips) {
        const chip = button(label, 'qiw-chip', () => {
            state.direction[tab] = phrase;
            direction.value = phrase;
        });
        chip.disabled = state.busy;
        chips.append(chip);
    }
    panel.append(chips);

    // action
    const actions = el('div', 'qiw-actions');
    if (state.busy) {
        actions.append(button('Writing…', 'qiw-primary', () => {}), button('Stop', 'qiw-secondary', stop));
        actions.firstChild.disabled = true;
    } else {
        actions.append(button(state.result[tab] ? 'Try again' : def.action, 'qiw-primary', run));
    }
    panel.append(actions);

    // result
    const result = state.result[tab];
    if (result && !state.busy) {
        const box = el('textarea', 'text_pole qiw-result');
        box.rows = 8;
        box.value = result.text;
        box.addEventListener('input', () => { result.text = box.value; });
        panel.append(box);

        const row = el('div', 'qiw-actions');
        row.append(
            button('Use this', 'qiw-primary', useResult),
            button('Discard', 'qiw-secondary', () => { state.result[tab] = null; render(); }),
        );
        panel.append(row);

        if (result.original) {
            const details = el('details', 'qiw-original');
            details.append(el('summary', '', 'Original draft'), el('div', 'qiw-original-text', result.original));
            panel.append(details);
        }
    }
    place();
}

function buildPanel() {
    panel = el('div', 'qiw-panel');
    panel.id = 'qiw_panel';
    panel.hidden = true;
    document.body.append(panel);

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !panel.hidden) closePanel();
    });
    document.addEventListener('mousedown', (e) => {
        if (!panel.hidden && !panel.contains(e.target) && !e.target.closest?.('.qiw-ui, .qol-hub-ui')) closePanel();
    });
    window.addEventListener('resize', () => { if (!panel.hidden) place(); });
}

function openPanel() {
    panel.hidden = false;
    render();
}

function closePanel() {
    panel.hidden = true;
    syncButton();
}

/* ---------- public ---------- */
export function init() {
    if (document.querySelector('#qiw_panel')) return;
    buildPanel();
}

export const isOpen = () => Boolean(panel) && !panel.hidden;
export const close = () => { if (panel) closePanel(); };
export const toggle = () => { if (panel) (panel.hidden ? openPanel() : closePanel()); };
