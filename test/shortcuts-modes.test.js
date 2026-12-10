'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { normalizeShortcut, shortcutFromEvent, formatShortcut } = require('../src/services/shortcuts');
const { createShortcutExecutor } = require('../src/services/shortcutExecutor');
const { AppConfig } = require('../src/services/appConfig');
const { CueController } = require('../src/services/cueController');

test('recorder recognizes single keys, four modifiers, shifted punctuation and non-Latin layout codes', () => {
    assert.deepEqual(shortcutFromEvent({ code: 'KeyA', key: 'ש' }), { key: 'a', modifiers: [] });
    const chord = shortcutFromEvent({ code: 'KeyQ', ctrlKey: true, altKey: true, shiftKey: true, metaKey: true });
    assert.equal(formatShortcut(chord), 'Ctrl+Alt+Shift+Win+Q');
    assert.deepEqual(shortcutFromEvent({ code: 'Digit1', key: '!', shiftKey: true }), { key: '1', modifiers: ['shift'] });
    for (const [code, key] of [['F24', 'f24'], ['Numpad1', 'numpad_1'], ['NumpadAdd', 'numpad_+'],
        ['ArrowLeft', 'left'], ['Escape', 'escape'], ['Space', 'space'], ['Enter', 'enter'], ['Tab', 'tab']]) {
        assert.equal(shortcutFromEvent({ code }).key, key);
    }
    assert.equal(shortcutFromEvent({ code: 'ControlLeft', ctrlKey: true }), null);
    assert.equal(shortcutFromEvent({ code: 'KeyA', repeat: true }), null);
    assert.equal(shortcutFromEvent({ code: 'KeyA', isComposing: true }), null);
    assert.throws(() => shortcutFromEvent({ code: 'Unidentified' }), /cannot be recorded/);
    assert.throws(() => normalizeShortcut({ key: 'Ctrl+A', modifiers: [] }), /Unsupported/);
    assert.throws(() => normalizeShortcut({ key: 'a', modifiers: ['hyper'] }), /modifiers/);
    assert.deepEqual(normalizeShortcut({ key: 'A', modifiers: ['alt', '', 'control', 'alt'] }), { key: 'a', modifiers: ['control', 'alt'] });
    assert.equal(normalizeShortcut({ key: 'right_control' }).key, 'right_control', 'legacy RobotJS key names remain valid');
});

for (const mode of ['usb', 'calrec']) for (const allowGlobals of [false, true]) for (const shared of [false, true]) {
    test(`${mode}: global=${allowGlobals}, shared=${shared} resolves Cue, Shotbox and Stop targets and preserves individual names`, () => {
        const config = new AppConfig();
        config.setConfig({ mode, allowGlobals, sharedApplication: { enabled: shared, application: 'Shared.exe' },
            calrec: { playGpo: 20, stopOnFaderClose: true, stopShortcut: { key: 's', modifiers: [] }, stopApplication: 'Stop.exe' } });
        const focused = [], sent = [];
        const windows = ['Cue', 'Shot', 'Shared', 'Stop'].map(name => ({ path: `C:\\Apps\\${name}.exe`,
            getTitle: () => `${name} window`, isVisible: () => true, restore() {}, bringToTop: () => focused.push(name) }));
        const execute = createShortcutExecutor(config, { keyTap: (...args) => sent.push(args) }, { getWindows: () => windows });
        const calrec = new EventEmitter(); calrec.setFeedback = () => {}; calrec.configure = async () => {};
        const controller = new CueController(config, calrec, execute);
        config.modifyCue({ ...config.getCueByNumber(1), app: 'cue.EXE', keyTap: { key: 'p', modifiers: ['control', 'alt', 'shift'] } }, 1);
        controller.select(1); controller.play(mode === 'usb' ? 'usb' : 'calrec');
        if (mode === 'calrec') controller.handleGpos([{ gpo: 20, active: false }]);
        config.modifyShotbox({ ...config.getShotboxByNumber(36), app: 'shot.EXE', keyTap: { key: 'f24', modifiers: ['control', 'alt', 'shift', 'command'] } }, 36);
        controller.triggerShotbox(36);
        const expectedFocus = mode === 'usb' ? [shared ? 'Shared' : 'Cue'] : shared ? ['Shared', 'Shared'] : ['Cue', 'Stop'];
        expectedFocus.push(shared ? 'Shared' : 'Shot');
        assert.deepEqual(focused, allowGlobals ? [] : expectedFocus);
        assert.equal(sent.length, mode === 'usb' ? 2 : 3);
        assert.deepEqual(sent[0], ['p', ['control', 'alt', 'shift']]);
        assert.deepEqual(sent.at(-1), ['f24', ['control', 'alt', 'shift', 'command']]);
        assert.equal(config.getActiveNumber('cue'), 1);
        assert.equal(config.getActiveNumber('shotbox'), 36);
        assert.equal(config.getCueByNumber(1).app, 'cue.EXE');
        assert.equal(config.calrec.stopApplication, 'Stop.exe');
    });
}

