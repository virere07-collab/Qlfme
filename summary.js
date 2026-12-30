// Summary Bell (was Qsmmry), now a module of Quick Tools.
// Summary Bell for SillyTavern
// Bell shows up every X messages. Press it to send your summary prompt,
// the char replies, you check it in a popup, then it saves + hides automatically.

import { getContext, extension_settings } from '/scripts/extensions.js';

const MODULE = 'summary_bell';
const PROMPT_KEY = 'summary_bell_memory';

const DEFAULT_PROMPT = `Pause the roleplay, then extract and summarize the key events in the role-play into a timeline summary, following this template:

<summary>

### [Date (MM-DD-YYYY), Location]:

   - Major Events:
     - List 3-5 key events that significantly advanced the plot or narrative.
     - Focus on impactful actions, decisions, or moments of tension.
   - Minor Details & Character Moments:
     - Include 2-3 subtle character interactions, environmental descriptions, or minor choices that added depth or foreshadowed future developments.
   - Outcome:
     - Summarize the session's resolution and the current state of the narrative in 1-2 concise sentences.

### [Date (MM-DD-YYYY), Location]: (Repeat for additional entries)

</summary>

---

Focus:
- Brevity: Keep each section concise and to the point.
- Impactful Events: Highlight key plot points driving the story forward.
- Subtle Nuances: Mention smaller details or moments enriching character development or atmosphere.
- Clear Progression: Ensure each "Outcome" reflects the story's forward movement.`;

const NO_REPEAT = `- DO NOT REPEAT story beats already existing in LONG-TERM MEMORIES/SUMMARY. You must CONTINUE where you last left off if there's already existing one.`;

const defaults = {
    interval: 25,
    keepVisible: 2,
    position: 'right',
    prompt: DEFAULT_PROMPT,
    bellMode: 'hub', // 'hub' (inside Quick Tools), 'float' (draggable) or 'bar' (bottom bar icons)
    bellSize: 48, // size of the floating bell in px
    bellOpacity: 100,
    bellPos: null, // saved position of the floating bell, as fractions {x, y}
};

let pending = null; // { idx, time, sig, shown }
let busy = false;

/* ---------- settings + per-chat state ---------- */

function getSettings() {
    if (!extension_settings[MODULE]) extension_settings[MODULE] = {};
    const s = extension_settings[MODULE];
    for (const k of Object.keys(defaults)) {
        if (s[k] === undefined) s[k] = defaults[k];
    }
    return s;
}

function saveSettings() {
    getContext().saveSettingsDebounced();
}

function getState(create = false) {
    const md = getContext().chatMetadata;
    if (!md) return { memory: '', lastIndex: -1 };
    if (!md[MODULE]) {
        if (!create) return { memory: '', lastIndex: -1 };
        md[MODULE] = { memory: '', lastIndex: -1 };
    }
    return md[MODULE];
}

/* ---------- long-term memory injection ---------- */

function applyInjection() {
    const ctx = getContext();
    const mem = (getState().memory || '').trim();
    const text = mem
        ? `[Long-term memory: timeline summary of earlier events in this roleplay. Treat it as established canon and continue from it.]\n${mem}`
        : '';
    // position 0 = in prompt, depth 0, no scan, role 0 = system
    ctx.setExtensionPrompt(PROMPT_KEY, text, 0, 0, false, 0);
}

/* ---------- bell ---------- */

function getCount() {
    const ctx = getContext();
    const st = getState();
    const last = typeof st.lastIndex === 'number' ? st.lastIndex : -1;
    return Math.max(0, ctx.chat.length - 1 - last);
}

let suppressClick = false;

function createBell() {
    const old = document.getElementById('sb_bell');
    if (old) old.remove();
    if (getSettings().bellMode === 'hub') { updateBell(); return; } // Quick Tools shows the reminder

    const bell = document.createElement('div');
    bell.id = 'sb_bell';
    bell.className = 'interactable';
    bell.setAttribute('tabindex', '0');
    bell.innerHTML = '<i class="fa-solid fa-bell"></i><span class="sb-badge">0</span>';
    bell.addEventListener('click', onBellClick);

    const st = getSettings();
    const side = st.position === 'left' ? 'left' : 'right';
    const bar = document.getElementById(side === 'left' ? 'leftSendForm' : 'rightSendForm');
    if (st.bellMode === 'bar' && bar) {
        bell.classList.add('sb-inbar');
        if (side === 'left') {
            bar.prepend(bell);
        } else {
            const send = document.getElementById('send_but');
            if (send && send.parentElement === bar) bar.insertBefore(bell, send);
            else bar.appendChild(bell);
        }
    } else {
        bell.classList.add('sb-float');
        document.body.appendChild(bell);
        makeDraggable(bell);
        applyBellSize();
        applyBellPos();
    }
    bell.style.opacity = st.bellOpacity / 100;
    updateBell();
}

