// Floating "new chat" button: draggable, with adjustable size and transparency.
import { el, control, native } from './shared.js';

const ctx = () => SillyTavern.getContext();
const clamp = (v, max) => Math.min(Math.max(v, 0), Math.max(0, max));

function settings() {
    const all = ctx().extensionSettings;
    all.qt_newchat ??= { show: true, size: 40, opacity: 70, x: 0.9, y: 0.6 };
    return all.qt_newchat;
}

export function init() {
    if (document.querySelector('#qt_newchat')) return;
    const s = settings();
    const fab = el('div', { id: 'qt_newchat', className: 'fa-solid fa-comment-medical', title: 'New chat', tabIndex: 0 });
    fab.setAttribute('role', 'button');
    fab.style.cssText = 'position:fixed;z-index:3000;border-radius:50%;align-items:center;justify-content:center;cursor:pointer;touch-action:none;background:var(--SmartThemeBlurTintColor,#222);color:var(--SmartThemeBodyColor,#eee);border:1px solid var(--SmartThemeBorderColor,#555)';
    const apply = () => {
        Object.assign(fab.style, {
            display: s.show ? 'flex' : 'none', width: `${s.size}px`, height: `${s.size}px`, fontSize: `${s.size * 0.45}px`,
            opacity: s.opacity / 100, left: `${s.x * (innerWidth - s.size)}px`, top: `${s.y * (innerHeight - s.size)}px`,
        });
    };
    const set = (key) => (value) => { s[key] = value; apply(); ctx().saveSettingsDebounced(); };

    let start = null;
    fab.addEventListener('pointerdown', (e) => {
        fab.setPointerCapture(e.pointerId);
        start = { x: e.clientX, y: e.clientY, left: fab.offsetLeft, top: fab.offsetTop, moved: false };
    });
    fab.addEventListener('pointermove', (e) => {
        if (!start) return;
        const dx = e.clientX - start.x, dy = e.clientY - start.y;
        if (!start.moved && Math.hypot(dx, dy) < 6) return;
        start.moved = true;
        s.x = clamp(start.left + dx, innerWidth - s.size) / (innerWidth - s.size);
        s.y = clamp(start.top + dy, innerHeight - s.size) / (innerHeight - s.size);
        apply();
    });
    // SillyTavern asks for confirmation itself.
    const open = () => native('#option_start_new_chat');
    fab.addEventListener('pointerup', () => {
        if (!start) return;
        if (start.moved) ctx().saveSettingsDebounced(); else open();
        start = null;
    });
    fab.addEventListener('pointercancel', () => { start = null; });
    fab.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    document.body.append(fab);
    addEventListener('resize', apply);
    apply();

    const drawer = el('div', { className: 'inline-drawer' },
        el('div', { className: 'inline-drawer-toggle inline-drawer-header' }, el('b', { textContent: 'Floating new chat' }),
            el('div', { className: 'inline-drawer-icon fa-solid fa-circle-chevron-down down' })),
        el('div', { className: 'inline-drawer-content' },
            control('Show button', s.show, set('show')),
            control('Size', s.size, set('size'), 28, 72),
            control('Opacity', s.opacity, set('opacity'), 15, 100)));
    document.querySelector('#extensions_settings2')?.append(drawer);
}
