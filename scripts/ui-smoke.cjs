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
    await controller.updateCue({ ...config.getCueByNumber(3), name: 'MMMMMMMMMMMMMMM', calrecGpo: 20, feedbackGpi: 20 }, 3);
    await capture('cue-editor');
    const layout = await js(`(() => {
        const footer=document.querySelector('footer').getBoundingClientRect();
        return {mode:document.documentElement.dataset.mode,footer:footer.top,
            buttons:[...document.querySelectorAll('.button-palette .btn-square')].map(button=>{
                const r=button.getBoundingClientRect(),label=button.querySelector('.cue-label').getBoundingClientRect(),
                    keys=button.querySelector('.modifier-container').getBoundingClientRect(),
                    trigger=button.querySelector('.cue-trigger').getBoundingClientRect(),
                    feedback=button.querySelector('.cue-feedback').getBoundingClientRect();
                const inside=item=>item.left>=r.left-1&&item.right<=r.right+1&&item.top>=r.top-1&&item.bottom<=r.bottom+1;
                return {number:button.dataset.cue,width:r.width,height:r.height,labelBottom:label.bottom,keyTop:keys.top,
                    keyBottom:keys.bottom,triggerTop:trigger.top,feedbackTop:feedback.top,
                    ok:r.height>0&&[label,keys,trigger,feedback].every(inside)&&label.bottom<=keys.top+1&&
                        keys.bottom<=Math.min(trigger.top,feedback.top)+1&&trigger.right<=feedback.left+1&&r.bottom<=footer.top};
            })};
    })()`);
    fs.writeFileSync(path.join(output, 'layout.json'), JSON.stringify(layout, null, 2));
    assert.equal(layout.buttons.every(button => button.ok), true, `labels, shortcuts and signal indicators must fit: ${JSON.stringify(layout)}`);
    assert.equal(await js("document.querySelector('[data-cue=\"1\"] .modifier-container').children.length"), 1);
    assert.equal(await js("document.querySelector('[data-cue=\"1\"] .key-indicator').textContent"), 'Ctrl+Alt+Shift+Win+F24');
    assert.equal(await js("(()=>{const pill=document.querySelector('[data-cue=\"1\"] .key-indicator');return pill.scrollWidth<=pill.clientWidth+1;})()"), true, 'long shortcuts must fit at default size');
    assert.equal(await js("document.querySelector('[data-cue=\"3\"] .cue-trigger').textContent"), 'T: 20');
    assert.equal(await js("document.querySelector('[data-cue=\"3\"] .cue-feedback').textContent"), 'F: 20');
    assert.equal(await js("document.querySelector('[data-cue=\"3\"]').title.includes('MMMMMMMMMMMMMMM')"), true);
    await js("document.getElementById('cue-config-container').classList.add('hidden');document.getElementById('notification').classList.add('hidden')");
    await capture('main');
    win.setContentSize(320,560);
    await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    assert.equal(await js("document.documentElement.scrollWidth<=window.innerWidth"), true, 'compact palette must not overflow a narrow window');
    await capture('narrow');
    win.setContentSize(contentWidth,contentHeight);
    await js("require('./js/config.js').showAppConfig()");
    await js("document.getElementById('v-pills-general-tab').click()");
    await expect("document.getElementById('v-pills-general').classList.contains('show')", 'General tab');
    await capture('general');
    await js("document.getElementById('v-pills-appearance-tab').click()");
    await expect("document.getElementById('v-pills-appearance').classList.contains('show')", 'Appearance tab');
    assert.equal(await js("document.querySelectorAll('#v-pills-appearance input,#v-pills-appearance select').length"), 2);
    const savedColor = config.selectedCueBackground;
    const savedLabelSize = config.cueLabelFontSize;
    await js("document.getElementById('selected-cue-background').value='#286b5f';document.getElementById('cue-label-font-size').value='18';document.getElementById('cue-label-font-size').dispatchEvent(new Event('input'))");
    assert.equal(config.selectedCueBackground,savedColor,'preview must not persist unsaved color changes');
    assert.equal(await js("document.documentElement.style.getPropertyValue('--selected-cue-background')"), savedColor);
    assert.equal(await js("document.getElementById('appearance-preview-button').style.getPropertyValue('--selected-cue-background')"),'#286b5f');
    assert.equal(config.cueLabelFontSize,savedLabelSize,'label-size preview must not persist without Save');
    assert.equal(await js("document.documentElement.style.getPropertyValue('--cue-label-font-size')"),savedLabelSize+'px');
    assert.equal(await js("document.getElementById('appearance-preview-button').style.getPropertyValue('--cue-label-font-size')"),'18px');
    await js("require('./js/config.js').closeAppConfig()");
    await js("require('./js/config.js').showAppConfig()");
    assert.equal(await js("document.getElementById('selected-cue-background').value"),savedColor);
    assert.equal(await js("document.getElementById('cue-label-font-size').value"),String(savedLabelSize));
    await js("document.getElementById('cue-label-font-size').value='9';require('./js/config.js').setAppConfig()");
    assert.equal(config.cueLabelFontSize,savedLabelSize,'invalid label size must not be saved');
    await js("document.getElementById('selected-cue-background').value='#286b5f';document.getElementById('cue-label-font-size').value='32';require('./js/config.js').setAppConfig()");
    assert.equal(config.selectedCueBackground,'#286b5f');
    assert.equal(config.cueLabelFontSize,32);
    assert.equal(await js("(()=>{const b=document.querySelector('[data-cue=\"1\"]');return b.querySelector('.cue-label').getBoundingClientRect().bottom<=b.querySelector('.modifier-container').getBoundingClientRect().top+1;})()"),true,'largest allowed label must not overlap the shortcut');
    await js("require('./js/config.js').showAppConfig()");
    await js(`document.getElementById('selected-cue-background').value=${JSON.stringify(savedColor)};document.getElementById('cue-label-font-size').value=${JSON.stringify(String(savedLabelSize))};require('./js/config.js').setAppConfig()`);
    await js("require('./js/config.js').showAppConfig()");
    await js("document.getElementById('notification').classList.add('hidden')");
    await capture('appearance');
    await js("document.getElementById('v-pills-dom-tab').click()"); await capture('communications');
    assert.deepEqual(errors, []);
    const report = { passed: true, electron: process.versions.electron, node: process.versions.node,
        nativeBindingsLoaded: true, rendererArchive, contentSize: [contentWidth, contentHeight], cueCount: 9, dropdownOptions: 21, playCalls: played,
        settingsCombinations: combinations,
        checks: ['remote selection', 'GPI feedback', 'one-shot Play/Stop', 'duplicate validation',
            'unsaved cue editor preserved', 'unsaved communication settings preserved', 'version', 'native ABI',
            'single-key capture', 'four-modifier capture', 'unsupported capture preserves binding',
            'all eight global/shared/mode combinations', 'compact cue layout', 'two-digit signal badges', 'long shortcut pill',
            'narrow window', 'two Appearance controls', 'color/label-size preview/cancel/save', 'label-size bounds', 'Stop shortcut capture'] };
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log('ELECTRON UI SMOKE PASS', JSON.stringify(report));
}).catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(async () => {
    await service?.shutdown();
    await provider?.close();
    win?.destroy();
    app.exit(process.exitCode || 0);
});
