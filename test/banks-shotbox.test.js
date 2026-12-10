'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const { AppConfig } = require('../src/services/appConfig');
const { CueController } = require('../src/services/cueController');
const { CalrecService } = require('../src/services/calrecService');
const { MatrixState } = require('../src/services/calrecProtocol');
const { bankFor } = require('../src/services/buttonLayout');
const { Provider, waitFor, fastTiming } = require('./support/provider');

function edit(config, kind, number, patch = {}) {
    config.modifyButton(kind, { ...config.getButton(kind, number), app: 'player.exe', keyTap: { key: 'p', modifiers: [] }, ...patch }, number);
}
function mockController() {
    const config = new AppConfig();
    config.setConfig({ mode: 'calrec', allowGlobals: true, calrec: { playGpo: 80 } });
    const calrec = new EventEmitter();
    const configurations = [], feedback = [], actions = [];
    calrec.configure = async value => configurations.push(value);
    calrec.setFeedback = groups => feedback.push(groups);
    const controller = new CueController(config, calrec, button => actions.push(button.name));
    return { config, controller, calrec, configurations, feedback, actions };
}
const spec = (cue = 1, shot = 79) => ({ cues: { gpis: [1, 2], selectedGpi: cue }, shotboxes: { gpis: [78, 79, 80], selectedGpi: shot } });
async function realService(t, initial = () => {}, timing = {}) {
    const provider = await new Provider().start();
    const service = new CalrecService({ ...fastTiming, ...timing });
    t.after(async () => { await service.shutdown(); await provider.close(); });
    initial(provider);
    await service.configure({ enabled: true, host: '127.0.0.1', port: provider.port });
    return { provider, service };
}

test('72 slots start safely unconfigured; banks and mappings validate across both collections', () => {
    const config = new AppConfig();
    assert.equal(Object.keys(config.cues).length, 36);
    assert.equal(Object.keys(config.shotboxes).length, 36);
    assert.equal(config.followExternalTriggers, false);
    assert.ok([...Object.values(config.cues), ...Object.values(config.shotboxes)].every(b => b.keyTap === null && b.calrecGpo === null && b.feedbackGpi === null));
    edit(config, 'cue', 36, { calrecGpo: 80, feedbackGpi: 80 });
    assert.throws(() => edit(config, 'shotbox', 36, { calrecGpo: 80 }), /already assigned to Cue 36/);
    assert.throws(() => edit(config, 'shotbox', 36, { feedbackGpi: 80 }), /already assigned to Cue 36/);
    assert.throws(() => config.setConfig({ calrec: { playGpo: 80 } }), /reserved for Play/);
    edit(config, 'shotbox', 36, { calrecGpo: 79, feedbackGpi: 79 });
    assert.throws(() => edit(config, 'shotbox', 36, { feedbackGpi: 81 }), /1–80/);
    assert.equal(config.getShotboxByNumber(36).feedbackGpi, 79);
    assert.throws(() => config.getShotboxByNumber(37), /1–36/);
    assert.throws(() => config.setActiveBank({ kind: 'cue', bank: 5 }), /1–4/);
    assert.deepEqual(bankFor('cue', 10), { kind: 'cue', bank: 2 });
    assert.deepEqual(bankFor('shotbox', 36), { kind: 'shotbox', bank: 4 });
});

