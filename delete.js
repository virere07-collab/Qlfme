import { busyReason, indexOfElement, snapshot, isSameChat, deleteTail } from './delete-core.js';
import { init as initCopy } from './copy.js';
import { init as initNewChat } from './newchat.js';
import { init as initBuddy } from './buddy.js';
import { init as initShot } from './shot.js';

const KEY = 'quickDelete';
const DEFAULTS = { enabled: true, deleteAfter: true, showOn: 'both', placement: 'auto' };
const INSTANCE = '__stQuickDelete';
const context = () => SillyTavern.getContext();

function settings() {
    const all = context().extensionSettings;
    all[KEY] ??= {};
    for (const [key, value] of Object.entries(DEFAULTS)) all[KEY][key] ??= value;
    return all[KEY];
}

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

const notify = (type, text) => globalThis.toastr?.[type](text, 'Quick Delete');

function wanted(message) {
    const { enabled, showOn } = settings();
    const isUser = message.getAttribute('is_user') === 'true';
    return enabled && (showOn === 'both' || (showOn === 'user') === isUser);
}

// Themes may hide or remove the avatar column; the message action bar is the fallback.
function targetFor(message) {
    const avatarColumn = message.querySelector('.mesAvatarWrapper');
    const editing = message.querySelector('#curEditTextarea');
    const actions = message.querySelector(editing ? '.mes_edit_buttons' : '.mes_buttons');
    const { placement } = settings();
    const hidden = !avatarColumn || getComputedStyle(avatarColumn).display === 'none'
        || getComputedStyle(avatarColumn).visibility === 'hidden'
        || (message.offsetWidth > 0 && avatarColumn.offsetWidth === 0);
    if (placement === 'actions' || (placement === 'auto' && hidden)) return actions || avatarColumn;
    return avatarColumn || actions;
}

function refreshButtons() {
    for (const message of document.querySelectorAll('#chat .mes')) {
        let button = message.querySelector('.qd-button');
        const target = wanted(message) ? targetFor(message) : null;
        if (!target) { button?.remove(); continue; }
        button ??= el('button', {
            type: 'button',
            className: 'qd-button fa-solid fa-trash-can',
            title: 'Quick Delete',
            ariaLabel: 'Quick Delete',
        });
        if (button.parentElement === target) continue;
        // In the action bar it borrows the theme's own message button style.
        const inActions = target.matches('.mes_buttons, .mes_edit_buttons');
        button.classList.toggle('mes_button', inActions);
        if (inActions) target.prepend(button); else target.append(button);
    }
}

// Choose a mode (if there is a choice), then always confirm.
async function run(element) {
    const c = context();
    const { Popup, POPUP_TYPE, POPUP_RESULT } = c;
    const reason = busyReason(true);
    if (reason) return notify('warning', reason);
    const index = indexOfElement(element);
    if (index === null) return notify('error', 'Could not match this message to the chat. Reload the chat and try again.');

    const snap = snapshot(index);
    const total = snap.length - index;
    let after = false;

    if (settings().deleteAfter && total > 1) {
        const choice = await new Popup(el('h3', { textContent: `Quick Delete: message #${index}` }), POPUP_TYPE.TEXT, '', {
            okButton: false,
            cancelButton: 'Cancel',
            customButtons: [
                { text: 'Delete From Here', result: POPUP_RESULT.CUSTOM1 },
                { text: 'Delete After Here', result: POPUP_RESULT.CUSTOM2 },
            ],
        }).show();
        if (choice !== POPUP_RESULT.CUSTOM1 && choice !== POPUP_RESULT.CUSTOM2) return;
        after = choice === POPUP_RESULT.CUSTOM2;
        if (!isSameChat(snap)) return notify('warning', 'The chat changed, so nothing was deleted.');
    }

    const start = after ? index + 1 : index;
    const count = snap.length - start;
    const text = String(snap.message.mes ?? '').replace(/\s+/g, ' ').trim();
    const content = el('div', { className: 'qd-confirm' },
        el('h3', { textContent: after ? 'Delete messages after here?' : 'Delete messages from here?' }),
        el('p', { textContent: after
            ? 'This permanently deletes every message after this one. The selected message is KEPT.'
            : 'This permanently deletes this message and all subsequent messages. The selected message is DELETED.' }),
        el('blockquote', { textContent: `#${index} ${snap.message.name}: ${text.length > 120 ? `${text.slice(0, 120)}…` : text}` }),
        el('p', {}, el('strong', { textContent: `You are about to delete: ${count} message${count === 1 ? '' : 's'}.` })),
        el('p', { textContent: document.querySelector('#curEditTextarea') ? 'The open edit will be discarded. This cannot be undone.' : 'This cannot be undone.' }),
    );
    const result = await new Popup(content, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Confirm Delete',
        cancelButton: 'Cancel',
        defaultResult: POPUP_RESULT.NEGATIVE, // Enter must not delete
    }).show();
    if (result !== POPUP_RESULT.AFFIRMATIVE) return;

    try {
        // Close the open message editor first, the same way its X button does.
        document.querySelector('#curEditTextarea')?.closest('.mes')?.querySelector('.mes_edit_cancel')?.click();
        for (let i = 0; i < 20 && document.querySelector('#curEditTextarea'); i++) await new Promise((r) => setTimeout(r, 100));
        await deleteTail(snap, start);
        notify('success', `Deleted ${count} message${count === 1 ? '' : 's'}.`);
    } catch (error) {
        console.error('[Quick Delete]', error);
        notify('error', error.message);
    }
}

