// Small helpers shared by the Quick Tools modules.
const ctx = () => SillyTavern.getContext();

export function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}
export function btn(text, onClick, title = '') {
    const node = el('button', { type: 'button', className: 'menu_button', textContent: text, title });
    node.addEventListener('click', onClick);
    return node;
}
export const bar = (...nodes) => el('div', { style: 'display:flex;flex-wrap:wrap;gap:4px;margin:4px 0' }, ...nodes);
export const native = (selector) => {
    const node = document.querySelector(selector);
    if (node) node.click();
    else globalThis.toastr?.warning('SillyTavern button not found in this version.', 'Quick Tools');
};

/** fields: [key, label, value, type ('text' | 'area' | array of [value, label])]. Returns values, or null if cancelled. */
export async function form(title, fields) {
    const { Popup, POPUP_TYPE, POPUP_RESULT } = ctx();
    const inputs = {};
    const rows = fields.map(([key, label, value, type = 'text']) => {
        let input;
        if (Array.isArray(type)) input = el('select', {}, ...type.map(([v, textContent]) => el('option', { value: v, textContent })));
        else if (type === 'area') input = el('textarea', { rows: 5 });
        else input = el('input', { type: 'text' });
        input.className = 'text_pole';
        input.value = value ?? '';
        inputs[key] = input;
        return el('label', { style: 'display:block;text-align:left' }, label, input);
    });
    const content = el('div', {}, el('h3', { textContent: title }), ...rows);
    const result = await new Popup(content, POPUP_TYPE.CONFIRM, '', { okButton: 'Save', cancelButton: 'Cancel', allowVerticalScrolling: true }).show();
    if (result !== POPUP_RESULT.AFFIRMATIVE) return null;
    return Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]));
}

/** A labelled slider or checkbox for settings areas. */
export function control(label, value, onChange, min, max) {
    const isBox = typeof value === 'boolean';
    const input = el('input', isBox ? { type: 'checkbox', checked: value } : { type: 'range', min, max, value });
    input.addEventListener('input', () => onChange(isBox ? input.checked : Number(input.value)));
    return el('label', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px' }, label, input);
}