test('2.0.2 migration preserves all nine cues and settings; both new selections and last bank round-trip', t => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'keystroker-banks-'));
    t.after(() => {
        assert.equal(path.dirname(path.resolve(folder)), path.resolve(os.tmpdir()));
        assert.match(path.basename(folder), /^keystroker-banks-/);
        fs.rmSync(folder, { recursive: true, force: true });
    });
    const file = path.join(folder, 'config.json');
    const original = { mode: 'calrec', serialPort: 'COM27', allowGlobals: false,
        sharedApplication: { enabled: true, application: 'shared.exe' }, selectedCueBackground: '#ff00ff', cueLabelFontSize: 32,
        calrec: { host: '10.10.10.15', port: 62001, playGpo: 20, stopOnFaderClose: true, stopShortcut: { key: 's' } },
        cues: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`cue${i + 1}`, { active: i === 8, app: `app${i}.exe`,
            name: `Original ${i + 1}`, keyTap: { key: 'f1', modifiers: ['control'] }, calrecGpo: i + 1, feedbackGpi: i + 1 }])) };
    const bytes = JSON.stringify(original); fs.writeFileSync(file, bytes);
    const config = new AppConfig(); config.setConfigFilePath(file);
    assert.equal(fs.readFileSync(file, 'utf8'), bytes, 'loading alone must not rewrite configuration');
    for (let n = 1; n <= 9; n++) assert.deepEqual(config.getCueByNumber(n), original.cues[`cue${n}`]);
    assert.equal(config.getActiveNumber('cue'), 9);
    assert.equal(config.getActiveNumber('shotbox'), null);
    assert.equal(config.getSerialPort(), 'COM27');
    assert.deepEqual(config.sharedApplication, original.sharedApplication);
    assert.deepEqual(config.activeBank, { kind: 'cue', bank: 1 });
    for (const key of ['selectedCueBackground', 'cueLabelFontSize']) assert.equal(Object.hasOwn(config.getConfig(), key), false);
    edit(config, 'cue', 36, { calrecGpo: 80, feedbackGpi: 80 });
    edit(config, 'shotbox', 36, { calrecGpo: 79, feedbackGpi: 79 });
    config.setCueToActive(36); config.setActiveButton('shotbox', 36);
    config.setActiveBank({ kind: 'shotbox', bank: 4 });
    config.setConfig({ followExternalTriggers: true, selectedCueBackground: '#00ff00', cueLabelFontSize: 8 });
    const reloaded = new AppConfig(); reloaded.setConfigFilePath(file);
    assert.deepEqual(reloaded.getConfig(), config.getConfig());
    assert.equal(reloaded.getActiveNumber('cue'), 36);
    assert.equal(reloaded.getActiveNumber('shotbox'), 36);
    assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(file, 'utf8')), 'selectedCueBackground'), false);
});

test('Shotbox clicks execute every time and its held mixer GPO fires once without replacing the cued clip', () => {
    const { config, controller, actions, feedback } = mockController();
    edit(config, 'cue', 28, { feedbackGpi: 1 });
    edit(config, 'shotbox', 36, { calrecGpo: 79, feedbackGpi: 80 });
    controller.select(28);
    controller.handleGpos([{ gpo: 79, active: true, initial: true }]);
    assert.deepEqual(actions, []);
    controller.handleGpos([{ gpo: 79, active: false }, { gpo: 79, active: true }, { gpo: 79, active: true }]);
    assert.deepEqual(actions, ['Shotbox 36']);
    assert.equal(config.getActiveNumber('cue'), 28);
    assert.equal(config.getActiveNumber('shotbox'), 36);
    assert.equal(feedback.at(-1).cues.selectedGpi, 1);
    assert.equal(feedback.at(-1).shotboxes.selectedGpi, 80);
    const feedbackCalls = feedback.length;
    controller.triggerShotbox(36); controller.triggerShotbox(36);
    assert.equal(actions.length, 3);
    assert.equal(feedback.length, feedbackCalls, 'repeated activation must not toggle the tally');
    controller.play('calrec');
    assert.equal(actions.at(-1), 'Cue 28');
    controller.handleGpos([{ gpo: 79, active: false }]);
    assert.equal(actions.length, 4, 'Shotbox OFF cannot send Stop');
});

test('batch selection precedes actions across banks; every Shotbox rising edge executes in order', () => {
    const { config, controller, actions } = mockController();
    edit(config, 'cue', 10, { calrecGpo: 5 }); edit(config, 'cue', 36, { calrecGpo: 6 });
    edit(config, 'shotbox', 10, { calrecGpo: 70 }); edit(config, 'shotbox', 36, { calrecGpo: 79 });
    controller.handleGpos([{ gpo: 80, active: true }, { gpo: 6, active: true }, { gpo: 79, active: true },
        { gpo: 5, active: true }, { gpo: 70, active: true }]);
    assert.deepEqual(actions, ['Cue 10', 'Shotbox 36', 'Shotbox 10']);
    assert.equal(config.getActiveNumber('cue'), 10);
    assert.equal(config.getActiveNumber('shotbox'), 10);
    controller.select(28);
    controller.handleGpos([{ gpo: 5, active: true }]);
    assert.equal(config.getActiveNumber('cue'), 28, 'held GPO cannot override mouse selection');
    controller.handleGpos([{ gpo: 6, active: false }]); controller.handleGpos([{ gpo: 6, active: true }]);
    assert.equal(config.getActiveNumber('cue'), 36, 'later message wins across banks');
});

