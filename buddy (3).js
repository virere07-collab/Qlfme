// Chat buddy: chibi companions that animate (up to 9 frames) every time a message is sent or received.
import { el, btn, bar, control } from './shared.js';

const ctx = () => SillyTavern.getContext();
const save = () => ctx().saveSettingsDebounced();
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const newPreset = (name) => ({ name, frames: [], size: 90, opacity: 100, x: 0.03, lift: 0, walk: 0, speed: 180 });

function settings() {
    const all = ctx().extensionSettings;
    all.qt_buddy ??= { show: true, list: [] };
    return all.qt_buddy;
}
const active = (b) => b.presets[b.active] ?? b.presets[0];
// Top edge of the input bar, which moves with the keyboard.
const floor = () => document.querySelector('#send_form')?.getBoundingClientRect().top ?? innerHeight;
const live = new Map(); // buddy id -> { img, frame, steps, timer }
let panel, selected, quick = false;

function place(b) {
    const node = live.get(b.id);
    const p = active(b);
    const room = Math.max(1, innerWidth - p.size);
    Object.assign(node.img.style, {
        width: `${p.size}px`, height: `${p.size}px`, opacity: p.opacity / 100,
        left: `${(p.x * room + node.steps * p.walk) % room}px`,
        top: `${Math.max(0, floor() - p.size - (p.lift ?? 0))}px`,
    });
}

// Drag a buddy to move it; tap it for the quick menu. The buddy itself is the live preview.
function interact(img, id) {
    let start = null;
    for (const type of ['mousedown', 'touchstart', 'click']) img.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    img.addEventListener('pointerdown', (e) => {
        img.setPointerCapture(e.pointerId);
        start = { x: e.clientX, y: e.clientY, left: img.offsetLeft, top: img.offsetTop, moved: false };
    });
    img.addEventListener('pointermove', (e) => {
        if (!start) return;
        const dx = e.clientX - start.x, dy = e.clientY - start.y;
        if (!start.moved && Math.hypot(dx, dy) < 6) return;
        start.moved = true;
        const p = active(settings().list.find((b) => b.id === id));
        p.x = Math.min(1, Math.max(0, (start.left + dx) / Math.max(1, innerWidth - p.size)));
        p.lift = Math.round(floor() - p.size - (start.top + dy));
        live.get(id).steps = 0;
        sync();
    });
    img.addEventListener('pointerup', () => {
        if (!start) return;
        if (start.moved) { save(); render(); } else { selected = id; quick = true; panel.hidden = false; render(); }
        start = null;
    });
    img.addEventListener('pointercancel', () => { start = null; });
}

function sync() {
    const s = settings();
    for (const [id, node] of live) {
        const b = s.list.find((x) => x.id === id);
        if (s.show && b?.on && active(b).frames.length) continue;
        clearInterval(node.timer);
        node.img.remove();
        live.delete(id);
    }
    if (!s.show) return;
    for (const b of s.list) {
        if (!b.on || !active(b).frames.length) continue;
        let node = live.get(b.id);
        if (!node) {
            const img = el('img', { alt: b.name, draggable: false });
            img.style.cssText = 'position:fixed;z-index:2998;object-fit:contain;cursor:pointer;touch-action:none;transition:left .4s';
            document.body.append(img);
            node = { img, frame: 0, steps: 0, timer: 0 };
            interact(img, b.id);
            live.set(b.id, node);
        }
        const { frames } = active(b);
        const src = frames[node.frame % frames.length] ?? frames[0];
        if (node.img.getAttribute('src') !== src) node.img.src = src;
        place(b);
    }
}

// Typewriter: every keystroke shows the next frame, deleting steps back.
function tick(direction, empty) {
    for (const b of settings().list) {
        const node = live.get(b.id);
        if (!node) continue;
        const { frames } = active(b);
        clearInterval(node.timer);
        node.frame = (node.frame + direction + frames.length) % frames.length;
        node.steps = Math.max(0, node.steps + direction);
        if (empty) node.frame = node.steps = 0; // back to the start
        node.img.src = frames[node.frame];
        place(b);
    }
}

