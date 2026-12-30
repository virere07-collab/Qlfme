// Deletion logic. Messages are removed only through SillyTavern's own deleteMessage().
const context = () => SillyTavern.getContext();

const chatKey = (c) => JSON.stringify([c.groupId ?? null, c.characterId ?? null, c.chatId ?? null]);

/** Returns why deleting is unsafe right now, or null. */
export function busyReason(allowEdit = false) {
    const c = context();
    const swipeState = c.swipe?.state?.();
    if (document.body.dataset.generating) return 'Wait for the reply to finish generating, or stop it.';
    if (swipeState && swipeState !== 'none') return 'Finish the current swipe first.';
    if (document.querySelector(allowEdit ? '.reasoning_edit_textarea' : '#curEditTextarea, .reasoning_edit_textarea')) return 'Finish or cancel the message edit first.';
    const bulk = document.querySelector('#dialogue_del_mes');
    if (bulk && getComputedStyle(bulk).display !== 'none') return 'Close SillyTavern\'s delete mode first.';
    return null;
}

/** Maps a rendered message to its index in the chat array, or null if they do not match. */
export function indexOfElement(element) {
    const raw = element.getAttribute('mesid');
    const id = Number(raw);
    const message = context().chat[id];
    if (!raw || !Number.isInteger(id) || !message) return null;
    if (element.getAttribute('is_user') !== String(Boolean(message.is_user))) return null;
    if (element.getAttribute('ch_name') !== String(message.name)) return null;
    return id;
}

/** Remembers exactly which chat and message the user is looking at. */
export function snapshot(index) {
    const c = context();
    return { index, key: chatKey(c), length: c.chat.length, message: c.chat[index], last: c.chat.at(-1) };
}

export function isSameChat(snap, expectedLength = snap.length) {
    const c = context();
    return chatKey(c) === snap.key
        && c.chat.length === expectedLength
        && (expectedLength <= snap.index || c.chat[snap.index] === snap.message);
}

/** Deletes every message from `start` to the end, newest first, then saves. */
export async function deleteTail(snap, start) {
    if (!isSameChat(snap) || context().chat.at(-1) !== snap.last) {
        throw new Error('The chat changed, so nothing was deleted.');
    }
    const reason = busyReason();
    if (reason) throw new Error(reason);

    let length = snap.length;
    while (length > start) {
        const c = context();
        if (chatKey(c) !== snap.key || c.chat.length !== length) {
            throw new Error('The chat changed during deletion, so it stopped. Check the chat before continuing.');
        }
        // (id, swipe index, ask confirmation, also delete tool calls): delete exactly this one message.
        await c.deleteMessage(length - 1, undefined, false, false);
        length--;
        if (chatKey(context()) === snap.key && context().chat.length !== length) {
            // deleteMessage() does nothing if the message is not rendered.
            if (context().chat.length > length) await context().saveChat();
            throw new Error('SillyTavern did not delete a message, so it stopped. Check the chat before continuing.');
        }
    }
    if (chatKey(context()) !== snap.key) {
        throw new Error('The chat was switched before saving finished. Reopen it and check.');
    }
    await context().saveChat();
}