test('application execution supports legacy title matching, missing windows and focus errors without sending', () => {
    const config = new AppConfig();
    const focused = [], sent = [];
    const execute = createShortcutExecutor(config, { keyTap: (...args) => sent.push(args) }, { getWindows: () => [
        { path: 'C:\\player.exe', getTitle: () => 'My Legacy Window', bringToTop: () => focused.push('legacy') },
        { path: 'C:\\hidden.exe', isVisible: () => false, getTitle: () => 'Hidden', bringToTop() { throw new Error('hidden'); } }
    ] });
    execute({ app: 'legacy window', keyTap: { key: 'space', modifiers: [] } });
    assert.deepEqual(focused, ['legacy']);
    assert.throws(() => execute({ app: 'missing.exe', keyTap: { key: 'space' } }), /not found/);
    assert.throws(() => execute({ app: 'hidden.exe', keyTap: { key: 'space' } }), /not found/);
    assert.equal(sent.length, 1);
    const broken = createShortcutExecutor(config, { keyTap: () => sent.push('bad') }, { getWindows: () => [
        { path: 'C:\\bad.exe', getTitle: () => 'Bad', bringToTop() { throw new Error('focus denied'); } }
    ] });
    assert.throws(() => broken({ app: 'bad', keyTap: { key: 'a' } }), /focus denied/);
    assert.equal(sent.length, 1);
    const legacyWithoutProcessMetadata = createShortcutExecutor(config, { keyTap: () => sent.push('title') }, { getWindows: () => [
        { path: '', isWindow: () => false, getTitle: () => 'Legacy title without process metadata', bringToTop() {} }
    ] });
    legacyWithoutProcessMetadata({ app: 'Legacy title', keyTap: { key: 'a' } });
    assert.equal(sent.length, 2, 'legacy title matching must not depend on executable metadata being available');
});

test('focusing restores minimized windows only and refuses to send when foreground focus is denied', () => {
    const config = new AppConfig(); let restored = 0, sent = 0, minimized = false, focusAllowed = true;
    const target = { id: 42, path: 'C:\\player.exe', getTitle: () => 'Player',
        getBounds: () => ({ x: minimized ? -32000 : 0, y: minimized ? -32000 : 0 }),
        restore: () => restored++, bringToTop() {} };
    const execute = createShortcutExecutor(config, { keyTap: () => sent++ },
        { getWindows: () => [target], getActiveWindow: () => ({ id: focusAllowed ? 42 : 99 }) });
    execute({ app: 'player', keyTap: { key: 'a' } });
    assert.equal(restored, 0); assert.equal(sent, 1);
    minimized = true; execute({ app: 'player', keyTap: { key: 'a' } });
    assert.equal(restored, 1); assert.equal(sent, 2);
    focusAllowed = false;
    assert.throws(() => execute({ app: 'player', keyTap: { key: 'a' } }), /Could not focus/);
    assert.equal(sent, 2);
});

test('Play and Stop errors remain diagnostics without clearing selection or feedback', () => {
    const config = new AppConfig();
    config.setConfig({ mode: 'calrec', allowGlobals: true, calrec: { playGpo: 20, stopOnFaderClose: true, stopShortcut: { key: 's' } } });
    const calrec = new EventEmitter(); calrec.setFeedback = () => {};
    config.modifyCue({ ...config.getCueByNumber(1), keyTap: { key: 'p' } }, 1);
    const controller = new CueController(config, calrec, () => { throw new Error('window unavailable'); });
    const diagnostics = []; controller.on('diagnostic', message => diagnostics.push(message));
    controller.handleGpos([{ gpo: 20, active: true }]);
    assert.match(diagnostics[0], /select a cue/);
    controller.select(1);
    controller.handleGpos([{ gpo: 20, active: false }, { gpo: 20, active: true }]);
    assert.match(diagnostics[1], /Could not send Stop/);
    assert.match(diagnostics[2], /Could not play/);
    assert.equal(config.getCueByNumber(1).active, true);
});

