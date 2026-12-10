'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { AppConfig } = require('../src/services/appConfig');
const { CueController } = require('../src/services/cueController');
const { waitFor } = require('./support/provider');

test('main process shares USB/tray/Calrec actions and performs feedback cleanup before quit', async () => {
    const app = new EventEmitter();
    const handlers = new Map();
    const messages = [];
    const played = [];
    const serial = new EventEmitter();
    const ports = [];
    let trayPlay, instance, closedSerial = 0, shutdowns = 0, quitCalls = 0;
    app.requestSingleInstanceLock = () => true;
    app.whenReady = () => Promise.resolve();
    app.getPath = () => 'unused-test-profile';
    app.getVersion = () => require('../package.json').version;
    app.quit = () => { quitCalls++; app.emit('before-quit', { preventDefault() {} }); };
    const config = new AppConfig();
    config.setConfig({ calrec: { enabled: true, playGpo: 20 } });
    config.modifyCue({ ...config.getCueByNumber(1), app: 'player.exe', keyTap: { key: 'a' } }, 1);
    config.modifyCue({ ...config.getCueByNumber(2), name: 'Clip 2', app: 'player.exe', keyTap: { key: 'b' }, calrecGpo: 2, feedbackGpi: 2 }, 2);
    config.setCueToActive(1);
    config.setConfigFilePath = () => {};
    serial.connect = port => ports.push(port);
    serial.closeConnection = () => closedSerial++;
    class FakeCalrec extends EventEmitter {
        constructor() { super(); instance = this; }
        async configure() {}
        setFeedback() {}
        getStatus() { return { connection: 'disabled', feedback: 'inactive' }; }
        async shutdown() { shutdowns++; await Promise.resolve(); }
    }
    const mocks = {
        electron: { app, ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
            BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: (name, data) => messages.push({ name, data }) } }] }, dialog: {} },
        '../services/appConfig.js': config,
        '../services/serialService.js': serial,
        './windowManager': () => ({}),
        './trayManager': (_win, play) => { trayPlay = play; },
        './robotActions': { focusWindow: cue => played.push(cue.name) },
        './server': () => {},
        '../services/calrecService': { CalrecService: FakeCalrec },
        '../services/cueController': { CueController }
    };
    const script = fs.readFileSync(path.resolve(__dirname, '../src/main/main.js'), 'utf8');
    const run = vm.runInNewContext(`(function(require) { ${script}\n })`, { console: { log() {}, warn() {} } });
    run(name => Object.hasOwn(mocks, name) ? mocks[name] : require(name));
    await waitFor(() => trayPlay !== undefined);
    await Promise.resolve();
    serial.emit('data', 'tick');
    trayPlay();
    instance.emit('gpo-changes', [{ gpo: 2, active: true }, { gpo: 20, active: true }]);
    assert.deepEqual(played, ['Cue 1', 'Clip 2'], 'USB ticks must be ignored in Calrec mode');
    assert.equal((await handlers.get('getConfig')()).appVersion, require('../package.json').version);
    assert.deepEqual(ports, []);
    assert.ok(messages.some(message => message.name === 'cue-selection'));
    await handlers.get('setCueToActive')(null, 1);
    assert.equal(config.getCueByNumber(1).active, true);
    await handlers.get('setConfig')(null, { mode: 'usb', serialPort: 'COM8' });
    assert.deepEqual(ports, ['COM8']);
    serial.emit('data', 'tick');
    instance.emit('gpo-changes', [{ gpo: 2, active: true }, { gpo: 20, active: true }]);
    assert.deepEqual(played, ['Cue 1', 'Clip 2', 'Cue 1']);
    serial.emit('connected');
    assert.equal((await handlers.get('getCommunicationStatus')()).color, 'green');
    assert.equal((await handlers.get('getCommunicationStatus')()).label, 'GPIO BOX');
    await handlers.get('setConfig')(null, { serialPort: 'COM9' });
    assert.deepEqual(ports, ['COM8', 'COM9']);
    await handlers.get('modifyShotbox')(null, { ...config.getShotboxByNumber(36), name: 'Instant 36', app: 'player.exe',
        keyTap: { key: 'space' }, calrecGpo: 80, feedbackGpi: 80 }, 36);
    assert.equal((await handlers.get('getShotboxByNumber')(null, 36)).name, 'Instant 36');
    const navigation = await handlers.get('setActiveBank')(null, { kind: 'shotbox', bank: 4 });
    assert.equal(navigation.bank, 4); assert.equal(played.length, 3, 'bank navigation must not execute');
    await handlers.get('triggerShotbox')(null, 36);
    assert.equal(played.at(-1), 'Instant 36'); assert.equal(config.getActiveNumber('cue'), 1);
    assert.equal((await handlers.get('getConfig')()).navigationRevision, navigation.revision);
    assert.ok(messages.some(message => message.name === 'bank-navigation'));
    const closedBeforeQuit = closedSerial;
    app.quit();
    assert.equal(shutdowns, 1);
    assert.equal(closedSerial, closedBeforeQuit);
    serial.emit('data', 'tick');
    assert.equal(played.length, 4, 'shortcuts must stop during shutdown');
    await waitFor(() => quitCalls === 2);
    assert.equal(closedSerial, closedBeforeQuit + 1);
    assert.equal(shutdowns, 1);
});

test('serial lifecycle ignores stale port callbacks after a COM-port change and stops reconnecting on exit', () => {
    const instances = [];
    class Port extends EventEmitter {
        constructor(options) { super(); this.options = options; instances.push(this); }
        pipe(parser) { return parser; }
        close(callback) { this.closeCallback = callback; }
    }
    const source = fs.readFileSync(path.resolve(__dirname, '../src/services/serialService.js'), 'utf8');
    const callbacks = [];
    const module = { exports: {} };
    const run = vm.runInNewContext(`(function(require, module) { ${source}\n })`, {
        console: { log() {}, error() {} },
        setInterval: callback => { callbacks.push(callback); return callbacks.length; },
        clearInterval() {}, setTimeout() {}
    });
    run(name => name === 'serialport' ? { SerialPort: Port } : name === '@serialport/parser-readline'
        ? { ReadlineParser: EventEmitter } : require(name), module);
    const service = module.exports;
    const data = [];
    service.on('data', value => data.push(value));
    service.connect('COM3'); const old = instances[0]; old.emit('open');
    const oldParser = service.parser;
    service.closeConnection(); service.connect('COM8'); const current = instances[1]; current.emit('open');
    old.emit('close'); oldParser.emit('data', 'tick');
    assert.equal(service.isConnected, true);
    assert.deepEqual(data, []);
    service.parser.emit('data', 'tick'); assert.deepEqual(data, ['tick']);
    service.closeConnection(); current.emit('close'); service.attemptReconnect();
    assert.equal(service.shouldReconnect, false);
    assert.equal(callbacks.length, 0);
});
