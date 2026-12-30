// Screenshot mode: draws the chosen messages as clean images, with no buttons or bars.
import { el, form } from './shared.js';

const ctx = () => SillyTavern.getContext();
const W = 1080, PAD = 48, LINE = 46, PAGE = 2400;
let theme;
const font = (italic, bold) => `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}32px ${theme.font}`;

// Colors and font come from the SillyTavern theme in use.
function readTheme() {
    const css = getComputedStyle(document.documentElement);
    const get = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    return {
        text: get('--SmartThemeBodyColor', '#e6e6e6'), em: get('--SmartThemeEmColor', '#a9adb5'),
        quote: get('--SmartThemeQuoteColor', '#6cb4f0'), back: get('--SmartThemeBlurTintColor', '#101114'),
        font: getComputedStyle(document.body).fontFamily || 'sans-serif',
    };
}

const loadImage = (src) => new Promise((resolve) => {
    if (!src) return resolve(null);
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
});

// Splits text into words, remembering *italic* narration and "quoted" speech.
function words(text) {
    let italic = false, quote = false, bold = false;
    return text.replace(/<[^>]*>/g, '').split('\n').map((line) => line.split(/(\s+|\*+|["“”])/).flatMap((part) => {
        if (!part) return [];
        if (/^\*+$/.test(part)) { if (part.length !== 2) italic = !italic; if (part.length >= 2) bold = !bold; return []; }
        const isQuote = /^["“”]$/.test(part);
        const out = { text: part, italic, bold, quote: quote || isQuote };
        if (isQuote) quote = !quote;
        return [out];
    }));
}

function layout(g, messages, avatars) {
    const items = []; // { h, draw(y) }
    for (const [n, m] of messages.entries()) {
        items.push({ h: 110, draw: (y) => {
            const image = avatars[n];
            if (image) {
                const side = Math.min(image.width, image.height);
                g.save();
                g.beginPath();
                g.arc(PAD + 44, y + 52, 44, 0, Math.PI * 2);
                g.clip();
                g.drawImage(image, (image.width - side) / 2, 0, side, side, PAD, y + 8, 88, 88);
                g.restore();
            }
            g.font = font(false, true);
            g.fillStyle = theme.text;
            g.fillText(m.name, PAD + (image ? 108 : 0), y + 64);
        } });
        for (const paragraph of words(String(m.extra?.display_text ?? m.mes))) {
            let line = [], x = 0;
            const flush = () => {
                const parts = line;
                items.push({ h: parts.length ? LINE : LINE / 2, draw: (y) => {
                    for (const p of parts) {
                        g.font = font(p.italic, p.bold);
                        g.fillStyle = p.quote ? theme.quote : p.italic ? theme.em : theme.text;
                        g.fillText(p.text, PAD + p.x, y + 34);
                    }
                } });
                line = []; x = 0;
            };
            for (const word of paragraph) {
                g.font = font(word.italic, word.bold);
                const width = g.measureText(word.text).width;
                if (x + width > W - PAD * 2 && line.length) flush();
                if (!line.length && !word.text.trim()) continue;
                line.push({ ...word, x });
                x += width;
            }
            flush();
        }
        items.push({ h: 30, draw: () => {} });
    }
    return items;
}

function render(messages, avatars) {
    const canvas = el('canvas', { width: W, height: PAGE });
    const g = canvas.getContext('2d');
    const pages = [[]];
    let used = PAD;
    for (const item of layout(g, messages, avatars)) {
        if (used + item.h > PAGE - PAD) { pages.push([]); used = PAD; }
        pages.at(-1).push({ ...item, y: used });
        used += item.h;
    }
    return pages.map((page) => {
        const last = page.at(-1);
        canvas.height = last ? last.y + last.h + PAD : PAGE;
        g.fillStyle = '#000';
        g.fillRect(0, 0, W, canvas.height);
        g.fillStyle = theme.back;
        g.fillRect(0, 0, W, canvas.height);
        for (const item of page) item.draw(item.y);
        return canvas.toDataURL('image/png');
    });
}

// Exact look: the real chat stays as it is, everything around it is hidden.
function cleanView(from, to) {
    const style = el('style', { textContent: `
        #top-bar, #top-settings-holder, #form_sheld, .mes_buttons, .mes_edit_buttons, .qd-button, .swipe_left, .swipeRightBlock, .swipe_right,
        #show_more_messages, #qci_bubble, #qci_panel, #sb_bell, #qt_newchat, .qps-ui, #toast-container, .qt-hide { display: none !important; }` });
    const shown = [...document.querySelectorAll('#chat .mes')].filter((mes) => {
        const id = Number(mes.getAttribute('mesid'));
        const keep = id >= from && id <= to;
        mes.classList.toggle('qt-hide', !keep);
        return keep;
    });
    const restore = () => document.querySelectorAll('.qt-hide').forEach((mes) => mes.classList.remove('qt-hide'));
    if (!shown.length) {
        restore();
        return globalThis.toastr?.warning('Those messages are not loaded in the chat yet. Scroll up to load them first.');
    }
    document.head.append(style);
    shown[0].scrollIntoView();
    let last = 0;
    const exit = () => {
        const now = Date.now();
        if (now - last < 400) {
            style.remove();
            restore();
            document.removeEventListener('click', exit, true);
        }
        last = now;
    };
    document.addEventListener('click', exit, true);
}

// Automatic capture of the real messages, so theme and custom CSS are kept.
async function capture(from, to) {
    const { domToCanvas } = await import('https://cdn.jsdelivr.net/npm/modern-screenshot@4.6.0/+esm');
    const nodes = [...document.querySelectorAll('#chat .mes')].filter((m) => {
        const id = Number(m.getAttribute('mesid'));
        return id >= from && id <= to;
    });
    if (!nodes.length) throw new Error('Those messages are not loaded. Scroll up first.');
    const height = nodes.reduce((sum, n) => sum + n.offsetHeight, 0);
    const scale = Math.min(2, 16000 / height);
    const skip = '.mes_buttons, .mes_edit_buttons, .qd-button, .swipe_left, .swipeRightBlock, .swipe_right';
    const parts = [];
    for (const node of nodes) {
        parts.push(await domToCanvas(node, { scale, filter: (n) => !(n.matches && n.matches(skip)) }));
    }
    const out = el('canvas', { width: Math.max(...parts.map((p) => p.width)), height: parts.reduce((s, p) => s + p.height, 0) });
    const g = out.getContext('2d');
    theme = readTheme();
    for (const color of ['#000', theme.back]) { g.fillStyle = color; g.fillRect(0, 0, out.width, out.height); }
    let y = 0;
    for (const part of parts) { g.drawImage(part, 0, y); y += part.height; }
    return out;
}

// Crop and censor brush.
async function editor(source) {
    const canvas = el('canvas', { width: source.width, height: source.height, style: 'width:100%;touch-action:none;border:1px solid #555' });
    const g = canvas.getContext('2d');
    let image = el('canvas', { width: source.width, height: source.height });
    image.getContext('2d').drawImage(source, 0, 0);
    const history = [];
    let mode = 'scroll', brush = 30, start = null, box = null;
    const paint = () => {
        canvas.width = image.width;
        canvas.height = image.height;
        g.drawImage(image, 0, 0);
        if (box) { g.strokeStyle = '#ffcc33'; g.lineWidth = 6; g.strokeRect(...box); }
    };
    const keep = () => {
        const copy = el('canvas', { width: image.width, height: image.height });
        copy.getContext('2d').drawImage(image, 0, 0);
        history.push(copy);
        if (history.length > 5) history.shift();
    };
    const point = (e) => {
        const r = canvas.getBoundingClientRect();
        return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height];
    };
    const line = (a, b) => {
        const c = image.getContext('2d');
        Object.assign(c, { strokeStyle: '#000', lineCap: 'round', lineWidth: brush * image.width / canvas.clientWidth });
        c.beginPath(); c.moveTo(...a); c.lineTo(...b); c.stroke();
        paint();
    };
    canvas.addEventListener('pointerdown', (e) => {
        if (mode === 'scroll') return;
        canvas.setPointerCapture(e.pointerId);
        start = point(e);
        if (mode === 'censor') { keep(); line(start, start); }
    });
    canvas.addEventListener('pointermove', (e) => {
        if (!start) return;
        const now = point(e);
        if (mode === 'censor') { line(start, now); start = now; return; }
        box = [Math.min(start[0], now[0]), Math.min(start[1], now[1]), Math.abs(now[0] - start[0]), Math.abs(now[1] - start[1])];
        paint();
    });
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => { start = null; });

    const status = el('small', { textContent: 'Mode: scroll' });
    const tool = (text, fn) => {
        const b = el('button', { type: 'button', className: 'menu_button', textContent: text });
        b.addEventListener('click', fn);
        return b;
    };
    const setMode = (next) => { mode = next; box = null; canvas.style.touchAction = next === 'scroll' ? 'auto' : 'none'; status.textContent = `Mode: ${next}`; paint(); };
    const size = el('input', { type: 'range', min: 10, max: 80, value: brush });
    size.addEventListener('input', () => { brush = Number(size.value); });
    const result = el('img', { style: 'width:100%' });
    const tools = el('div', { style: 'position:sticky;top:0;z-index:1;display:flex;flex-wrap:wrap;gap:4px;background:var(--SmartThemeBlurTintColor,#111)' },
        tool('Scroll', () => setMode('scroll')), tool('Censor', () => setMode('censor')), tool('Crop', () => setMode('crop')),
        tool('Apply crop', () => {
            if (!box || box[2] < 20 || box[3] < 20) return;
            keep();
            const next = el('canvas', { width: box[2], height: box[3] });
            next.getContext('2d').drawImage(image, ...box, 0, 0, box[2], box[3]);
            image = next; box = null; paint();
        }),
        tool('Undo', () => { if (history.length) { image = history.pop(); box = null; paint(); } }),
        tool('Save', () => {
            box = null; paint();
            const url = image.toDataURL('image/png');
            result.src = url;
            el('a', { href: url, download: `chat-${Date.now()}.png` }).click();
            status.textContent = 'Saved. If nothing downloaded, long-press the picture at the bottom.';
        }),
        size, status);
    paint();
    await new (ctx().Popup)(el('div', {}, tools, canvas, result), ctx().POPUP_TYPE.TEXT, '', { okButton: 'Close', allowVerticalScrolling: true, large: true }).show();
}