test('2.0.0 migrates to Calrec mode; all new settings round-trip without premature migration writes', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'keystroker-migration-'));
    const file = path.join(folder, 'config.json');
    try {
        const old = { calrec: { enabled: true, host: '10.10.10.15', port: 62001, playGpo: 20 },
            cues: { cue1: { active: true, app: 'Legacy title', name: 'Saved', keyTap: { key: 'A', modifiers: ['alt', 'control'] }, calrecGpo: 1, feedbackGpi: 1 } } };
        const content = JSON.stringify(old); fs.writeFileSync(file, content);
        const config = new AppConfig(); config.setConfigFilePath(file);
        assert.equal(config.mode, 'calrec'); assert.equal(config.calrec.stopOnFaderClose, false);
        assert.equal(fs.readFileSync(file, 'utf8'), content);
        assert.equal(config.getActiveCue().name, 'Saved');
        assert.deepEqual(config.getActiveCue().keyTap, normalizeShortcut(old.cues.cue1.keyTap));
        config.setConfig({ allowGlobals: true, sharedApplication: { enabled: true, application: 'shared.exe' },
            calrec: { stopOnFaderClose: true, stopShortcut: { key: 'f24', modifiers: ['control', 'alt', 'shift', 'command'] }, stopApplication: 'stop.exe' } });
        config.setConfig({ mode: 'usb' });
        const reloaded = new AppConfig(); reloaded.setConfigFilePath(file);
        assert.deepEqual(reloaded.getConfig(), config.getConfig());
        assert.equal(Object.hasOwn(reloaded.calrec, 'enabled'), false);
    } finally {
        assert.equal(path.dirname(path.resolve(folder)), path.resolve(os.tmpdir()));
        assert.match(path.basename(folder), /^keystroker-migration-/);
        fs.rmSync(folder, { recursive: true, force: true });
    }
});

test('Stop configuration validates effective applications and invalid saves roll back', () => {
    const config = new AppConfig();
    assert.throws(() => config.setConfig({ sharedApplication: { enabled: true, application: '' } }), /shared application/);
    assert.throws(() => config.setConfig({ calrec: { stopOnFaderClose: true } }), /Play Trigger/);
    config.setConfig({ calrec: { playGpo: 20 } });
    assert.throws(() => config.setConfig({ calrec: { stopOnFaderClose: true } }), /Stop shortcut/);
    assert.throws(() => config.setConfig({ calrec: { stopOnFaderClose: true, stopShortcut: { key: 's' } } }), /Stop application/);
    config.setConfig({ allowGlobals: true, sharedApplication: { enabled: true, application: '' },
        calrec: { stopOnFaderClose: true, stopShortcut: { key: 's' } } });
    const previous = config.getConfig();
    config.saveToFile = () => { throw new Error('disk full'); };
    assert.throws(() => config.setConfig({ mode: 'calrec' }), /disk full/);
    assert.deepEqual(config.getConfig(), previous);
    assert.throws(() => config.setConfig({ allowGlobals: false }), /shared application/);
});

test('Stop sends once on an actual falling edge, including after an initially ON baseline, and keeps feedback', () => {
    const config = new AppConfig();
    config.setConfig({ mode: 'calrec', allowGlobals: true, calrec: { playGpo: 20, stopOnFaderClose: true, stopShortcut: { key: 's' } } });
    config.modifyCue({ ...config.getCueByNumber(1), keyTap: { key: 'p' }, feedbackGpi: 1, calrecGpo: 1 }, 1);
    const calrec = new EventEmitter(); let feedback;
    calrec.setFeedback = groups => { feedback = groups.cues.selectedGpi; };
    const actions = []; const controller = new CueController(config, calrec, cue => actions.push(cue.name));
    controller.select(1);
    controller.handleGpos([{ gpo: 20, active: true, initial: true }]);
    assert.deepEqual(actions, []);
    controller.handleGpos([{ gpo: 20, active: false }, { gpo: 20, active: false }]);
    assert.deepEqual(actions, ['Stop']);
    controller.handleGpos([{ gpo: 20, active: true }, { gpo: 20, active: true }, { gpo: 20, active: false }]);
    assert.deepEqual(actions, ['Stop', 'Cue 1', 'Stop']);
    assert.equal(config.getActiveCue().feedbackGpi, 1); assert.equal(feedback, 1);
    calrec.emit('status', { connection: 'reconnecting' });
    calrec.emit('status', { connection: 'connected', feedback: 'warning' });
    assert.equal(controller.getCommunicationStatus().color, 'green');
    assert.equal(actions.length, 3, 'connection/status changes must not fire shortcuts');
    controller.handleGpos([{ gpo: 20, active: false, initial: true }]);
    assert.equal(actions.length, 3);
});