function applyBellSize() {
    const bell = document.getElementById('sb_bell');
    if (!bell || !bell.classList.contains('sb-float')) return;
    const size = Math.min(80, Math.max(24, Number(getSettings().bellSize) || 48));
    bell.style.width = size + 'px';
    bell.style.height = size + 'px';
    bell.style.fontSize = Math.round(size * 0.42) + 'px';
}

function applyBellPos() {
    const bell = document.getElementById('sb_bell');
    if (!bell || !bell.classList.contains('sb-float')) return;
    const pos = getSettings().bellPos;
    if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
        const w = bell.offsetWidth || 48;
        const h = bell.offsetHeight || 48;
        bell.style.left = Math.max(0, pos.x * (window.innerWidth - w)) + 'px';
        bell.style.top = Math.max(0, pos.y * (window.innerHeight - h)) + 'px';
        bell.style.right = 'auto';
        bell.style.bottom = 'auto';
    } else {
        bell.style.left = '';
        bell.style.top = '';
        bell.style.right = '';
        bell.style.bottom = '';
    }
}

// Drag the floating bell anywhere. A short tap still presses it.
function makeDraggable(bell) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    bell.addEventListener('pointerdown', (e) => {
        dragging = true;
        moved = false;
        startX = e.clientX;
        startY = e.clientY;
        const r = bell.getBoundingClientRect();
        origLeft = r.left;
        origTop = r.top;
        try { bell.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });

    bell.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && Math.hypot(dx, dy) < 8) return;
        moved = true;
        const w = bell.offsetWidth;
        const h = bell.offsetHeight;
        const x = Math.min(Math.max(0, origLeft + dx), window.innerWidth - w);
        const y = Math.min(Math.max(0, origTop + dy), window.innerHeight - h);
        bell.style.left = x + 'px';
        bell.style.top = y + 'px';
        bell.style.right = 'auto';
        bell.style.bottom = 'auto';
    });

    const stop = () => {
        if (!dragging) return;
        dragging = false;
        if (moved) {
            const w = bell.offsetWidth;
            const h = bell.offsetHeight;
            const r = bell.getBoundingClientRect();
            getSettings().bellPos = {
                x: r.left / Math.max(1, window.innerWidth - w),
                y: r.top / Math.max(1, window.innerHeight - h),
            };
            saveSettings();
            suppressClick = true;
            setTimeout(() => { suppressClick = false; }, 150);
        }
    };
    bell.addEventListener('pointerup', stop);
    bell.addEventListener('pointercancel', stop);
}

function onBellClick() {
    if (suppressClick) return;
    togglePanel();
}

export function status() {
    const ctx = getContext();
    const s = getSettings();
    const count = getCount();
    const due = ctx.chat.length > 0 && count >= Number(s.interval) && !busy && !pending;
    return { count, due, waiting: !!pending, hub: s.bellMode === 'hub', interval: s.interval };
}

function updateBell() {
    const s = getSettings();
    const info = status();
    const bell = document.getElementById('sb_bell');
    if (bell) {
        bell.classList.toggle('sb-due', info.due);
        bell.classList.toggle('sb-wait', info.waiting);
        bell.title = info.due
            ? `Time to summarize (${info.count} messages)`
            : `Summary Bell: ${info.count}/${s.interval} messages`;
        const badge = bell.querySelector('.sb-badge');
        if (badge) badge.textContent = String(info.count);
    }
    refreshPanelStatus();
    document.dispatchEvent(new CustomEvent('qol:summary', { detail: info }));
}

/* ---------- quick panel (opens when you tap the bell) ---------- */

