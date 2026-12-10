'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { AppConfig } = require('../src/services/appConfig');
const { CueController } = require('../src/services/cueController');

const cueEdit = (config, n, patch) => ({ ...config.getCueByNumber(n), ...patch });
function controllerSetup() {
    const config = new AppConfig();
    config.setConfig({ calrec: { enabled: true, playGpo: 20 } });
    const calrec = new EventEmitter();
    calrec.setFeedback = (gpis, selected) => { calrec.feedback = { gpis, selected }; };
    calrec.configure = async () => {};
    const played = [];
    const controller = new CueController(config, calrec, cue => played.push(cue.name));
    return { config, calrec, controller, played };
}

test('1.2 configuration migrates without losing selection, COM port, appearance or shortcuts', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'keystroker-config-'));
    const file = path.join(folder, 'config.json');
    const old = { _serialPort: 'COM8', allowGlobals: true, selectedCueBackground: '#123456', buttonFontFamily: 'Calibri, Arial, sans-serif',
        cueLabelFontSize: 'big', shortcutLabelFontSize: 'big', buttonFontWeight: '700',
        cues: { cue3: { active: true, name: 'Clip Three', app: '', keyTap: { key: 'f3', modifiers: ['shift'] } } }, configFilePath: 'old-location' };
    fs.writeFileSync(file, JSON.stringify(old));
    const config = new AppConfig(); config.setConfigFilePath(file);
    assert.equal(config.getSerialPort(), 'COM8');
    assert.equal(config.selectedCueBackground, '#123456');
    assert.equal(config.cueLabelFontSize, 16, 'legacy named sizes start at the smaller default');
    for (const retired of ['shortcutLabelFontSize', 'buttonFontFamily', 'buttonFontWeight']) {
        assert.equal(Object.hasOwn(config.getConfig(), retired), false, 'retired typography must not override the fixed style');
    }
    assert.equal(config.getActiveCue().name, 'Clip Three');
    assert.deepEqual(config.getActiveCue().keyTap, old.cues.cue3.keyTap);
    assert.equal(config.mode, 'usb');
    assert.deepEqual(config.sharedApplication, { enabled: false, application: '' });
    assert.deepEqual(config.calrec, { host: '10.10.10.15', port: 62001, playGpo: null,
        stopOnFaderClose: false, stopShortcut: null, stopApplication: '' });
    assert.equal(config.configFilePath, file);
    assert.ok(Object.values(config.cues).every(c => c.calrecGpo === null && c.feedbackGpi === null));
    config.setConfig({ cueLabelFontSize: 18 });
    assert.throws(() => config.setConfig({ cueLabelFontSize: 9 }), /10 to 32/);
    assert.throws(() => config.setConfig({ cueLabelFontSize: 33 }), /10 to 32/);
    config.setCueToActive(4);
    const reloaded = new AppConfig(); reloaded.setConfigFilePath(file);
    assert.equal(reloaded.getCueByNumber(4).active, true);
    assert.equal(reloaded.getCueByNumber(3).name, 'Clip Three');
    assert.equal(reloaded.selectedCueBackground, '#123456');
    assert.equal(reloaded.cueLabelFontSize, 18);
    assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(file, 'utf8')), 'buttonFontFamily'), false);
});

test('mappings validate conflicts and can be cleared; endpoint validation is transactional', () => {
    const config = new AppConfig();
    config.modifyCue(cueEdit(config, 1, { calrecGpo: 1, feedbackGpi: 1 }), 1);
    assert.throws(() => config.modifyCue(cueEdit(config, 2, { calrecGpo: 1 }), 2), /already assigned/);
    assert.throws(() => config.modifyCue(cueEdit(config, 2, { feedbackGpi: 1 }), 2), /already assigned/);
    assert.throws(() => config.setConfig({ calrec: { playGpo: 1 } }), /reserved for Play/);
    assert.throws(() => config.setConfig({ calrec: { port: 0 } }), /port/);
    assert.throws(() => config.setConfig({ calrec: { host: 'not an ip' } }), /IPv4/);
    assert.throws(() => config.modifyCue(cueEdit(config, 1, { calrecGpo: 21 }), 1), /1–20/);
    assert.equal(config.calrec.port, 62001);
    config.modifyCue(cueEdit(config, 1, { calrecGpo: null, feedbackGpi: null }), 1);
    assert.equal(config.getCueByNumber(1).calrecGpo, null);
    assert.equal(config.getCueByNumber(1).feedbackGpi, null);
});