function play() {
    for (const b of settings().list) {
        const node = live.get(b.id);
        if (!node) continue;
        const { frames, speed } = active(b);
        clearInterval(node.timer);
        node.steps = 0; // sending also returns it to the start
        node.frame = 0;
        place(b);
        node.timer = setInterval(() => {
            node.frame++;
            node.img.src = frames[node.frame] ?? frames[0];
            if (node.frame >= frames.length) clearInterval(node.timer);
        }, speed);
    }
}

// Images are stored as files on the SillyTavern server, so settings stay small and GIFs keep moving.
async function upload(file) {
    const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
    const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
    const response = await fetch('/api/files/upload', { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify({ name: `buddy-${uid()}.${ext}`, data }) });
    if (!response.ok) throw new Error(`Could not upload ${file.name}.`);
    return (await response.json()).path;
}

// Removes images from the server once no buddy uses them.
function discard(paths) {
    const used = new Set(settings().list.flatMap((b) => b.presets.flatMap((p) => p.frames)));
    for (const path of new Set(paths)) {
        if (used.has(path)) continue;
        fetch('/api/files/delete', { method: 'POST', headers: ctx().getRequestHeaders(), body: JSON.stringify({ path }) })
            .catch((error) => console.warn('[Buddy] could not delete', path, error));
    }
}

function update() { save(); sync(); render(); }

function render() {
    if (!panel || panel.hidden) return;
    const s = settings();
    const b = s.list.find((x) => x.id === selected) ?? s.list[0];
    selected = b?.id;
    const nodes = [
        bar(btn('+ Buddy', () => { const n = { id: uid(), name: `Buddy ${s.list.length + 1}`, on: true, active: 0, presets: [newPreset('Default')] }; s.list.push(n); selected = n.id; update(); }),
            btn('✕', () => { panel.hidden = true; })),
        control('Show all buddies', s.show, (v) => { s.show = v; save(); sync(); }),
        bar(...s.list.map((x) => btn(x === b ? `● ${x.name}` : x.name, () => { selected = x.id; render(); }))),
    ];
    if (b) {
        const p = active(b);
        const picker = el('select', { className: 'text_pole' }, ...b.presets.map((x, i) => el('option', { value: i, textContent: x.name })));
        picker.value = b.active;
        picker.addEventListener('change', () => { b.active = Number(picker.value); update(); });
        const file = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
        file.addEventListener('change', async () => {
            try {
                for (const f of [...file.files].slice(0, 9 - p.frames.length)) p.frames.push(await upload(f));
            } catch (error) { globalThis.toastr?.error(error.message); }
            update();
        });
        const set = (key, factor = 1) => (v) => { p[key] = v / factor; save(); sync(); };
        nodes.push(
            control('Show this buddy', b.on, (v) => { b.on = v; save(); sync(); }),
            picker,
            bar(btn('+ Preset', () => { b.presets.push(newPreset(`Preset ${b.presets.length + 1}`)); b.active = b.presets.length - 1; update(); }),
                btn('Rename', async () => { const name = await ctx().Popup.show.input('Buddy name', '', b.name); if (name) { b.name = name; update(); } }),
                btn('Rename preset', async () => { const name = await ctx().Popup.show.input('Preset name', '', p.name); if (name) { p.name = name; update(); } }),
                btn('Delete preset', () => { if (b.presets.length > 1) { const [gone] = b.presets.splice(b.active, 1); b.active = 0; update(); discard(gone.frames); } }),
                btn('Delete buddy', async () => { if (await ctx().Popup.show.confirm('Delete buddy?', b.name)) { s.list.splice(s.list.indexOf(b), 1); update(); discard(b.presets.flatMap((x) => x.frames)); } })),
            bar(btn(`Add frames (${p.frames.length}/9)`, () => file.click()), btn('Play', play)), file,
            bar(...p.frames.map((src, i) => {
                const thumb = el('img', { src, title: 'Tap to remove', style: 'width:44px;height:44px;object-fit:contain;cursor:pointer' });
                thumb.addEventListener('click', () => { const gone = p.frames.splice(i, 1); update(); discard(gone); });
                return thumb;
            })),
            control('Size', p.size, set('size'), 30, 300),
            control('Opacity', p.opacity, set('opacity'), 10, 100),
            control('X', p.x * 100, set('x', 100), 0, 100),
            control('Y (above input bar)', p.lift ?? 0, set('lift'), -100, 600),
            control('Walk per letter (px)', p.walk, set('walk'), 0, 60),
            control('Frame time (ms)', p.speed, set('speed'), 60, 600),
        );
    }
    if (quick && b) {
        const p = active(b);
        const picker = el('select', { className: 'text_pole' }, ...b.presets.map((x, i) => el('option', { value: i, textContent: x.name })));
        picker.value = b.active;
        picker.addEventListener('change', () => { b.active = Number(picker.value); update(); });
        const set = (key) => (v) => { p[key] = v; save(); sync(); };
        panel.replaceChildren(
            bar(btn('Play', play), btn('Hide', () => { b.on = false; panel.hidden = true; save(); sync(); }),
                btn('More', () => { quick = false; render(); }), btn('✕', () => { panel.hidden = true; })),
            picker, control('Size', p.size, set('size'), 30, 300), control('Opacity', p.opacity, set('opacity'), 10, 100),
            control('X', p.x * 100, (v) => { p.x = v / 100; live.get(b.id) && (live.get(b.id).steps = 0); save(); sync(); }, 0, 100),
            control('Y (above input bar)', p.lift ?? 0, set('lift'), -100, 600),
            control('Walk per letter (px)', p.walk, set('walk'), 0, 60),
            control('Frame time (ms)', p.speed, set('speed'), 60, 600));
        return;
    }
    panel.replaceChildren(...nodes);
}