function settingsPanel() {
    const s = settings();
    const update = (key, value) => {
        s[key] = value;
        context().saveSettingsDebounced();
        refreshButtons();
    };
    const checkbox = (key, label) => {
        const input = el('input', { type: 'checkbox', checked: s[key] });
        input.dataset.qdKey = key;
        input.addEventListener('change', () => update(key, input.checked));
        return el('label', { className: 'checkbox_label' }, input, el('span', { textContent: label }));
    };
    const select = el('select', { className: 'text_pole' },
        ...[['both', 'User and character messages'], ['user', 'User messages only'], ['character', 'Character messages only']]
            .map(([value, textContent]) => el('option', { value, textContent })));
    select.value = s.showOn;
    select.addEventListener('change', () => update('showOn', select.value));

    const placement = el('select', { className: 'text_pole' },
        ...[['auto', 'Automatic'], ['avatar', 'Under the avatar'], ['actions', 'In the message buttons (top right)']]
            .map(([value, textContent]) => el('option', { value, textContent })));
    placement.value = s.placement;
    placement.addEventListener('change', () => update('placement', placement.value));

    return el('div', { className: 'qd-settings' },
        el('div', { className: 'inline-drawer' },
            el('div', { className: 'inline-drawer-toggle inline-drawer-header' },
                el('b', { textContent: 'Quick Delete' }),
                el('div', { className: 'inline-drawer-icon fa-solid fa-circle-chevron-down down' })),
            el('div', { className: 'inline-drawer-content' },
                checkbox('enabled', 'Show Quick Delete buttons'),
                checkbox('deleteAfter', 'Offer "Delete After Here"'),
                el('label', {}, el('span', { textContent: 'Show button on' }), select),
                el('label', {}, el('span', { textContent: 'Button position' }), placement))));
}

function create() {
    const abort = new AbortController();
    let open = false;
    let frame = 0;

    document.addEventListener('click', async (event) => {
        const button = event.target.closest?.('#chat .qd-button');
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        if (open) return;
        open = true;
        try { await run(button.closest('.mes')); } finally { open = false; }
    }, { signal: abort.signal });

    // Covers new messages, chat switches, "show more" and re-renders.
    const observer = new MutationObserver(() => {
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; refreshButtons(); });
    });
    const chat = document.querySelector('#chat');
    if (chat) observer.observe(chat, { childList: true, subtree: true });

    const panel = settingsPanel();
    (document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings'))?.append(panel);
    refreshButtons();
    // Switching themes does not change #chat, so re-check the position now and then.
    const timer = setInterval(refreshButtons, 2000);

    return {
        destroy() {
            abort.abort();
            observer.disconnect();
            clearInterval(timer);
            cancelAnimationFrame(frame);
            panel.remove();
            document.querySelectorAll('.qd-button').forEach((b) => b.remove());
        },
    };
}

function start() {
    globalThis[INSTANCE] ??= create();
}

export function init() { start(); initCopy(); initNewChat(); initBuddy(); initShot(); }

export function stop() {
    globalThis[INSTANCE]?.destroy();
    delete globalThis[INSTANCE];
}

/** Used by the Quick Tools menu. */
export const isEnabled = () => settings().enabled;

export function setEnabled(value) {
    settings().enabled = value;
    context().saveSettingsDebounced();
    const box = document.querySelector('[data-qd-key="enabled"]');
    if (box) box.checked = value;
    refreshButtons();
}
