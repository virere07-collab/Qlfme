/**
 * Qmrk Preview: shows how Narration & Dialogue Formatter (Qmrk) will format
 * the chat input, before you send it. Read-only: never changes input or chat.
 */
import { formatText } from './formatter.js';

const SETTINGS_KEY = 'narration_dialogue_formatter'; // Qmrk's own settings
const ctx = () => SillyTavern.getContext();

// Qmrk's formatter now lives in the same extension, so it is imported directly.
const findFormatter = async () => formatText;

const node = (tag, className, textContent = '') => Object.assign(document.createElement(tag), { className, textContent });

const panel = node('div', 'qmp-panel');
panel.hidden = true;
const header = node('div', 'qmp-header');
const rawButton = node('button', 'menu_button', '*"');
const closeButton = node('button', 'menu_button fa-solid fa-xmark');
rawButton.type = closeButton.type = 'button';
closeButton.title = 'Close';
rawButton.title = 'Show symbols';
header.append(node('b', '', 'Preview'), rawButton, closeButton);
const note = node('div', 'qmp-note');
const body = node('div', 'qmp-body mes_text');
panel.append(header, note, body);

let showRaw = false;
let lastRender = null;
let busy = false;

async function update() {
    if (panel.hidden || busy) return;
    busy = true;
    try {
        const text = document.querySelector('#send_textarea')?.value ?? '';
        const format = await findFormatter();
        const settings = ctx().extensionSettings[SETTINGS_KEY] ?? {};
        const signature = JSON.stringify([text, settings, showRaw, Boolean(format)]);
        if (signature === lastRender) return;
        lastRender = signature;

        let result = text;
        let message = '';
        if (!format) {
            message = 'Qmrk was not found. Install or enable it, then reload.';
        } else if (settings.enabled === false || settings.formatUser === false) {
            message = 'Qmrk is not set to format your messages, so this is sent as typed.';
        } else if (text.startsWith('/')) {
            message = 'Slash command: not previewed.';
        } else {
            try {
                result = format(text, settings);
                if (text && result === text) message = 'Qmrk will not change this text.';
            } catch (err) {
                console.error('[Qmrk Preview]', err);
                message = 'Qmrk could not format this text.';
            }
        }

        note.textContent = message;
        body.classList.toggle('qmp-raw', showRaw);
        if (!result) {
            body.textContent = 'Start typing…';
        } else if (showRaw) {
            body.textContent = result;
        } else {
            // SillyTavern's own renderer (sanitized), so it looks like a chat message.
            body.innerHTML = ctx().messageFormatting(result, ctx().name1, false, true, -1);
        }
        place();
        body.scrollTop = body.scrollHeight; // follow what is being typed
    } finally {
        busy = false;
    }
}

// Right-hand side, ending just above the chat input (also when the phone keyboard is open).
function place() {
    const form = document.querySelector('#send_form');
    if (panel.hidden || !form) return;
    const viewTop = window.visualViewport?.offsetTop ?? 0;
    const bottom = form.getBoundingClientRect().top - 8;
    // Grows with the text up to a small maximum, with its lower edge fixed above the input.
    panel.style.maxHeight = `${Math.max(70, Math.min(150, bottom - viewTop - 8))}px`;
    panel.style.top = `${Math.max(viewTop + 4, bottom - panel.offsetHeight)}px`;
}

const OPEN_KEY = 'qmrk_preview_open';

export function toggle(open = panel.hidden) {
    panel.hidden = !open;
    try { localStorage.setItem(OPEN_KEY, open ? '1' : '0'); } catch { /* ignore */ }
    lastRender = null;
    place();
    update();
}

export const isOpen = () => !panel.hidden;
export const close = () => toggle(false);

export function init() {
    const form = document.querySelector('#send_form');
    if (!form || document.querySelector('.qmp-panel')) return;
    document.body.append(panel);
    // Tapping the panel must not close the keyboard or SillyTavern drawers.
    panel.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        if (e.target.closest('button')) e.preventDefault();
    });
    panel.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    closeButton.addEventListener('click', () => toggle(false));
    rawButton.addEventListener('click', () => {
        showRaw = !showRaw;
        rawButton.title = showRaw ? 'Show formatted' : 'Show symbols';
        rawButton.classList.toggle('qmp-on', showRaw);
        update();
    });
    document.addEventListener('input', (e) => { if (e.target.id === 'send_textarea') update(); });
    // Polling also catches text cleared on send and changes to Qmrk's settings.
    setInterval(() => { place(); update(); }, 250);
    try { if (localStorage.getItem(OPEN_KEY) === '1') toggle(true); } catch { /* ignore */ }
}