async function open(index) {
    const chat = ctx().chat;
    const values = await form('Screenshot messages', [['from', 'From #', index], ['to', 'To #', index],
        ['mode', 'Style (double-tap to leave the exact view)', 'auto', [['auto', 'Automatic: capture, then crop or censor'], ['exact', 'Manual: I take the screenshot'], ['image', 'Simple drawn image']]]]);
    if (!values) return;
    if (values.mode === 'exact') return cleanView(Number(values.from) || 0, Number(values.to) || 0);
    if (values.mode === 'auto') {
        try {
            globalThis.toastr?.info('Capturing…');
            return await editor(await capture(Number(values.from) || 0, Number(values.to) || 0));
        } catch (error) {
            console.error('[Screenshot]', error);
            return globalThis.toastr?.error(`Automatic capture failed: ${error.message}. Try Manual.`);
        }
    }
    const picked = chat.slice(Math.max(0, Number(values.from) || 0), (Number(values.to) || 0) + 1).filter((m) => !m.is_system);
    if (!picked.length) return globalThis.toastr?.warning('No messages in that range.');
    theme = readTheme();
    // Use the avatar shown in the chat; messages that are not on screen get none.
    const avatars = await Promise.all(picked.map((m) => loadImage(document.querySelector(`#chat .mes[mesid="${chat.indexOf(m)}"] .avatar img`)?.src)));
    const images = render(picked, avatars);
    const content = el('div', {}, ...images.flatMap((src, i) => [
        el('img', { src, style: 'width:100%;margin-bottom:4px' }),
        el('a', { href: src, download: `chat-${values.from}-${values.to}-${i + 1}.png`, textContent: `Save page ${i + 1}`, className: 'menu_button' }),
    ]));
    await new (ctx().Popup)(content, ctx().POPUP_TYPE.TEXT, '', { okButton: 'Close', allowVerticalScrolling: true }).show();
}

export function init() {
    const chat = document.querySelector('#chat');
    if (!chat || chat.dataset.qtShot) return;
    chat.dataset.qtShot = '1';
    const add = () => {
        for (const target of chat.querySelectorAll('.mes .mes_buttons')) {
            if (!target.querySelector('.qt-shot')) target.prepend(el('div', { className: 'qt-shot mes_button fa-solid fa-camera', title: 'Screenshot' }));
        }
    };
    document.addEventListener('click', (e) => {
        const button = e.target.closest?.('.qt-shot');
        if (!button) return;
        e.stopPropagation();
        open(Number(button.closest('.mes').getAttribute('mesid')));
    }, true);
    new MutationObserver(add).observe(chat, { childList: true, subtree: true });
    add();
}