function createPanel() {
    if (document.getElementById('sb_panel')) return;
    const panel = document.createElement('div');
    panel.id = 'sb_panel';
    panel.innerHTML = `
        <div class="sbp-head">
            <i class="fa-solid fa-bell"></i>
            <span class="sbp-title">Summary Bell</span>
            <span id="sbp_close" class="sbp-close fa-solid fa-xmark interactable" title="Close"></span>
        </div>
        <div id="sbp_status" class="sbp-status"></div>
        <div class="sbp-row">
            <div id="sbp_now" class="menu_button">Summarize now</div>
            <div id="sbp_finish" class="menu_button">Finish last summary</div>
        </div>
        <div class="sbp-grid">
            <label>Remind every N messages
                <input id="sbp_interval" type="number" min="2" class="text_pole" />
            </label>
            <label>Messages to keep visible
                <input id="sbp_keep" type="number" min="0" class="text_pole" />
            </label>
        </div>
        <label class="sbp-label">Bell opacity <input id="sbp_opacity" type="range" min="15" max="100" /></label>
        <label class="sbp-label" for="sbp_memory">Saved summaries (this chat, editable)</label>
        <textarea id="sbp_memory" class="text_pole" rows="8"></textarea>
        <div class="sbp-row">
            <div id="sbp_clear" class="menu_button">Clear saved summaries</div>
        </div>
        <small class="sbp-note">The summary prompt and bell location are in the Extensions menu.</small>`;
    document.body.appendChild(panel);

    $('#sbp_close').on('click', closePanel);
    $('#sbp_now').on('click', () => {
        closePanel();
        startSummary();
    });
    $('#sbp_finish').on('click', () => {
        closePanel();
        finishLast();
    });
    $('#sbp_interval').on('input', function () {
        const v = parseInt($(this).val(), 10);
        if (v >= 2) {
            getSettings().interval = v;
            saveSettings();
            refreshSettingsUI();
            updateBell();
        }
    });
    $('#sbp_keep').on('input', function () {
        const v = parseInt($(this).val(), 10);
        if (v >= 0) {
            getSettings().keepVisible = v;
            saveSettings();
            refreshSettingsUI();
        }
    });
    $('#sbp_opacity').val(getSettings().bellOpacity).on('input', function () {
        getSettings().bellOpacity = Number($(this).val());
        saveSettings();
        $('#sb_bell').css('opacity', getSettings().bellOpacity / 100);
    });
    $('#sbp_memory').on('change', function () {
        setMemory($(this).val());
    });
    $('#sbp_clear').on('click', () => {
        if (!window.confirm('Delete all saved summaries in this chat?')) return;
        setMemory('');
    });
}

function togglePanel() {
    const panel = document.getElementById('sb_panel');
    if (!panel) return;
    if (panel.classList.contains('sb-open')) {
        closePanel();
    } else {
        refreshSettingsUI();
        panel.classList.add('sb-open');
        refreshPanelStatus();
    }
}

function closePanel() {
    const panel = document.getElementById('sb_panel');
    if (panel) panel.classList.remove('sb-open');
}

function refreshPanelStatus() {
    const el = document.getElementById('sbp_status');
    if (!el) return;
    const s = getSettings();
    const count = getCount();
    const due = count >= Number(s.interval);
    el.textContent = `${count} of ${s.interval} messages since the last summary` + (due ? ' (time to summarize!)' : '');
    el.classList.toggle('sbp-due', due);
}

async function setMemory(val) {
    getState(true).memory = String(val || '');
    await getContext().saveMetadata();
    applyInjection();
    refreshSettingsUI();
}

/* ---------- step 1: send the summary prompt ---------- */

function startSummary() {
    const ctx = getContext();
    const s = getSettings();
    const st = getState();

    if (!ctx.chat.length) {
        toastr.warning('No chat yet.');
        return;
    }
    if (pending && Date.now() - pending.time < 300000) {
        toastr.info('Still waiting for the character\'s summary...');
        return;
    }

    let p = String(s.prompt || DEFAULT_PROMPT).trim();
    if ((st.memory || '').trim()) p += '\n' + NO_REPEAT;

    const ta = document.getElementById('send_textarea');
    const send = document.getElementById('send_but');
    if (!ta || !send) {
        toastr.error('Could not find the chat input box.');
        return;
    }

    const draft = ta.value;
    pending = { idx: ctx.chat.length, time: Date.now(), sig: p.slice(0, 30), shown: false };
    updateBell();

    ta.value = p;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    send.click();

    if (draft) {
        setTimeout(() => {
            ta.value = draft;
            ta.dispatchEvent(new Event('input', { bubbles: true }));
        }, 800);
    }
}

/* ---------- step 2: wait for the char reply, then show popup ---------- */

function onMessageReceived() {
    updateBell();
    if (!pending || pending.shown) return;

    const chat = getContext().chat;
    const P = pending.idx;
    if (chat.length < P + 2) return;
    if (!chat[P] || !chat[P].is_user) return;
    if (chat[chat.length - 1].is_user) return;

    pending.shown = true;
    setTimeout(() => openModal(P), 400);
}

