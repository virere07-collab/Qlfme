// Jump to the first or the latest message of the current chat.
const ctx = () => SillyTavern.getContext();
const chat = () => document.getElementById('chat');
const firstMessage = () => chat()?.querySelector('.mes[mesid="0"]');
const moreButton = () => document.querySelector('#show_more_messages');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const notify = (type, text) => globalThis.toastr?.[type](text, 'Quick Tools');

export function init() {}

export function toBottom() {
    const box = chat();
    if (!box) return;
    box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
}

export async function toTop() {
    const box = chat();
    if (!box || !box.querySelector('.mes')) return notify('info', 'There are no messages yet.');

    // SillyTavern only keeps the newest messages on screen, so older ones are loaded until message #0 exists.
    let loaded = 0;
    while (!firstMessage() && moreButton() && loaded < 300) {
        moreButton().click();
        loaded++;
        await sleep(120);
    }
    if (!firstMessage()) {
        try {
            await ctx().executeSlashCommandsWithOptions?.('/chat-jump 0');
        } catch (error) {
            console.warn('[Quick Tools] /chat-jump failed', error);
        }
    }
    const first = firstMessage();
    if (!first) return notify('warning', 'Could not load the first message.');
    first.scrollIntoView({ block: 'start', behavior: loaded ? 'auto' : 'smooth' });
}
