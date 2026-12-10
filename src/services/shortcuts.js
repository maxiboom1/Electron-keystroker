'use strict';

// Shared by configuration, the recorder and execution. Values are RobotJS key names.
const MODIFIERS = ['control', 'alt', 'shift', 'command'];
const NAMED_KEYS = new Set(['backspace', 'delete', 'enter', 'tab', 'escape', 'up', 'down', 'right', 'left',
    'home', 'end', 'pageup', 'pagedown', 'capslock', 'space', 'printscreen', 'insert', 'menu',
    'audio_mute', 'audio_vol_down', 'audio_vol_up', 'audio_play', 'audio_stop', 'audio_pause',
    'audio_prev', 'audio_next', 'audio_rewind', 'audio_forward', 'audio_repeat', 'audio_random',
    'numpad_lock', ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`),
    ...Array.from({ length: 10 }, (_, i) => `numpad_${i}`),
    'numpad_+', 'numpad_-', 'numpad_*', 'numpad_/', 'numpad_.',
    ...MODIFIERS, 'right_alt', 'left_control', 'right_control', 'right_shift',
    'lights_mon_up', 'lights_mon_down', 'lights_kbd_toggle', 'lights_kbd_up', 'lights_kbd_down']);
const CODES = { Backspace: 'backspace', Delete: 'delete', Enter: 'enter', NumpadEnter: 'enter',
    Tab: 'tab', Escape: 'escape', ArrowUp: 'up', ArrowDown: 'down', ArrowRight: 'right', ArrowLeft: 'left',
    Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown', CapsLock: 'capslock',
    Space: 'space', PrintScreen: 'printscreen', Insert: 'insert', ContextMenu: 'menu', NumLock: 'numpad_lock',
    NumpadAdd: 'numpad_+', NumpadSubtract: 'numpad_-', NumpadMultiply: 'numpad_*',
    NumpadDivide: 'numpad_/', NumpadDecimal: 'numpad_.', Backquote: '`', Minus: '-', Equal: '=',
    BracketLeft: '[', BracketRight: ']', Backslash: '\\', IntlBackslash: '\\', Semicolon: ';',
    Quote: "'", Comma: ',', Period: '.', Slash: '/', AudioVolumeMute: 'audio_mute',
    AudioVolumeDown: 'audio_vol_down', AudioVolumeUp: 'audio_vol_up', MediaPlayPause: 'audio_play',
    MediaStop: 'audio_stop', MediaTrackPrevious: 'audio_prev', MediaTrackNext: 'audio_next' };
const LABELS = { control: 'Ctrl', alt: 'Alt', shift: 'Shift', command: 'Win', escape: 'Esc',
    space: 'Space', enter: 'Enter', tab: 'Tab', backspace: 'Backspace', delete: 'Delete',
    pageup: 'Page Up', pagedown: 'Page Down', printscreen: 'Print Screen', capslock: 'Caps Lock',
    numpad_lock: 'Num Lock' };

function normalizeShortcut(value, { allowEmpty = false } = {}) {
    if (!value || !String(value.key || '').trim()) {
        if (allowEmpty) return null;
        throw new Error('Record a shortcut first.');
    }
    const key = String(value.key).trim().toLowerCase();
    if (!NAMED_KEYS.has(key) && !/^[\x21-\x7e]$/.test(key)) throw new Error(`Unsupported shortcut key: ${value.key}`);
    if (value.modifiers !== undefined && !Array.isArray(value.modifiers)) throw new Error('Invalid shortcut modifiers.');
    const modifiers = [...new Set((value.modifiers || []).filter(Boolean).map(m => String(m).toLowerCase()))];
    if (modifiers.some(m => !MODIFIERS.includes(m))) throw new Error('Use Ctrl, Alt, Shift or Win as modifiers.');
    return { key, modifiers: MODIFIERS.filter(m => modifiers.includes(m)) };
}

function shortcutFromEvent(event) {
    if (event.repeat || event.isComposing || /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/.test(event.code || event.key || '')) return null;
    const code = event.code || '';
    let key = CODES[code];
    if (/^Key[A-Z]$/.test(code)) key = code.slice(3).toLowerCase();
    else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
    else if (/^Numpad[0-9]$/.test(code)) key = `numpad_${code.slice(6)}`;
    else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code.toLowerCase();
    if (!key && !code) key = CODES[event.key] || (event.key === ' ' ? 'space' : event.key);
    if (!key) throw new Error('This key cannot be recorded. Choose another shortcut.');
    return normalizeShortcut({ key, modifiers: MODIFIERS.filter((m, i) =>
        [event.ctrlKey, event.altKey, event.shiftKey, event.metaKey][i]) });
}

function keyLabel(key) {
    return LABELS[key] || (key.startsWith('numpad_') ? `Num ${key.slice(7)}` :
        key.startsWith('audio_') ? key.slice(6).replaceAll('_', ' ') : key.toUpperCase());
}
function shortcutParts(value) {
    if (!value?.key) return [];
    return [...MODIFIERS.filter(m => value.modifiers?.includes(m)).map(m => LABELS[m]), keyLabel(value.key.toLowerCase())];
}
function formatShortcut(value) { return shortcutParts(value).join('+'); }

module.exports = { MODIFIERS, normalizeShortcut, shortcutFromEvent, shortcutParts, formatShortcut };
