// Quick copy: one button on every message, copies the raw text exactly as written.
const ctx = () => SillyTavern.getContext();

async function copy(text) {
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        // http:// connections have no clipboard API.
        const area = Object.assign(document.createElement('textarea'), { value: text });
        document.body.append(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        if (!ok) throw new Error('copy failed');
    }
}

function addButtons() {
    for (const mes of document.querySelectorAll('#chat .mes')) {
        const target = mes.querySelector('.mes_buttons');
        if (!target || target.querySelector('.qt-copy')) continue;
        target.prepend(Object.assign(document.createElement('div'), { className: 'qt-copy mes_button fa-solid fa-copy', title: 'Quick copy' }));
    }
}

export function init() {
    const chat = document.querySelector('#chat');
    if (!chat || chat.dataset.qtCopy) return;
    chat.dataset.qtCopy = '1';
    // Capture phase, so themes cannot swallow the tap.
    document.addEventListener('click', async (event) => {
        const button = event.target.closest?.('.qt-copy');
        if (!button) return;
        event.stopPropagation();
        const text = ctx().chat[Number(button.closest('.mes').getAttribute('mesid'))]?.mes;
        if (text === undefined) return;
        try {
            await copy(text);
            globalThis.toastr?.success('Copied.');
        } catch {
            globalThis.toastr?.error('Could not copy.');
        }
    }, true);
    new MutationObserver(addButtons).observe(chat, { childList: true, subtree: true });
    addButtons();
}