test('unconfigured and failing Shotboxes remain diagnostic; shortcut failure does not cancel later Play', () => {
    const { config, controller, actions } = mockController();
    const diagnostics = []; controller.on('diagnostic', message => diagnostics.push(message));
    assert.equal(controller.triggerShotbox(36), false);
    assert.equal(config.getActiveNumber('shotbox'), null);
    assert.match(diagnostics[0], /no shortcut configured/);
    edit(config, 'cue', 1); controller.select(1);
    edit(config, 'shotbox', 36, { calrecGpo: 79 });
    controller.execute = button => { if (button.name === 'Shotbox 36') throw new Error('window unavailable'); actions.push(button.name); };
    controller.handleGpos([{ gpo: 79, active: true }, { gpo: 80, active: true }]);
    assert.deepEqual(actions, ['Cue 1']);
    assert.match(diagnostics.at(-1), /window unavailable/);
    assert.equal(config.getActiveNumber('cue'), 1);
    assert.equal(config.getActiveNumber('shotbox'), 36, 'tally records the request rather than playback confirmation');
});

test('bank navigation is inert; following includes repeated external selections and USB Play, with no reconnect', async () => {
    const { config, controller, configurations, actions } = mockController();
    edit(config, 'cue', 36, { calrecGpo: 1 }); edit(config, 'shotbox', 36, { calrecGpo: 79 });
    const navigation = []; controller.on('bank-navigation', bank => navigation.push(bank));
    controller.navigate({ kind: 'shotbox', bank: 2 });
    assert.equal(config.getActiveCue(), null); assert.deepEqual(actions, []);
    controller.handleGpos([{ gpo: 1, active: true }]);
    assert.deepEqual(config.activeBank, { kind: 'shotbox', bank: 2 });
    await controller.updateConfig({ followExternalTriggers: true });
    controller.handleGpos([{ gpo: 1, active: false }, { gpo: 1, active: true }]);
    assert.deepEqual(config.activeBank, { kind: 'cue', bank: 4 });
    controller.handleGpos([{ gpo: 79, active: true }]);
    assert.deepEqual(config.activeBank, { kind: 'shotbox', bank: 4 });
    assert.equal(config.getActiveNumber('cue'), 36);
    assert.equal(configurations.length, 0, 'following and navigation cannot restart communication');
    await controller.updateConfig({ mode: 'usb' });
    const configurationCount = configurations.length;
    controller.play('usb');
    assert.deepEqual(config.activeBank, { kind: 'cue', bank: 4 });
    assert.equal(configurations.length, configurationCount);
    assert.equal(navigation.at(-1).source, 'usb');
});

test('selection and bank save failures roll back independently', () => {
    const { config, controller } = mockController();
    edit(config, 'shotbox', 36); controller.select(1);
    config.saveToFile = () => { throw new Error('disk full'); };
    assert.throws(() => controller.triggerShotbox(36), /disk full/);
    assert.equal(config.getActiveNumber('shotbox'), null);
    assert.equal(config.getActiveNumber('cue'), 1);
    assert.throws(() => controller.navigate({ kind: 'shotbox', bank: 4 }), /disk full/);
    assert.deepEqual(config.activeBank, { kind: 'cue', bank: 1 });
});

test('baseline waits for all 80 targets and preserves metadata on partial reports', () => {
    const state = new MatrixState();
    state.apply({ targetCount: 256, sourceCount: 1, addressingMode: 'LINEAR', identifier: 'outputs',
        connections: Object.fromEntries(Array.from({ length: 79 }, (_, target) => [target, { target }])) });
    assert.equal(state.ready, false);
    assert.deepEqual(state.apply({ connections: { 79: { target: 79, sources: [0] } } }).changes,
        [{ gpo: 80, target: 79, active: true, initial: true }]);
    assert.equal(state.ready, true);
    state.apply({ identifier: '', connections: { 79: { target: 79 } } });
    assert.equal(state.metadata.identifier, 'outputs'); assert.equal(state.states.get(79), false);
    assert.throws(() => new MatrixState().apply({ targetCount: 79 }), /at least 80/);
});

test('both feedback groups synchronize and hand over independently without touching foreign GPIs', async t => {
    const { provider, service } = await realService(t, p => { p.inputs.set(1, true); p.inputs.set(39, true); p.inputs.set(200, true); });
    service.setFeedback(spec());
    await waitFor(() => service.status.feedback === 'synced');
    assert.equal(provider.inputs.get(0), true); assert.equal(provider.inputs.get(78), true);
    const start = provider.writes.length;
    service.setFeedback(spec(2));
    await waitFor(() => service.status.feedback === 'synced' && provider.inputs.get(1));
    assert.equal(provider.inputs.get(0), false); assert.equal(provider.inputs.get(78), true);
    assert.ok(provider.writes.slice(start).every(w => w.connections.every(c => c.target < 2)));
    service.setFeedback(spec(2, 80));
    await waitFor(() => service.status.feedback === 'synced' && provider.inputs.get(79));
    assert.equal(provider.inputs.get(78), false); assert.equal(provider.inputs.get(1), true);
    assert.equal(provider.inputs.get(39), true); assert.equal(provider.inputs.get(200), true);
    assert.ok(provider.writes.every(w => w.connections.every(c => [0, 1, 77, 78, 79].includes(c.target))));
    await service.shutdown();
    assert.equal(provider.inputs.get(1), false); assert.equal(provider.inputs.get(79), false);
    assert.equal(provider.inputs.get(39), true); assert.equal(provider.inputs.get(200), true);
});

