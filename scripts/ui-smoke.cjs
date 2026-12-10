'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AppConfig } = require('../src/services/appConfig');
const { CalrecService } = require('../src/services/calrecService');
const { CueController } = require('../src/services/cueController');
const { Provider, waitFor, fastTiming } = require('../test/support/provider');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'keystroker-ui-')));
app.commandLine.appendSwitch('disable-gpu');
const output = path.resolve(__dirname, '../out/v2-smoke');
fs.mkdirSync(output, { recursive: true });
let provider, service, win;

app.whenReady().then(async () => {
    // Loading bindings under the real Electron ABI must succeed; never send keys.
    require('robotjs'); require('node-window-manager'); require('serialport');
    provider = await new Provider().start();
    service = new CalrecService({ ...fastTiming, heartbeat: 10000 });
    const config = new AppConfig();
    config.setConfig({ allowGlobals: true, calrec: { enabled: true, host: '127.0.0.1', port: provider.port, playGpo: 20 } });
    for (let n = 1; n <= 2; n++) config.modifyCue({ ...config.getCueByNumber(n), name: `Clip ${n}`, app: '',
        keyTap: { key: 'space', modifiers: [] }, calrecGpo: n, feedbackGpi: n }, n);
    config.setCueToActive(1);
    const played = [];
    const controller = new CueController(config, service, cue => played.push(cue.name));
    ipcMain.handle('getConfig', () => ({ ...config.getConfig(), appVersion: require('../package.json').version }));
    ipcMain.handle('getCalrecStatus', () => service.getStatus());
    ipcMain.handle('getCueByNumber', (_event, number) => config.getCueByNumber(number));
    ipcMain.handle('setCueToActive', (_event, number) => controller.select(number));
    ipcMain.handle('modifyCue', (_event, cue, number) => controller.updateCue(cue, number));
    ipcMain.handle('setConfig', (_event, next) => controller.updateConfig(next));
    const send = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };
    controller.on('selection', data => send('cue-selection', data));
    controller.on('diagnostic', message => send('cue-diagnostic', message));
    service.on('status', status => send('calrec-status', status));
    win = new BrowserWindow({ width: 630, height: 740, show: false,
        webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
    const errors = [];
    win.webContents.on('render-process-gone', (_event, details) => errors.push(details.reason));
    await win.loadFile(path.resolve(__dirname, '../src/renderer/index.html'));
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
    await expect("document.getElementById('calrec-led').textContent.includes('synced')", 'connection/feedback status');
    await expect("document.getElementById('app-version').textContent.includes('2.0.0')", 'dynamic version');
    assert.equal(await js("document.querySelectorAll('.button-palette .btn-square').length"), 9);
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
    await js("require('./js/config.js').showAppConfig(); document.getElementById('v-pills-dom-tab').click()");
    await expect("document.getElementById('calrec-enabled').checked", 'saved communication settings');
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
    await waitFor(() => !service.outputs.states.get(18));
    provider.output([[18, true]]); await waitFor(() => played.length === 2);
    assert.deepEqual(played, ['Clip 1', 'Clip 1']);
    await waitFor(() => service.status.feedback === 'synced');
    assert.equal(provider.inputs.get(0), true); assert.equal(provider.inputs.get(1), false);
    assert.deepEqual(errors, []);
    const report = { passed: true, electron: process.versions.electron, node: process.versions.node,
        nativeBindingsLoaded: true, cueCount: 9, dropdownOptions: 21, playCalls: played,
        checks: ['remote selection', 'GPI feedback', 'one-shot Play', 'duplicate validation',
            'unsaved cue editor preserved', 'unsaved communication settings preserved', 'version', 'native ABI'] };
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log('ELECTRON UI SMOKE PASS', JSON.stringify(report));
}).catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(async () => {
    await service?.shutdown();
    await provider?.close();
    win?.destroy();
    app.exit(process.exitCode || 0);
});
