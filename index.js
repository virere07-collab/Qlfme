/**
 * Quick Tools: QoL hub.
 * One button in the chat bar opens one menu. Each row opens (or switches) one of the tools below.
 * Tools live in ./modules and each exports init(); panel tools also export toggle(), close() and isOpen().
 *
 * To add a tool later (for example Qsmmry): drop its file in ./modules, import it here,
 * add it to MODULES and add a row to GROUPS.
 */
import * as formatter from './formatter.js';
import * as characters from './characters.js';
import * as lorebook from './lorebook.js';
import * as preview from './preview.js';
import * as quickDelete from './delete.js';
import * as preset from './preset.js';
import * as summary from './summary.js';
import * as jump from './jump.js';
import * as persona from './persona.js';
import * as context from './context.js';
import * as writer from './writer.js';
import * as chatNav from './navigator.js';

const MODULES = { formatter, characters, lorebook, preview, quickDelete, preset, summary, jump, persona, context, writer, chatNav };

// kind: 'panel' opens a panel (only one exclusive panel at a time), 'action' runs once, 'switch' flips a setting.
const GROUPS = [
    [
        { kind: 'panel', icon: 'fa-users', label: 'Characters', mod: characters },
        { kind: 'panel', icon: 'fa-id-badge', label: 'Personas', mod: persona },
        { kind: 'panel', icon: 'fa-book-open', label: 'Lorebook', mod: lorebook },
        { kind: 'panel', icon: 'fa-sliders', label: 'Preset', mod: preset },
        { kind: 'panel', icon: 'fa-bell', label: 'Summary', mod: summary, badge: () => (summary.status().due ? String(summary.status().count) : null) },
        { kind: 'panel', icon: 'fa-compass', label: 'Chat navigator', mod: chatNav },
    ],
    [
        { kind: 'action', icon: 'fa-wand-magic-sparkles', label: 'Format last message', run: () => formatter.formatLastMessage() },
        { kind: 'panel', icon: 'fa-feather-pointed', label: 'Impersonate & enhance', mod: writer },
        { kind: 'panel', icon: 'fa-eye', label: 'Input preview', mod: preview, exclusive: false },
        { kind: 'switch', icon: 'fa-pen-nib', label: 'Auto-format', get: () => formatter.getOption('enabled'), set: (v) => formatter.setOption('enabled', v) },
        { kind: 'switch', icon: 'fa-robot', label: 'Format AI replies', get: () => formatter.getOption('formatAi'), set: (v) => formatter.setOption('formatAi', v) },
        { kind: 'switch', icon: 'fa-quote-right', label: 'Auto-close symbols', get: () => formatter.getOption('autoPair'), set: (v) => formatter.setOption('autoPair', v) },
    ],
    [
        { kind: 'panel', icon: 'fa-gauge-high', label: 'Context details', mod: context, exclusive: false },
        { kind: 'action', icon: 'fa-angles-up', label: 'Jump to first message', run: () => jump.toTop() },
        { kind: 'action', icon: 'fa-angles-down', label: 'Jump to latest message', run: () => jump.toBottom() },
        { kind: 'switch', icon: 'fa-trash-can', label: 'Delete buttons', get: () => quickDelete.isEnabled(), set: (v) => quickDelete.setEnabled(v) },
    ],
];

const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
};

const fail = (label, error) => {
    console.error(`[Quick Tools] ${label}`, error);
    globalThis.toastr?.error(`${label} failed. See the console.`, 'Quick Tools');
};

// Hub settings (menu size). Small is the default.
const SETTINGS_KEY = 'qol_hub';
function settings() {
    const store = SillyTavern.getContext().extensionSettings;
    store[SETTINGS_KEY] ??= {};
    if (!['s', 'm', 'l'].includes(store[SETTINGS_KEY].menuSize)) store[SETTINGS_KEY].menuSize = 's';
    return store[SETTINGS_KEY];
}

let menu;
let hubButton;

function applyMenuSize() {
    if (!menu) return;
    menu.classList.remove('qol-size-s', 'qol-size-m', 'qol-size-l');
    menu.classList.add(`qol-size-${settings().menuSize}`);
}

const isOpen = () => !menu.hidden;

function closeMenu() {
    menu.hidden = true;
    hubButton.classList.remove('qol-on');
}

function place() {
    const form = document.querySelector('#send_form');
    if (!form) return;
    const top = form.getBoundingClientRect().top;
    menu.style.bottom = `${Math.max(0, window.innerHeight - top) + 6}px`;
    menu.style.maxHeight = `${Math.max(180, top - 16)}px`;
}

function openItem(item) {
    try {
        if (item.kind === 'panel') {
            if (item.exclusive !== false) {
                for (const group of GROUPS) {
                    for (const other of group) {
                        if (other.kind === 'panel' && other.exclusive !== false && other.mod !== item.mod && other.mod.isOpen?.()) other.mod.close();
                    }
                }
            }
            item.mod.toggle();
        } else if (item.kind === 'action') {
            item.run();
        }
    } catch (error) {
        fail(item.label, error);
    }
}