test('locked Shotbox feedback does not starve Cue feedback or incoming GPOs', async t => {
    const { provider, service } = await realService(t, () => {}, { feedbackRetry: 1000 });
    service.setFeedback(spec()); await waitFor(() => service.status.feedback === 'synced');
    provider.behavior = write => write.connections.some(c => c.target === 78) ? 'locked' : 'auto';
    service.setFeedback(spec(1, 80));
    await waitFor(() => service.status.feedbackGroups?.shotboxes.state === 'warning');
    service.setFeedback(spec(2, 80));
    await waitFor(() => provider.inputs.get(1) && !provider.inputs.get(0));
    assert.equal(service.status.feedbackGroups.cues.state, 'synced');
    assert.equal(service.status.feedbackGroups.shotboxes.state, 'warning');
    assert.equal(provider.inputs.get(78), true); assert.equal(provider.inputs.get(79), false);
    const changes = []; service.on('gpo-changes', edges => changes.push(...edges));
    provider.output([[79, true]]); await waitFor(() => changes.some(edge => edge.gpo === 80 && edge.active));
    provider.behavior = null;
    await waitFor(() => service.status.feedback === 'synced' && provider.inputs.get(79));
});

test('rapid Shotbox activations coalesce stale feedback while keeping the Cue tally ON', async t => {
    const { provider, service } = await realService(t);
    service.setFeedback(spec(1, 78)); await waitFor(() => service.status.feedback === 'synced');
    provider.behavior = write => write.connections.some(c => c.target === 77 && c.operation === 'DISCONNECT') ? 'hold' : 'auto';
    const start = provider.writes.length;
    service.setFeedback(spec(1, 79)); await waitFor(() => provider.held.length === 1);
    service.setFeedback(spec(1, 80));
    provider.behavior = null; provider.complete(provider.held.shift());
    await waitFor(() => service.status.feedback === 'synced' && provider.inputs.get(79));
    assert.equal(provider.inputs.get(0), true);
    assert.ok(!provider.writes.slice(start).some(w => w.connections.some(c => c.target === 78 && c.operation === 'CONNECT')));
    assert.ok(provider.writes.slice(start).every(w => w.connections.every(c => c.target !== 0)));
});

test('mapping transfer across groups confirms retired OFF before the new owner asserts ON', async t => {
    const { provider, service } = await realService(t);
    service.setFeedback({ cues: { gpis: [80], selectedGpi: 80 } });
    await waitFor(() => service.status.feedback === 'synced');
    provider.mode = 'hold'; const start = provider.writes.length;
    service.setFeedback({ shotboxes: { gpis: [80], selectedGpi: 80 } });
    await waitFor(() => provider.held.length === 1);
    assert.equal(provider.writes.length, start + 1);
    assert.equal(provider.writes.at(-1).connections[0].operation, 'DISCONNECT');
    provider.mode = 'auto'; provider.complete(provider.held.shift());
    await waitFor(() => service.status.feedback === 'synced' && provider.inputs.get(79));
    assert.deepEqual(provider.writes.slice(start).flatMap(w => w.connections.map(c => [c.target, c.operation])), [[79, 'DISCONNECT'], [79, 'CONNECT']]);
    assert.equal(service.retired.size, 0);
});

test('missing Cue acknowledgements warn and allow Shotbox feedback to progress and recover', async t => {
    const { provider, service } = await realService(t, () => {}, { feedbackRetry: 250 });
    service.setFeedback(spec()); await waitFor(() => service.status.feedback === 'synced');
    provider.behavior = write => write.connections.some(c => c.target === 0) ? 'hold' : 'auto';
    service.setFeedback(spec(2, 80));
    await waitFor(() => service.status.feedbackGroups?.cues.state === 'warning' && provider.inputs.get(79), 'independent progress after timeout');
    assert.equal(service.status.feedbackGroups.shotboxes.state, 'synced');
    assert.equal(provider.inputs.get(0), true); assert.equal(provider.inputs.get(1), false);
    provider.behavior = null;
    await waitFor(() => service.status.feedback === 'synced' && provider.inputs.get(1));
    assert.equal(provider.inputs.get(0), false); assert.equal(provider.inputs.get(79), true);
});

