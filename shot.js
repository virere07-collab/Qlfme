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

async function open(index) {
    const chat = ctx().chat;
    const values = await form('Screenshot messages', [['from', 'From #', index], ['to', 'To #', index],
        ['mode', 'Style (double-tap to leave the exact view)', 'exact', [['exact', 'Exact: my theme, I take the screenshot'], ['image', 'Image: saved for me, simpler look']]]]);
    if (!values) return;
    if (values.mode === 'exact') return cleanView(Number(values.from) || 0, Number(values.to) || 0);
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
