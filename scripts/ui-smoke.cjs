'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AppConfig } = require('../src/services/appConfig');
const { CalrecService } = require('../src/services/calrecService');
const { CueController } = require('../src/services/cueController');
const { EventEmitter } = require('events');
const { Provider, waitFor, fastTiming } = require('../test/support/provider');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'keystroker-ui-')));
app.commandLine.appendSwitch('disable-gpu');
app.on('window-all-closed', () => {});
const version = require('../package.json').version;
const rendererArchive = process.argv[2] ? path.resolve(process.argv[2]) : null;
const output = path.resolve(__dirname, '../out', `${version}-smoke`, rendererArchive ? 'packaged-ui' : '.');
fs.mkdirSync(output, { recursive: true });
let provider, service, win;

app.whenReady().then(async () => {
    // Loading bindings under the real Electron ABI must succeed; never send keys.
    require('robotjs'); require('node-window-manager'); require('serialport');
    provider = await new Provider().start();
    service = new CalrecService({ ...fastTiming, heartbeat: 10000 });
    const config = new AppConfig();
    config.setConfig({ mode: 'calrec', calrec: { host: '127.0.0.1', port: provider.port, playGpo: 20,
        stopOnFaderClose: true, stopShortcut: { key: 's', modifiers: ['control'] }, stopApplication: 'vlc.exe' } });
    for (let n = 1; n <= 2; n++) config.modifyCue({ ...config.getCueByNumber(n), name: `Clip ${n}`, app: 'vlc.exe',
        keyTap: { key: 'space', modifiers: [] }, calrecGpo: n, feedbackGpi: n }, n);
    config.setCueToActive(1);
    const played = [];
    const serial = new EventEmitter();
    serial.connect = () => serial.emit('connected');
    serial.closeConnection = () => serial.emit('disconnected');
    const controller = new CueController(config, service, cue => played.push(cue.name), serial);
    ipcMain.handle('getConfig', () => ({ ...config.getConfig(), appVersion: require('../package.json').version }));
    ipcMain.handle('getCalrecStatus', () => service.getStatus());
    ipcMain.handle('getCommunicationStatus', () => controller.getCommunicationStatus());
    ipcMain.handle('getCueByNumber', (_event, number) => config.getCueByNumber(number));
    ipcMain.handle('setCueToActive', (_event, number) => controller.select(number));
    ipcMain.handle('modifyCue', (_event, cue, number) => controller.updateCue(cue, number));
    ipcMain.handle('setConfig', (_event, next) => controller.updateConfig(next));
    const send = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };
    controller.on('selection', data => send('cue-selection', data));
    controller.on('communication-status', data => send('communication-status', data));
    controller.on('diagnostic', message => send('cue-diagnostic', message));
    service.on('status', status => send('calrec-status', status));
    const frameProbe = new BrowserWindow({ width: 630, height: 740, show: false });
    const [contentWidth, contentHeight] = frameProbe.getContentSize();
    win = new BrowserWindow({ width: contentWidth, height: contentHeight, useContentSize: true, show: false,
        webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false, offscreen: true } });
    frameProbe.destroy();
    const errors = [];
    win.webContents.on('render-process-gone', (_event, details) => errors.push(details.reason));
    await win.loadFile(path.join(rendererArchive || path.resolve(__dirname, '..'), 'src/renderer/index.html'));
    win.webContents.setZoomFactor(0.8);
    await controller.start();
    const js = source => win.webContents.executeJavaScript(source);
    await js("const style = document.createElement('style'); style.textContent = '* { transition: none !important; animation: none !important; }'; document.head.append(style)");
    const expect = async (source, label) => {
        const deadline = Date.now() + 4000;
        while (!(await js(source))) {
            if (Date.now() > deadline) throw new Error(`UI assertion timed out: ${label}`);
            await new Promise(resolve => setTimeout(resolve, 20));
        }
    };
    const capture = async name => {
        await new Promise(resolve => setTimeout(resolve, 100));
        fs.writeFileSync(path.join(output, `${name}.png`), (await win.webContents.capturePage()).toPNG());
    };
    await expect("document.getElementById('communication-dot').dataset.color === 'green'", 'connection status');
    await expect(`document.getElementById('app-version').textContent.includes(${JSON.stringify(version)})`, 'dynamic version');
    assert.equal(await js("document.querySelectorAll('.button-palette .btn-square').length"), 9);
    assert.equal(await js("document.querySelectorAll('#communication-led').length"), 1);
    assert.equal(await js("[...document.querySelectorAll('.calrec-mapping')].every(e => e.options.length === 21 && e.options[20].value === '20')"), true);
    await capture('main');
    await js("require('./js/config.js').showCueConfig(1)");
    await js("document.getElementById('name').value = 'UNSAVED'; document.getElementById('cue-calrec-gpo').value = '7'");
    provider.output([[1, true]]);
    await expect("document.querySelector('[data-cue=\"2\"]').classList.contains('is-active-cue')", 'remote cue selection');
    assert.equal(await js("document.getElementById('name').value"), 'UNSAVED');
    assert.equal(await js("document.getElementById('cue-calrec-gpo').value"), '7');
    await capture('cue-editor');
    // A duplicate assignment must keep the editor open and leave persisted mappings alone.
    await js("document.getElementById('cue-calrec-gpo').value = '2'; require('./js/config.js').saveCueConfig()");
    assert.equal(config.getCueByNumber(1).calrecGpo, 1);
    assert.equal(await js("document.getElementById('cue-config-container').classList.contains('hidden')"), false);
    assert.equal(await js("document.getElementById('notification-text').textContent.includes('already assigned')"), true);
    await js("require('./js/config.js').showAppConfig()");
    const originalPort = config.getSerialPort();
    config.setConfig({ serialPort: 'COM27' });
    await js("require('./js/config.js').fetchAppConfig(true)");
    assert.equal(await js("document.getElementById('serial-port').value"), 'COM27');
    config.setConfig({ serialPort: originalPort });
    await js("require('./js/config.js').fetchAppConfig(true)");
    await js("document.getElementById('v-pills-dom-tab').click()");
    await expect("document.getElementById('mode-calrec').checked", 'saved communication settings');
    await expect("document.getElementById('v-pills-dom').classList.contains('show')", 'communication tab visible');
    await js("document.getElementById('notification').classList.add('hidden')");
    await js("document.getElementById('calrec-host').value = '10.99.99.99'");
    provider.output([[0, true]]);
    await expect("document.querySelector('[data-cue=\"1\"]').classList.contains('is-active-cue')", 'selection while settings open');
    assert.equal(await js("document.getElementById('calrec-host').value"), '10.99.99.99');
    await js("document.getElementById('calrec-host').value = '127.0.0.1'");
    await capture('communications');
    await js("document.getElementById('calrec-play-gpo').value = '19'; require('./js/config.js').setAppConfig()");
    assert.equal(config.calrec.playGpo, 19);
    provider.output([[18, true]]); await waitFor(() => played.length === 1);
    provider.output([[18, true]]);
    provider.output([[18, false]]);
    await waitFor(() => !service.outputs.states.get(18) && played.length === 2);
    provider.output([[18, true]]); await waitFor(() => played.length === 3);
    assert.deepEqual(played, ['Clip 1', 'Stop', 'Clip 1']);
    await waitFor(() => service.status.feedback === 'synced');
    assert.equal(provider.inputs.get(0), true); assert.equal(provider.inputs.get(1), false);
    // Record keys through the actual renderer, without delivering any OS keystrokes.
    await js("require('./js/config.js').showCueConfig(1)");
    const record = async (id, event) => js(`(() => {const input=document.getElementById(${JSON.stringify(id)});input.focus();input.click();return input.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ bubbles: true, cancelable: true, ...event })}));})()`);
    await record('key', { code: 'KeyA', key: 'a' });
    assert.equal(await js("document.getElementById('key').value"), 'A');
    await js("require('./js/config.js').saveCueConfig()");
    assert.deepEqual(config.getCueByNumber(1).keyTap, { key: 'a', modifiers: [] });
    await js("require('./js/config.js').showCueConfig(1)");
    await record('key', { code: 'F24', key: 'F24', ctrlKey: true, altKey: true, shiftKey: true, metaKey: true });
    assert.equal(await js("document.getElementById('key').value"), 'Ctrl+Alt+Shift+Win+F24');
    await record('key', { code: 'Pause', key: 'Pause' });
    assert.equal(await js("document.getElementById('key').value"), 'Ctrl+Alt+Shift+Win+F24');
    await js("require('./js/config.js').saveCueConfig()");
    assert.deepEqual(config.getCueByNumber(1).keyTap.modifiers, ['control', 'alt', 'shift', 'command']);
    assert.equal(played.length, 3, 'shortcut recording must not execute shortcuts');
    const combinations = [];
    await js("require('./js/config.js').showAppConfig()");
    await js("document.getElementById('mode-usb').checked=true;document.getElementById('mode-usb').dispatchEvent(new Event('change'))");
    assert.equal(config.mode, 'calrec');
    assert.equal(await js("document.getElementById('communication-label').textContent"), 'Calrec Mixer');
    await js("require('./js/config.js').closeAppConfig()");
    assert.equal(config.mode, 'calrec', 'Cancel must not change the running mode');
    for (const mode of ['usb', 'calrec']) for (const global of [false, true]) for (const shared of [false, true]) {
        await js("require('./js/config.js').showAppConfig()");
        await js(`(() => {document.getElementById('mode-${mode}').checked=true;document.getElementById('allow-globals').checked=${global};document.getElementById('shared-app-enabled').checked=${shared};document.getElementById('shared-app').value='shared.exe';document.getElementById('allow-globals').dispatchEvent(new Event('change'));})()`);
        assert.equal(await js("document.getElementById('shared-app-enabled').disabled"), global);
        assert.equal(await js("document.getElementById('shared-app').disabled"), global || !shared);
        assert.equal(await js("document.getElementById('stop-application-field').hidden"), global || shared);
        assert.equal(await js("document.getElementById('usb-settings').hidden"), mode === 'calrec');
        assert.equal(await js("document.getElementById('calrec-settings').hidden"), mode !== 'calrec');
        await js("require('./js/config.js').setAppConfig()");
        assert.equal(config.mode, mode); assert.equal(config.allowGlobals, global);
        assert.equal(config.sharedApplication.enabled, shared);
        await js("require('./js/config.js').showCueConfig(1)");
        assert.equal(await js("document.getElementById('cue-application-field').hidden"), global || shared);
        assert.equal(await js("getComputedStyle(document.querySelector('.cue-signals')).display === 'none'"), mode === 'usb');
        assert.equal(await js("document.getElementById('communication-label').textContent"), mode === 'usb' ? 'GPIO BOX' : 'Calrec Mixer');
        assert.equal(config.getCueByNumber(1).app, 'vlc.exe');
        combinations.push({ mode, global, shared });
    }
    await controller.updateConfig({ mode: 'calrec', allowGlobals: false, sharedApplication: { enabled: false } });
    await js("require('./js/config.js').fetchAppConfig();");
    await js("require('./js/config.js').showAppConfig()");
    await record('stop-key', { code: 'KeyX', key: 'x', ctrlKey: true });
    await js("require('./js/config.js').setAppConfig()");
    assert.deepEqual(config.calrec.stopShortcut, { key: 'x', modifiers: ['control'] });
    await js("require('./js/config.js').showCueConfig(1)");
    await js("document.getElementById('notification').classList.add('hidden')");
    await capture('cue-editor');
    const layout = await js(`(() => { const footer=document.querySelector('footer').getBoundingClientRect();return {mode:document.documentElement.dataset.mode,settings:document.getElementById('app-config-div').className,main:document.getElementById('app-main-div').className,footer:footer.top,buttons:[...document.querySelectorAll('.button-palette .btn-square')].map(button=>{const r=button.getBoundingClientRect(),label=button.querySelector('.cue-label').getBoundingClientRect(),keys=button.querySelector('.modifier-container').getBoundingClientRect(),signals=button.querySelector('.cue-signals').getBoundingClientRect();return {number:button.dataset.cue,bottom:r.bottom,labelBottom:label.bottom,keyTop:keys.top,keyBottom:keys.bottom,signalTop:signals.top,signalBottom:signals.bottom,ok:r.height>0&&label.bottom<=keys.top+1&&keys.bottom<=signals.top+1&&signals.bottom<=r.bottom&&r.bottom<=footer.top};})};})()`);
    fs.writeFileSync(path.join(output, 'layout.json'), JSON.stringify(layout, null, 2));
    assert.equal(layout.buttons.every(button => button.ok), true, `labels, shortcuts and signal indicators must fit: ${JSON.stringify(layout)}`);
    await js("document.getElementById('cue-config-container').classList.add('hidden');document.getElementById('notification').classList.add('hidden')");
    await capture('main');
    await js("require('./js/config.js').showAppConfig()");
    await js("document.getElementById('v-pills-general-tab').click()");
    await expect("document.getElementById('v-pills-general').classList.contains('show')", 'General tab');
    await capture('general');
    await js("document.getElementById('v-pills-dom-tab').click()"); await capture('communications');
    assert.deepEqual(errors, []);
    const report = { passed: true, electron: process.versions.electron, node: process.versions.node,
        nativeBindingsLoaded: true, rendererArchive, contentSize: [contentWidth, contentHeight], cueCount: 9, dropdownOptions: 21, playCalls: played,
        settingsCombinations: combinations,
        checks: ['remote selection', 'GPI feedback', 'one-shot Play/Stop', 'duplicate validation',
            'unsaved cue editor preserved', 'unsaved communication settings preserved', 'version', 'native ABI',
            'single-key capture', 'four-modifier capture', 'unsupported capture preserves binding',
            'all eight global/shared/mode combinations', 'cue indicator layout', 'Stop shortcut capture'] };
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log('ELECTRON UI SMOKE PASS', JSON.stringify(report));
}).catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(async () => {
    await service?.shutdown();
    await provider?.close();
    win?.destroy();
    app.exit(process.exitCode || 0);
});