test('a selection with no feedback mapping clears only its own group', async t => {
    const { provider, service } = await realService(t);
    service.setFeedback(spec()); await waitFor(() => service.status.feedback === 'synced');
    service.setFeedback(spec(null, 79));
    await waitFor(() => service.status.feedback === 'synced' && !provider.inputs.get(0));
    assert.equal(provider.inputs.get(78), true);
    service.setFeedback(spec(null, null));
    await waitFor(() => service.status.feedback === 'synced' && !provider.inputs.get(78));
    assert.ok([0, 1, 77, 78, 79].every(target => !provider.inputs.get(target)));
});

test('both-group cleanup stays bounded when the mixer cannot acknowledge', async t => {
    const { provider, service } = await realService(t, () => {}, { feedbackAck: 2000, cleanup: 50 });
    service.setFeedback(spec()); await waitFor(() => service.status.feedback === 'synced');
    provider.mode = 'hold'; const start = Date.now();
    await service.shutdown();
    assert.ok(Date.now() - start < 300);
    const cleared = provider.writes.at(-1).connections;
    assert.deepEqual(cleared.map(c => c.target).sort((a,b) => a-b), [0,1,77,78,79]);
    assert.ok(cleared.every(c => c.operation === 'DISCONNECT'));
    assert.equal(service.status.connection, 'disabled');
});

test('reconnect restores both tallies without replaying held Shotbox or Play signals; mode switch clears both', async t => {
    const provider = await new Provider().start(), service = new CalrecService(fastTiming);
    t.after(async () => { await service.shutdown(); await provider.close(); });
    provider.outputs.set(79, true); provider.outputs.set(78, true);
    const config = new AppConfig(); config.setConfig({ mode: 'calrec', allowGlobals: true,
        calrec: { host: '127.0.0.1', port: provider.port, playGpo: 79 } });
    edit(config, 'cue', 36, { feedbackGpi: 1 }); edit(config, 'shotbox', 36, { calrecGpo: 80, feedbackGpi: 80 });
    config.setCueToActive(36); config.setActiveButton('shotbox', 36);
    const actions = [], controller = new CueController(config, service, b => actions.push(b.name));
    await controller.start(); await waitFor(() => service.status.feedback === 'synced');
    assert.deepEqual(actions, []);
    assert.equal(provider.inputs.get(0), true); assert.equal(provider.inputs.get(79), true);
    provider.output([[79, false], [78, false]]); await waitFor(() => service.outputs.states.get(79) === false);
    provider.output([[79, true], [78, true]]); await waitFor(() => actions.length === 2);
    assert.deepEqual(actions, ['Cue 36', 'Shotbox 36'], 'matrix reports enumerate Play target 78 before Shotbox target 79');
    provider.disconnect(); await waitFor(() => provider.sessions === 2 && service.status.feedback === 'synced');
    assert.equal(actions.length, 2);
    await controller.updateConfig({ mode: 'usb' });
    assert.equal(provider.inputs.get(0), false); assert.equal(provider.inputs.get(79), false);
    controller.triggerShotbox(36); assert.equal(actions.length, 3, 'local Shotbox remains available in USB mode');
    await controller.updateConfig({ mode: 'calrec' });
    await waitFor(() => service.status.feedback === 'synced'); assert.equal(actions.length, 3);
    assert.equal(config.getActiveNumber('cue'), 36);
});

test('native window fixes the approved dimensions and disables resize, maximize and fullscreen', () => {
    let options, zoom;
    class Window extends EventEmitter {
        constructor(value) { super(); options = value; this.webContents = new EventEmitter(); this.webContents.setZoomFactor = value => { zoom = value; }; }
        loadFile() {} hide() { this.hidden = true; }
    }
    const module = { exports: {} }, source = fs.readFileSync(path.resolve(__dirname, '../src/main/windowManager.js'), 'utf8');
    const run = vm.runInNewContext(`(function(require,module){${source}\n})`);
    run(name => name === 'electron' ? { app: { getAppPath: () => process.cwd() }, BrowserWindow: Window, Menu: { setApplicationMenu() {} } } : require(name), module);
    const window = module.exports();
    assert.equal(options.width, 630); assert.equal(options.height, 665);
    assert.equal(options.resizable, false); assert.equal(options.maximizable, false); assert.equal(options.fullscreenable, false);
    window.webContents.emit('did-finish-load'); assert.equal(zoom, .8);
    let prevented = false; window.emit('close', { preventDefault() { prevented = true; } });
    assert.equal(prevented, true); assert.equal(window.hidden, true);
});
