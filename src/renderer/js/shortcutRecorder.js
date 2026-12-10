'use strict';
const { shortcutFromEvent, normalizeShortcut, formatShortcut, MODIFIERS } = require('../../services/shortcuts');

function attachShortcutRecorder(input, onError) {
    let value = null;
    let recording = false;
    const display = () => {
        input.dataset.recording = String(recording);
        input.value = recording ? 'Press shortcut…' : formatShortcut(value);
        input.title = formatShortcut(value) || 'Click, then press a shortcut. Press Enter to start recording with the keyboard.';
    };
    const start = () => { if (!input.disabled) { recording = true; display(); } };
    input.readOnly = true;
    input.placeholder = 'Click to record';
    input.addEventListener('click', start);
    input.addEventListener('blur', () => { recording = false; display(); });
    input.addEventListener('keydown', event => {
        if (!recording) {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); start(); }
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        try {
            const captured = shortcutFromEvent(event);
            if (!captured) {
                if (!event.repeat) input.value = MODIFIERS.filter((_, i) =>
                    [event.ctrlKey, event.altKey, event.shiftKey, event.metaKey][i]).map(m =>
                    ({ control: 'Ctrl', alt: 'Alt', shift: 'Shift', command: 'Win' })[m]).join('+') + '+…';
                return;
            }
            value = captured;
            recording = false;
            display();
        } catch (error) { recording = false; display(); onError(error.message); }
    });
    return {
        set(shortcut) { value = normalizeShortcut(shortcut, { allowEmpty: true }); recording = false; display(); },
        get() { return value ? { key: value.key, modifiers: [...value.modifiers] } : null; }
    };
}
module.exports = { attachShortcutRecorder };