export function init() {
    if (document.querySelector('#qt_buddy_panel')) return;
    panel = el('div', { id: 'qt_buddy_panel', hidden: true });
    panel.style.cssText = 'position:fixed;top:44px;left:8px;right:8px;max-height:55vh;overflow:auto;z-index:3500;padding:10px;border-radius:12px;background:var(--SmartThemeBlurTintColor,#111);color:var(--SmartThemeBodyColor,#eee);border:1px solid var(--SmartThemeBorderColor,#444)';
    for (const type of ['mousedown', 'touchstart', 'click']) panel.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    document.body.append(panel);
    document.querySelector('#extensions_settings2')?.append(btn('Chat buddies', () => { quick = false; panel.hidden = false; render(); }));
    const { eventSource, eventTypes } = ctx();
    for (const name of ['MESSAGE_SENT', 'MESSAGE_RECEIVED']) eventSource.on(eventTypes[name], play);
    eventSource.on(eventTypes.CHAT_CHANGED, () => { for (const node of live.values()) node.steps = 0; sync(); });
    document.addEventListener('input', (e) => {
        if (e.target.matches?.('#send_textarea, #curEditTextarea')) tick(e.inputType?.startsWith('delete') ? -1 : 1, !e.target.value);
    }, true);
    if (eventTypes.MESSAGE_DELETED) eventSource.on(eventTypes.MESSAGE_DELETED, play);
    addEventListener('resize', sync);
    window.visualViewport?.addEventListener('resize', sync);
    const form = document.querySelector('#send_form');
    if (form) new ResizeObserver(sync).observe(form);
    document.addEventListener('focusin', () => setTimeout(sync, 300));
    document.addEventListener('focusout', () => setTimeout(sync, 300));
    sync();
}