function renderRow(item) {
    const row = el('div', { className: 'qol-row', tabIndex: 0, role: 'button' },
        el('i', { className: `fa-solid ${item.icon}` }),
        el('span', { textContent: item.label }));
    const badge = item.badge?.();
    if (badge) row.append(el('span', { className: 'qol-badge', textContent: badge }));

    if (item.kind === 'switch') {
        const on = Boolean(item.get());
        const pill = el('span', { className: 'qol-switch' });
        row.setAttribute('role', 'switch');
        row.setAttribute('aria-checked', String(on));
        row.append(pill);
        row.addEventListener('click', () => {
            try {
                item.set(!item.get());
            } catch (error) {
                fail(item.label, error);
            }
            row.setAttribute('aria-checked', String(Boolean(item.get())));
        });
    } else {
        if (item.kind === 'panel' && item.mod.isOpen?.()) row.classList.add('qol-active');
        row.addEventListener('click', () => {
            closeMenu();
            openItem(item);
        });
    }
    row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); }
    });
    return row;
}

function renderMenu() {
    const parts = [];
    GROUPS.forEach((group, index) => {
        if (index) parts.push(el('hr', { className: 'qol-sep' }));
        parts.push(...group.map(renderRow));
    });
    menu.replaceChildren(...parts);
}

function toggleMenu() {
    if (isOpen()) return closeMenu();
    renderMenu();
    place();
    menu.hidden = false;
    hubButton.classList.add('qol-on');
}

function build() {
    const bar = document.querySelector('#leftSendForm');
    if (!bar || document.querySelector('#qol_hub_menu')) return;

    hubButton = el('div', {
        id: 'qol_hub_button',
        className: 'qol-hub-ui fa-solid fa-toolbox interactable',
        title: 'Quick Tools',
        tabIndex: 0,
        role: 'button',
    });
    menu = el('div', { id: 'qol_hub_menu', className: 'qol-hub-ui qol-menu', hidden: true, role: 'menu' });
    bar.append(hubButton);
    document.body.append(menu);
    applyMenuSize();

    hubButton.addEventListener('click', toggleMenu);
    hubButton.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleMenu(); }
    });
    // Taps inside the menu must not count as "outside" clicks for SillyTavern's own drawers.
    for (const type of ['mousedown', 'touchstart']) menu.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    document.addEventListener('mousedown', (e) => {
        if (isOpen() && !e.target.closest?.('.qol-hub-ui')) closeMenu();
    });
    document.addEventListener('touchstart', (e) => {
        if (isOpen() && !e.target.closest?.('.qol-hub-ui')) closeMenu();
    }, { passive: true });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) closeMenu(); });
    window.addEventListener('resize', () => { if (isOpen()) place(); });
    // Summary Bell reminder, when its bell lives inside this hub.
    const applyDue = (info) => hubButton.classList.toggle('qol-due', Boolean(info.due && info.hub));
    document.addEventListener('qol:summary', (e) => applyDue(e.detail));
    applyDue(summary.status());
}

// One settings drawer for everything. The tools' own drawers are moved inside it.
function buildSettings() {
    const host = document.querySelector('#extensions_settings2') || document.querySelector('#extensions_settings');
    if (!host || document.querySelector('#qol_settings')) return;
    const content = el('div', { className: 'inline-drawer-content' });
    host.append(el('div', { id: 'qol_settings', className: 'inline-drawer' },
        el('div', { className: 'inline-drawer-toggle inline-drawer-header' },
            el('b', { textContent: 'Quick Tools: QoL' }),
            el('div', { className: 'inline-drawer-icon fa-solid fa-circle-chevron-down down' })),
        content));
    const size = el('select', { className: 'text_pole' });
    for (const [value, label] of [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']]) size.append(new Option(label, value));
    size.value = settings().menuSize;
    size.addEventListener('change', () => {
        settings().menuSize = size.value;
        SillyTavern.getContext().saveSettingsDebounced();
        applyMenuSize();
        if (menu && isOpen()) place();
    });
    content.append(el('div', { className: 'qol-section' },
        el('div', { className: 'qol-section-title', textContent: 'Menu' }),
        el('label', {}, 'Menu size', size)));

    // Show each tool's settings directly (no extra drawer to open), under its own title.
    const sections = [['.ndf-settings', 'Narration & Dialogue Formatter'], ['.qd-settings', 'Quick Delete'], ['#sb_settings', 'Summary Bell']];
    for (const [selector, title] of sections) {
        const node = document.querySelector(selector);
        const inner = node?.querySelector('.inline-drawer-content');
        if (!node || !inner) continue;
        const id = node.id;
        const box = el('div', { className: 'qol-section' }, el('div', { className: 'qol-section-title', textContent: title }), ...inner.childNodes);
        node.remove();
        if (id) box.id = id; // keeps Summary Bell's own styling
        content.append(box);
    }
}

let started = false;

function start() {
    if (started) return;
    started = true;
    jQuery(() => {
        for (const [name, mod] of Object.entries(MODULES)) {
            try {
                mod.init?.();
            } catch (error) {
                fail(`${name} could not start`, error);
            }
        }
        buildSettings();
        build();
    });
}

// Safe to call more than once. SillyTavern calls the hooks named in manifest.json.
export function onActivate() { start(); }
export function onEnable() { start(); }

start();