test('USB/Ember+ switching cleans feedback, preserves mappings and ignores inactive or reconnecting transports', async () => {
    const { CalrecService } = require('../src/services/calrecService');
    const { Provider, waitFor, fastTiming } = require('./support/provider');
    const provider = await new Provider().start();
    const service = new CalrecService({ ...fastTiming, retry: 100 });
    const config = new AppConfig();
    config.setConfig({ mode: 'usb', allowGlobals: true, calrec: { host: '127.0.0.1', port: provider.port,
        playGpo: 20, stopOnFaderClose: true, stopShortcut: { key: 's' } } });
    for (let n = 1; n <= 2; n++) config.modifyCue({ ...config.getCueByNumber(n), keyTap: { key: 'p' }, calrecGpo: n, feedbackGpi: n }, n);
    config.setCueToActive(1);
    const serial = new EventEmitter();
    serial.connect = port => { serial.active = true; serial.port = port; serial.emit('connecting'); };
    serial.closeConnection = () => { serial.active = false; serial.emit('disconnected'); };
    const actions = []; const controller = new CueController(config, service, cue => actions.push(cue.name), serial);
    try {
        await controller.start();
        assert.equal(serial.active, true); assert.equal(provider.sessions, 0);
        controller.play('usb'); assert.equal(actions.length, 1);
        provider.outputs.set(19, true);
        await controller.updateConfig({ mode: 'calrec' });
        await waitFor(() => service.status.feedback === 'synced');
        assert.equal(serial.active, false); assert.equal(provider.inputs.get(0), true);
        assert.equal(controller.getCommunicationStatus().label, 'Calrec Mixer');
        assert.equal(controller.play('usb'), false); assert.equal(actions.length, 1);
        provider.output([[19, false]]); await waitFor(() => actions.at(-1) === 'Stop');
        provider.output([[1, true], [19, true]]); await waitFor(() => actions.length === 3 && provider.inputs.get(1));
        await controller.updateConfig({ mode: 'usb', serialPort: 'COM7' });
        assert.equal(serial.active, true); assert.equal(serial.port, 'COM7');
        assert.equal(provider.inputs.get(0), false); assert.equal(provider.inputs.get(1), false);
        service.emit('gpo-changes', [{ gpo: 20, active: false }]);
        assert.equal(actions.length, 3);
        await controller.updateConfig({ mode: 'calrec' });
        await waitFor(() => service.status.feedback === 'synced' && provider.inputs.get(1));
        assert.equal(actions.length, 3, 'returning to a held Play GPO must establish a baseline');
        provider.disconnect();
        await waitFor(() => service.status.connection === 'reconnecting');
        await controller.updateConfig({ mode: 'usb' });
        const sessions = provider.sessions;
        await new Promise(resolve => setTimeout(resolve, 140));
        assert.equal(provider.sessions, sessions, 'inactive Calrec reconnect must be cancelled');
        assert.equal(config.getActiveCue().feedbackGpi, 2);
        assert.equal(controller.getCommunicationStatus().label, 'GPIO BOX');
        serial.emit('connected'); assert.equal(controller.getCommunicationStatus().color, 'green');
        service.emit('status', { connection: 'connected', feedback: 'warning' });
        assert.equal(controller.getCommunicationStatus().label, 'GPIO BOX');
        assert.equal(controller.stop(), false);
    } finally { controller.stopping = true; serial.closeConnection(); await service.shutdown(); await provider.close(); }
});

test('switching to USB cancels refused Calrec connections and never sends Stop as cleanup', async () => {
    const { CalrecService } = require('../src/services/calrecService');
    const { Provider, waitFor, fastTiming } = require('./support/provider');
    const reservation = await new Provider().start(); const port = reservation.port; await reservation.close();
    const service = new CalrecService(fastTiming);
    const config = new AppConfig();
    config.setConfig({ mode: 'calrec', allowGlobals: true, calrec: { host: '127.0.0.1', port,
        playGpo: 20, stopOnFaderClose: true, stopShortcut: { key: 's' } } });
    const actions = [], controller = new CueController(config, service, cue => actions.push(cue.name));
    try {
        await controller.start(); await waitFor(() => service.status.connection === 'reconnecting');
        assert.equal(controller.getCommunicationStatus().color, 'red');
        await controller.updateConfig({ mode: 'usb' });
        await new Promise(resolve => setTimeout(resolve, 80));
        assert.equal(service.status.connection, 'disabled'); assert.deepEqual(actions, []);
    } finally { await service.shutdown(); }
});

test('shutdown during feedback cleanup cannot restart the serial connection', async () => {
    const config = new AppConfig(); config.setConfig({ mode: 'calrec' });
    const calrec = new EventEmitter(); let finishCleanup;
    calrec.configure = () => new Promise(resolve => { finishCleanup = resolve; });
    calrec.setFeedback = () => {};
    const serial = new EventEmitter(); let connects = 0;
    serial.connect = () => connects++; serial.closeConnection = () => {};
    const controller = new CueController(config, calrec, () => {}, serial);
    const switching = controller.updateConfig({ mode: 'usb' });
    await Promise.resolve();
    controller.stopping = true;
    finishCleanup(); await switching;
    assert.equal(connects, 0);
});