// Fallback: finish a summary by hand using the last two messages
// (second to last = your prompt, last = the character's summary).
function finishLast() {
    const chat = getContext().chat;
    const P = chat.length - 2;
    if (P < 0 || !chat[P].is_user || chat[chat.length - 1].is_user) {
        toastr.error('The last two messages should be your prompt and the character\'s summary.');
        return;
    }
    const sig = String(getSettings().prompt || '').trim().slice(0, 20);
    if (!String(chat[P].mes || '').startsWith(sig)) {
        toastr.error('The second to last message is not the summary prompt.');
        return;
    }
    pending = { idx: P, time: Date.now(), sig: sig, shown: true };
    openModal(P);
}

function onGenerationStopped() {
    if (pending && !pending.shown) {
        pending = null;
        toastr.warning('Summary cancelled. The prompt message is still in the chat, delete it manually if needed.');
        updateBell();
    }
}

/* ---------- popup ---------- */

function closeModal() {
    const m = document.getElementById('sb_modal');
    if (m) m.remove();
}

function openModal(P) {
    closeModal();
    const ctx = getContext();
    const msg = ctx.chat[P + 1];
    if (!msg) {
        pending = null;
        return;
    }

    const overlay = document.createElement('div');
    overlay.id = 'sb_modal';
    overlay.innerHTML = `
        <div class="sb-box">
            <h3>Check the summary first</h3>
            <small>You can edit it. Save = your prompt message is deleted, the summary is hidden, and the old chat is hidden. Cancel = nothing changes.</small>
            <textarea id="sb_modal_text" class="text_pole"></textarea>
            <div class="sb-buttons">
                <div id="sb_modal_cancel" class="menu_button">Cancel</div>
                <div id="sb_modal_save" class="menu_button">Save</div>
            </div>
        </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#sb_modal_text').value = msg.mes;

    overlay.querySelector('#sb_modal_cancel').addEventListener('click', () => {
        closeModal();
        pending = null;
        updateBell();
    });
    overlay.querySelector('#sb_modal_save').addEventListener('click', async () => {
        const text = overlay.querySelector('#sb_modal_text').value.trim();
        closeModal();
        await commit(P, text);
    });
}

/* ---------- step 3: save, delete prompt, hide ---------- */

async function runSlash(cmd) {
    const ctx = getContext();
    if (typeof ctx.executeSlashCommandsWithOptions === 'function') {
        return await ctx.executeSlashCommandsWithOptions(cmd);
    }
    return await ctx.executeSlashCommands(cmd);
}

async function commit(P, text) {
    if (busy) return;
    busy = true;
    try {
        const ctx = getContext();
        const s = getSettings();
        const chat = ctx.chat;

        if (!text) {
            toastr.error('The summary is empty, nothing was saved.');
            return;
        }
        if (!chat[P] || !chat[P].is_user || !chat[P + 1]) {
            toastr.error('Could not find the summary message. Nothing was changed.');
            return;
        }

        // apply edits to the summary message itself
        if (chat[P + 1].mes !== text) {
            chat[P + 1].mes = text;
            if (typeof ctx.updateMessageBlock === 'function') {
                ctx.updateMessageBlock(P + 1, chat[P + 1]);
            }
        }

        // save to chat metadata (this is what the char remembers)
        const st = getState(true);
        st.memory = (st.memory || '').trim() ? st.memory.trim() + '\n\n' + text : text;
        st.lastIndex = P; // summary message index after the prompt is deleted
        await ctx.saveMetadata();
        applyInjection();

        // delete the "Pause the roleplay" message
        await runSlash(`/cut ${P}`);

        // hide old chat, keep the last N messages before the summary visible
        const keep = Math.max(0, Number(s.keepVisible) || 0);
        const upto = P - 1 - keep;
        if (upto >= 0) {
            await runSlash(upto === 0 ? '/hide 0' : `/hide 0-${upto}`);
        }
        // hide the summary message itself
        await runSlash(`/hide ${P}`);

        await getContext().saveChat();
        toastr.success('Summary saved.');
    } catch (e) {
        console.error('[Summary Bell]', e);
        toastr.error('Something went wrong while saving. Check the console.');
    } finally {
        busy = false;
        pending = null;
        refreshSettingsUI();
        updateBell();
    }
}

/* ---------- settings panel ---------- */

function addSettingsUI() {
    const s = getSettings();
    const html = `
    <div id="sb_settings" class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>Summary Bell</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
            <label for="sb_interval">Remind every N messages</label>
            <input id="sb_interval" type="number" min="2" class="text_pole" />

            <label for="sb_keep">Messages to keep visible</label>
            <input id="sb_keep" type="number" min="0" class="text_pole" />

            <label for="sb_position">Bar side (only used in bottom bar mode)</label>
            <select id="sb_position" class="text_pole">
                <option value="right">Right (next to send)</option>
                <option value="left">Left</option>
            </select>

            <label for="sb_mode">Bell location</label>
            <select id="sb_mode" class="text_pole">
                <option value="hub">Inside Quick Tools (no separate button)</option>
                <option value="float">Floating (drag it anywhere)</option>
                <option value="bar">Bottom bar, next to the other icons</option>
            </select>
            <label for="sb_size">Bell size (floating bell): <span id="sb_size_val"></span> px</label>
            <input id="sb_size" type="range" min="24" max="80" step="2" />
            <div id="sb_reset_pos" class="menu_button">Reset bell position</div>

            <label for="sb_prompt">Summary prompt</label>
            <textarea id="sb_prompt" class="text_pole" rows="8"></textarea>
            <div id="sb_reset_prompt" class="menu_button">Restore default prompt</div>

            <label for="sb_memory">Saved summaries (this chat, editable)</label>
            <textarea id="sb_memory" class="text_pole" rows="8"></textarea>

            <div class="sb-row">
                <div id="sb_now" class="menu_button">Summarize now</div>
                <div id="sb_finish" class="menu_button">Finish last summary</div>
                <div id="sb_clear" class="menu_button">Clear saved summaries</div>
            </div>
        </div>
    </div>`;
    $('#extensions_settings2').append(html);

    $('#sb_interval').val(s.interval).on('input', function () {
        const v = parseInt($(this).val(), 10);
        if (v >= 2) {
            getSettings().interval = v;
            saveSettings();
            updateBell();
        }
    });
    $('#sb_keep').val(s.keepVisible).on('input', function () {
        const v = parseInt($(this).val(), 10);
        if (v >= 0) {
            getSettings().keepVisible = v;
            saveSettings();
        }
    });
    $('#sb_position').val(s.position).on('change', function () {
        getSettings().position = String($(this).val());
        saveSettings();
        createBell();
    });
    $('#sb_mode').val(s.bellMode).on('change', function () {
        getSettings().bellMode = String($(this).val());
        saveSettings();
        createBell();
    });
    $('#sb_size').val(s.bellSize).on('input', function () {
        const v = parseInt($(this).val(), 10);
        if (!(v >= 24)) return;
        getSettings().bellSize = v;
        $('#sb_size_val').text(v);
        saveSettings();
        applyBellSize();
        applyBellPos();
    });
    $('#sb_size_val').text(s.bellSize);
    $('#sb_reset_pos').on('click', () => {
        getSettings().bellPos = null;
        saveSettings();
        applyBellPos();
    });
    $('#sb_prompt').val(s.prompt).on('input', function () {
        getSettings().prompt = String($(this).val());
        saveSettings();
    });
    $('#sb_reset_prompt').on('click', () => {
        getSettings().prompt = DEFAULT_PROMPT;
        $('#sb_prompt').val(DEFAULT_PROMPT);
        saveSettings();
    });
    $('#sb_memory').on('change', function () {
        setMemory($(this).val());
    });
    $('#sb_now').on('click', startSummary);
    $('#sb_finish').on('click', finishLast);
    $('#sb_clear').on('click', async () => {
        if (!window.confirm('Delete all saved summaries in this chat?')) return;
        setMemory('');
    });
}

function refreshSettingsUI() {
    const s = getSettings();
    const mem = getState().memory || '';
    $('#sb_memory').val(mem);
    $('#sbp_memory').val(mem);
    $('#sb_interval').val(s.interval);
    $('#sbp_interval').val(s.interval);
    $('#sb_keep').val(s.keepVisible);
    $('#sbp_keep').val(s.keepVisible);
    refreshPanelStatus();
}

/* ---------- init ---------- */

function onChatChanged() {
    pending = null;
    busy = false;
    closeModal();
    applyInjection();
    refreshSettingsUI();
    updateBell();
}

export function init() {
    getSettings();
    createBell();
    createPanel();
    addSettingsUI();

    const { eventSource, event_types } = getContext();
    eventSource.on(event_types.MESSAGE_RECEIVED, onMessageReceived);
    if (event_types.CHARACTER_MESSAGE_RENDERED) {
        eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, onMessageReceived);
    }
    eventSource.on(event_types.MESSAGE_SENT, updateBell);
    eventSource.on(event_types.MESSAGE_DELETED, updateBell);
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    if (event_types.GENERATION_STOPPED) {
        eventSource.on(event_types.GENERATION_STOPPED, onGenerationStopped);
    }

    window.addEventListener('resize', applyBellPos);

    onChatChanged();
}

export const isOpen = () => document.getElementById('sb_panel')?.classList.contains('sb-open') ?? false;
export { togglePanel as toggle, closePanel as close };