test('selection is applied before Play and the lowest cue wins a simultaneous tie', () => {
    const { config, controller, played, calrec } = controllerSetup();
    config.modifyCue(cueEdit(config, 1, { name: 'One', calrecGpo: 2, feedbackGpi: 5 }), 1);
    config.modifyCue(cueEdit(config, 2, { name: 'Two', calrecGpo: 1, feedbackGpi: 6 }), 2);
    controller.select(2);
    controller.handleGpos([{ gpo: 20, active: true }, { gpo: 1, active: true }, { gpo: 2, active: true }]);
    assert.deepEqual(played, ['One']);
    assert.equal(config.getCueByNumber(1).active, true);
    assert.equal(calrec.feedback.selected, 5);
    controller.select(1, 'mouse');
    controller.handleGpos([{ gpo: 1, active: true }]);
    assert.equal(config.getCueByNumber(1).active, true, 'held signals must not override mouse selection');
    controller.handleGpos([{ gpo: 1, active: false }]);
    controller.handleGpos([{ gpo: 1, active: true }]);
    assert.equal(config.getCueByNumber(2).active, true);
    controller.handleGpos([{ gpo: 1, active: false }]);
    assert.equal(config.getCueByNumber(2).active, true);
});

test('initial GPO states never select/play; no selected cue or execution failure is handled', () => {
    const { config, controller, played } = controllerSetup();
    config.modifyCue(cueEdit(config, 1, { calrecGpo: 1 }), 1);
    const diagnostics = []; controller.on('diagnostic', message => diagnostics.push(message));
    controller.handleGpos([{ gpo: 1, active: true, initial: true }, { gpo: 20, active: true, initial: true }]);
    assert.equal(config.getActiveCue(), null); assert.equal(played.length, 0);
    assert.equal(controller.play('calrec'), false);
    assert.match(diagnostics[0], /select a cue/);
    controller.select(1);
    controller.execute = () => { throw new Error('window not found'); };
    assert.equal(controller.play('tray'), false);
    assert.match(diagnostics[1], /window not found/);
});

test('feedback requests do not block cue selection or Play and settings calls remain ordered', async () => {
    const { config, controller, played, calrec } = controllerSetup();
    config.modifyCue(cueEdit(config, 1, { name: 'One', feedbackGpi: 1 }), 1);
    config.modifyCue(cueEdit(config, 2, { name: 'Two', feedbackGpi: 2 }), 2);
    calrec.setFeedback = () => new Promise(() => {});
    controller.select(1); controller.select(2); controller.play();
    assert.deepEqual(played, ['Two']);
    await Promise.all([controller.updateCue(cueEdit(config, 1, { name: 'Updated' }), 1),
        controller.updateConfig({ calrec: { playGpo: 19 } })]);
    assert.equal(config.getCueByNumber(1).name, 'Updated');
    assert.equal(config.calrec.playGpo, 19);
});

test('failed disk saves do not silently apply an unsaved cue selection or mapping', () => {
    const config = new AppConfig();
    config.saveToFile = () => { throw new Error('disk full'); };
    assert.throws(() => config.setCueToActive(2), /disk full/);
    assert.equal(config.getActiveCue(), null);
    assert.throws(() => config.modifyCue(cueEdit(config, 1, { feedbackGpi: 10 }), 1), /disk full/);
    assert.equal(config.getCueByNumber(1).feedbackGpi, null);
});
