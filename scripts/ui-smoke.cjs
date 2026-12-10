'use strict';
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { Provider, waitFor, fastTiming } = require('../test/support/provider');
const rendererArchive = process.argv[2] ? path.resolve(process.argv[2]) : null;
const runtimeRequire = rendererArchive ? require('module').createRequire(path.join(rendererArchive, 'package.json')) : require;
const { AppConfig } = runtimeRequire(rendererArchive ? './src/services/appConfig' : '../src/services/appConfig');
const { CalrecService } = runtimeRequire(rendererArchive ? './src/services/calrecService' : '../src/services/calrecService');
const { CueController } = runtimeRequire(rendererArchive ? './src/services/cueController' : '../src/services/cueController');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'keystroker-ui-')));
app.commandLine.appendSwitch('disable-gpu');
if (process.env.KEYSTROKER_UI_SCALE) app.commandLine.appendSwitch('force-device-scale-factor', process.env.KEYSTROKER_UI_SCALE);
app.on('window-all-closed', () => {});
const version = require('../package.json').version;
const output = path.resolve(__dirname, '../out', `${version}-smoke`, rendererArchive ? 'packaged-ui' : '.',
    process.env.KEYSTROKER_UI_SCALE ? `scale-${process.env.KEYSTROKER_UI_SCALE}` : '.');
fs.mkdirSync(output, { recursive: true });
let provider, service, win;

app.whenReady().then(async () => {
    for (const name of ['robotjs', 'node-window-manager', 'serialport']) runtimeRequire(name);
    provider = await new Provider().start();
    provider.inputs.set(74, true); // An unassigned mixer GPI must survive every test and cleanup.
    provider.outputs.set(79, true); provider.outputs.set(78, true); // Held Play and Shotbox at startup.
    service = new CalrecService({ ...fastTiming, heartbeat: 10000 });
    const config = new AppConfig();
    config.setConfig({ mode: 'calrec', calrec: { host: '127.0.0.1', port: provider.port, playGpo: 80,
        stopOnFaderClose: true, stopShortcut: { key: 's', modifiers: ['control'] }, stopApplication: 'vlc.exe' } });
    const names = ['News Intro', 'Weather', 'Sports', 'Interview', 'Music Bed', 'Commercial', 'Traffic', 'Closing', 'Emergency'];
    for (let n = 1; n <= 36; n++) {
        config.modifyCue({ ...config.getCueByNumber(n), name: names[n - 1] || `Cue ${n}`, app: 'vlc.exe',
            keyTap: { key: n <= 9 ? String(n) : 'p', modifiers: ['control'] }, calrecGpo: n, feedbackGpi: n }, n);
        config.modifyShotbox({ ...config.getShotboxByNumber(n), name: `Shot ${n}`, app: 'shotplayer.exe',
            keyTap: { key: 'f1', modifiers: ['alt'] }, calrecGpo: n === 36 ? 79 : n + 36, feedbackGpi: n === 36 ? 80 : n + 36 }, n);
    }
    config.setCueToActive(2); config.setActiveButton('shotbox', 36);
    const played = [];
    const serial = new EventEmitter();
    serial.connect = () => serial.emit('connected'); serial.closeConnection = () => serial.emit('disconnected');
    const controller = new CueController(config, service, button => played.push(button.name), serial);
    const handlers = {
        getConfig: () => ({ ...config.getConfig(), appVersion: version, stateRevision: controller.stateRevision,
            navigationRevision: controller.navigationRevision }), getCalrecStatus: () => service.getStatus(),
        getCommunicationStatus: () => controller.getCommunicationStatus(),
        getCueByNumber: (_event, n) => config.getCueByNumber(n), modifyCue: (_event, button, n) => controller.updateCue(button, n),
        setCueToActive: (_event, n) => controller.select(n), getShotboxByNumber: (_event, n) => config.getShotboxByNumber(n),
        modifyShotbox: (_event, button, n) => controller.updateShotbox(button, n), triggerShotbox: (_event, n) => controller.triggerShotbox(n),
        setActiveBank: (_event, bank) => controller.navigate(bank), setConfig: (_event, next) => controller.updateConfig(next)
    };
    for (const [name, handler] of Object.entries(handlers)) ipcMain.handle(name, handler);
    const send = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };
    controller.on('selection', data => send('cue-selection', data));
    controller.on('bank-navigation', data => send('bank-navigation', data));
    controller.on('communication-status', data => send('communication-status', data));
    controller.on('diagnostic', message => send('cue-diagnostic', message));
    service.on('status', status => send('calrec-status', status));
    const frameProbe = new BrowserWindow({ width: 630, height: 665, resizable: false, maximizable: false, fullscreenable: false, show: false });
    const [contentWidth, contentHeight] = frameProbe.getContentSize(); frameProbe.destroy();
    win = new BrowserWindow({ width: contentWidth, height: contentHeight, useContentSize: true,
        resizable: false, maximizable: false, fullscreenable: false, show: false,
        webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false, offscreen: true } });
    const errors = [];
    win.webContents.on('render-process-gone', (_event, details) => errors.push(details.reason));
    win.webContents.on('console-message', (_event, level, message) => { if (level === 3) errors.push(message); });
    await win.loadFile(path.join(rendererArchive || path.resolve(__dirname, '..'), 'src/renderer/index.html'));
    win.webContents.setZoomFactor(.8);
    await controller.start();
    const js = source => win.webContents.executeJavaScript(source);
    const ui = expression => js(`require('./js/config.js').${expression}`);
    const expect = async (source, label) => {
        const deadline = Date.now() + 4000;
        while (!(await js(source))) {
            if (Date.now() > deadline) throw new Error(`UI assertion timed out: ${label}`);
            await new Promise(resolve => setTimeout(resolve, 20));
        }
    };
    const capture = async name => {
        await js("document.getElementById('notification').classList.add('hidden')");
        await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
        win.webContents.invalidate();
        await new Promise(resolve => setTimeout(resolve, 80));
        if (name === 'general-global-shortcuts' || name === 'communications') {
            const header = await js(`(() => {const element=document.getElementById('config-header'),range=document.createRange();range.selectNodeContents(element);
                const r=range.getBoundingClientRect();return {height:r.height,top:r.top,
                    visible:getComputedStyle(element).visibility==='visible'&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===element};})()`);
            assert.ok(header.visible && header.height>0 && header.top>28, 'Configuration heading must remain visible: '+JSON.stringify(header));
        }
        fs.writeFileSync(path.join(output, `${name}.png`), (await win.webContents.capturePage()).toPNG());
    };
    const record = (id, event) => js(`(() => {const input=document.getElementById(${JSON.stringify(id)});input.focus();input.click();
        return input.dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ bubbles: true, cancelable: true, ...event })}));})()`);
    const external = async changes => {
        provider.output(changes);
        await waitFor(() => changes.every(([target, active]) => service.outputs.states.get(target) === active));
    };
    await expect("document.getElementById('communication-dot').dataset.color === 'green'", 'connected footer');
    await waitFor(() => service.status.feedback === 'synced');
    await js("const style=document.createElement('style');style.textContent='*{transition:none!important;animation:none!important}';document.head.append(style)");
    assert.equal(played.length, 0, 'startup cannot replay held GPOs');
    assert.equal(provider.inputs.get(1), true); assert.equal(provider.inputs.get(79), true);
    assert.equal(await js("document.querySelectorAll('#bank-tabs [role=tab]').length"), 8);
    assert.equal(await js("document.querySelectorAll('.button-palette .btn-square').length"), 9);
    assert.equal(await js("document.querySelectorAll('#communication-led').length"), 1);
    assert.equal(await js("document.getElementById('v-pills-appearance-tab')===null && document.querySelector('input[type=color]')===null"), true);
    assert.equal(await js("[...document.querySelectorAll('.calrec-mapping')].every(e=>e.options.length===81&&e.options[80].value==='80')"), true);
    assert.equal(await js(`document.getElementById('app-version').textContent.includes(${JSON.stringify(version)})`), true);
    assert.equal(win.isResizable(), false); assert.equal(win.isMaximizable(), false);
    await capture('main');

    for (const kind of ['cue', 'shotbox']) for (let bank = 1; bank <= 4; bank++) {
        await ui(`navigateBank(${JSON.stringify({ kind, bank })})`);
        assert.deepEqual(await js("[...document.querySelectorAll('.btn-square')].map(b=>[b.dataset.kind,Number(b.dataset.number)])"),
            Array.from({ length: 9 }, (_, i) => [kind, (bank - 1) * 9 + i + 1]));
    }
    assert.equal(played.length, 0, 'tab navigation must be inert');
    await ui("navigateBank({kind:'cue',bank:1})");
    await js("document.querySelector('[data-cue=\"3\"]').click()");
    await waitFor(() => config.getActiveNumber('cue') === 3); assert.equal(played.length, 0);
    await ui("navigateBank({kind:'shotbox',bank:1})");
    await js("document.querySelector('[data-shotbox=\"1\"]').click()"); await waitFor(() => played.length === 1);
    await js("document.querySelector('[data-shotbox=\"1\"]').click()"); await waitFor(() => played.length === 2);
    assert.equal(config.getActiveNumber('cue'), 3);
    await external([[35, true]]);
    await expect("document.getElementById('bank-cue-4').classList.contains('has-selection')", 'hidden Cue bank marker');
    assert.equal(await js("document.querySelector('.bank-tab[aria-selected=true]').id"), 'bank-shotbox-1');
    await external([[79, false]]); await waitFor(() => played.length === 3);
    await external([[79, false]]); assert.equal(played.length, 3);
    await external([[79, true]]); await waitFor(() => played.length === 4);
    await external([[79, true]]); assert.equal(played.length, 4);
    await external([[79, false]]); await waitFor(() => played.length === 5);
    assert.deepEqual(played, ['Shot 1', 'Shot 1', 'Stop', 'Cue 36', 'Stop']);

    await ui('showAppConfig()');
    await js("document.getElementById('follow-external-triggers').checked=true"); await ui('setAppConfig()');
    await external([[0, true]]);
    await expect("document.querySelector('.bank-tab[aria-selected=true]').id==='bank-cue-1'", 'follow hidden Cue');
    await external([[78, false]]); await external([[78, true]]);
    await expect("document.querySelector('.bank-tab[aria-selected=true]').id==='bank-shotbox-4'", 'follow Shotbox');
    assert.equal(config.getActiveNumber('cue'), 1);
    const beforeHeld = played.length;
    await ui("navigateBank({kind:'cue',bank:2})"); await external([[78, true]]);
    assert.equal(played.length, beforeHeld);
    assert.equal(await js("document.querySelector('.bank-tab[aria-selected=true]').id"), 'bank-cue-2');
    await external([[78, false]]); await external([[78, true]]);
    await expect("document.querySelector('.bank-tab[aria-selected=true]').id==='bank-shotbox-4'", 'new edge follows again');

    const beforeEdit = played.length;
    await js("document.querySelector('[data-shotbox=\"36\"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))");
    await expect("document.getElementById('cue-config-container').dataset.number==='36'&&!document.getElementById('cue-config-container').classList.contains('hidden')", 'Shotbox 36 editor');
    assert.equal(played.length, beforeEdit, 'right-click must not trigger a Shotbox');
    await js("document.getElementById('name').value='UNSAVED';document.getElementById('cue-calrec-gpo').value='37'");
    await external([[9, true]]); await external([[37, true]]);
    assert.equal(await js("document.getElementById('name').value"), 'UNSAVED');
    assert.equal(await js("document.getElementById('cue-config-container').dataset.number"), '36');
    assert.equal(await js("document.querySelector('.bank-tab[aria-selected=true]').id"), 'bank-shotbox-4');
    await ui('saveCueConfig()');
    assert.equal(config.getShotboxByNumber(36).calrecGpo, 79);
    assert.equal(await js("document.getElementById('notification-text').textContent.includes('already assigned')"), true);
    await js("document.getElementById('cue-calrec-gpo').value='79';document.getElementById('name').value='Shot 36'");
    await record('key', { code: 'KeyA', key: 'a' });
    await ui('saveCueConfig()');
    await expect("document.querySelector('.bank-tab[aria-selected=true]').id==='bank-shotbox-1'", 'latest deferred bank after Save');
    assert.deepEqual(config.getShotboxByNumber(36).keyTap, { key: 'a', modifiers: [] });
    assert.equal(config.getShotboxByNumber(6).keyTap.key, 'f1', 'editing number 36 must not change number 6');
    await ui('showShotboxConfig(36)');
    await record('key', { code: 'F24', key: 'F24', ctrlKey: true, altKey: true, shiftKey: true, metaKey: true });
    await record('key', { code: 'Pause', key: 'Pause' });
    assert.equal(await js("document.getElementById('key').value"), 'Ctrl+Alt+Shift+Win+F24');
    await capture('shotbox-editor'); await ui('saveCueConfig()');
    assert.deepEqual(config.getShotboxByNumber(36).keyTap.modifiers, ['control', 'alt', 'shift', 'command']);

    await ui('showCueConfig(36)');
    await record('key', { code: 'F24', key: 'F24', ctrlKey: true, altKey: true, shiftKey: true, metaKey: true });
    await js("document.getElementById('name').value='A deliberately long cue label that needs ellipsis'");
    await external([[1, true]]);
    assert.equal(await js("document.getElementById('name').value"), 'A deliberately long cue label that needs ellipsis');
    await capture('cue-editor'); await ui('saveCueConfig()');
    assert.equal(config.getCueByNumber(36).keyTap.key, 'f24');
    assert.equal(config.getCueByNumber(6).name, 'Commercial');
    assert.equal(await js("document.querySelector('.bank-tab[aria-selected=true]').id"), 'bank-cue-1');

    await ui('showAppConfig()'); await js("document.getElementById('v-pills-dom-tab').click()");
    await expect("document.getElementById('v-pills-dom').classList.contains('show')", 'Communication pane');
    await js("document.getElementById('calrec-host').value='10.99.99.99'");
    await external([[0, false]]); await external([[0, true]]);
    await external([[78, false]]); await external([[78, true]]);
    assert.equal(await js("document.getElementById('calrec-host').value"), '10.99.99.99');
    await ui('closeAppConfig()');
    assert.equal(config.calrec.host, '127.0.0.1');
    assert.equal(await js("document.querySelector('.bank-tab[aria-selected=true]').id"), 'bank-shotbox-4');
    await ui('showAppConfig()');
    await js("document.getElementById('follow-external-triggers').checked=false");
    await external([[2, false]]); await external([[2, true]]);
    await ui('setAppConfig()');
    assert.equal(config.followExternalTriggers, false);
    assert.equal(await js("document.querySelector('.bank-tab[aria-selected=true]').id"), 'bank-shotbox-4');
    assert.deepEqual(config.activeBank, { kind: 'shotbox', bank: 4 });

    await ui('showAppConfig()');
    await js("document.getElementById('mode-usb').checked=true;document.getElementById('mode-usb').dispatchEvent(new Event('change'))");
    await ui('closeAppConfig()'); assert.equal(config.mode, 'calrec', 'Cancel cannot switch the live mode');
    const combinations = [];
    for (const mode of ['usb', 'calrec']) for (const global of [false, true]) for (const shared of [false, true]) {
        await ui('showAppConfig()');
        await js(`document.getElementById('mode-${mode}').checked=true;document.getElementById('allow-globals').checked=${global};
            document.getElementById('shared-app-enabled').checked=${shared};document.getElementById('shared-app').value='shared.exe';
            document.getElementById('allow-globals').dispatchEvent(new Event('change'))`);
        assert.equal(await js("document.getElementById('shared-app-enabled').disabled"), global);
        assert.equal(await js("document.getElementById('shared-app').disabled"), global || !shared);
        assert.equal(await js("document.getElementById('stop-application-field').hidden"), global || shared);
        assert.equal(await js("document.getElementById('usb-settings').hidden"), mode === 'calrec');
        assert.equal(await js("document.getElementById('calrec-settings').hidden"), mode !== 'calrec');
        await ui('setAppConfig()');
        assert.equal(config.mode, mode); assert.equal(config.allowGlobals, global);
        assert.equal(config.sharedApplication.enabled, shared);
        for (const kind of ['cue', 'shotbox']) {
            await ui(`showButtonConfig('${kind}',36)`);
            assert.equal(await js("document.getElementById('cue-application-field').hidden"), global || shared);
            assert.equal(await js("getComputedStyle(document.getElementById('cue-calrec-gpo')).display!=='none'&&getComputedStyle(document.getElementById('cue-calrec-gpo').parentElement).display!=='none'"), mode === 'calrec');
            await ui('closeCueConfig()');
        }
        assert.equal(await js("getComputedStyle(document.querySelector('.mixer-details')).visibility==='hidden'"), mode === 'usb');
        assert.equal(await js("document.getElementById('communication-label').textContent"), mode === 'usb' ? 'GPIO BOX' : 'Calrec Mixer');
        assert.equal(config.getCueByNumber(36).app, 'vlc.exe'); assert.equal(config.getShotboxByNumber(36).app, 'shotplayer.exe');
        combinations.push({ mode, global, shared });
    }
    await controller.updateConfig({ mode: 'calrec', allowGlobals: false, sharedApplication: { enabled: false } });
    await ui('fetchAppConfig()'); await ui('showAppConfig()');
    await js("document.getElementById('v-pills-dom-tab').click()");
    await expect("document.getElementById('v-pills-dom').classList.contains('show')", 'Stop recorder visible');
    const beforeRecord = played.length;
    await record('stop-key', { code: 'KeyX', key: 'x', ctrlKey: true });
    await ui('setAppConfig()'); assert.deepEqual(config.calrec.stopShortcut, { key: 'x', modifiers: ['control'] });
    assert.equal(played.length, beforeRecord, 'recording must not execute shortcuts');

    await ui("navigateBank({kind:'cue',bank:4})");
    controller.select(36); await expect("document.querySelector('[data-cue=\"36\"]').classList.contains('is-active-cue')", 'long selected Cue');
    const layout = await js(`(() => {const footer=document.querySelector('footer').getBoundingClientRect();return {
        viewport:[innerWidth,innerHeight], footer:footer.top, tabs:[...document.querySelectorAll('.bank-tab')].map(t=>{const r=t.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,ok:r.right<=innerWidth&&t.scrollWidth<=t.clientWidth+1};}),
        buttons:[...document.querySelectorAll('.btn-square')].map(b=>{const r=b.getBoundingClientRect(),l=b.querySelector('.cue-label').getBoundingClientRect(),
            k=b.querySelector('.key-indicator').getBoundingClientRect(),s=b.querySelector('.cue-separator').getBoundingClientRect(),
            t=b.querySelector('.cue-trigger').getBoundingClientRect(),f=b.querySelector('.cue-feedback').getBoundingClientRect();
            const inside=x=>x.left>=r.left-1&&x.right<=r.right+1&&x.top>=r.top-1&&x.bottom<=r.bottom+1;
            return {number:b.dataset.number,width:r.width,height:r.height,left:r.left,top:r.top,ok:[l,k,s,t,f].every(inside)&&l.bottom<=k.top+1&&k.bottom<=s.top+1&&t.bottom<=f.top+1&&r.bottom<footer.top};})};})()`);
    fs.writeFileSync(path.join(output, 'layout.json'), JSON.stringify(layout, null, 2));
    assert.equal(layout.buttons.every(b => b.ok), true, JSON.stringify(layout));
    assert.equal(layout.tabs.every(t => t.ok), true, JSON.stringify(layout));
    assert.equal(new Set(layout.buttons.map(b => Math.round(b.left))).size, 3);
    assert.equal(new Set(layout.buttons.map(b => Math.round(b.top))).size, 3);
    assert.equal(await js("document.querySelector('[data-cue=\"36\"]').title.includes('A deliberately long cue label')"), true);
    assert.equal(await js("document.querySelector('[data-cue=\"36\"] .cue-trigger').textContent"), 'Trigger from Mixer: 36');
    assert.equal(await js("document.querySelector('[data-cue=\"36\"] .cue-feedback').textContent"), 'Feedback to Mixer: 36');
    await ui("navigateBank({kind:'shotbox',bank:4})"); await capture('shotbox-bank');
    assert.equal(await js("document.querySelector('[data-shotbox=\"36\"] .cue-feedback').textContent"), 'Feedback to Mixer: 80');
    // A delayed manual-navigation response must not undo a newer mixer navigation.
    const olderNavigation = controller.navigate({ kind: 'cue', bank: 2 });
    const latestNavigation = controller.navigate({ kind: 'cue', bank: 3 }, 'calrec');
    await expect("document.querySelector('.bank-tab[aria-selected=true]').id==='bank-cue-3'", 'newest navigation');
    await ui(`receiveBankNavigation(${JSON.stringify(olderNavigation)})`);
    assert.equal(await js("document.querySelector('.bank-tab[aria-selected=true]').id"), 'bank-cue-3');
    assert.ok(latestNavigation.revision > olderNavigation.revision);
    await ui("navigateBank({kind:'cue',bank:1})"); controller.select(2);
    await expect("document.querySelector('[data-cue=\"2\"]').classList.contains('is-active-cue')", 'reference selection');
    await capture('main');
    await ui('showAppConfig()'); await js("document.getElementById('v-pills-general-tab').click()");
    await expect("document.getElementById('v-pills-general').classList.contains('show')", 'General pane'); await capture('general');
    const settingsLayout = await js(`(() => {const top=selector=>document.querySelector(selector).getBoundingClientRect().top;
        return {heading:document.getElementById('config-header').textContent,
            headingBorder:getComputedStyle(document.getElementById('config-header')).borderBottomWidth,
            mode:top('.mode-fieldset'),separator:top('.settings-separator'),globals:top('#allow-globals'),focus:top('#shared-app-enabled'),
            application:top('#shared-app'),follow:top('#follow-external-triggers')};})()`);
    assert.equal(settingsLayout.heading, 'Configuration'); assert.ok(parseFloat(settingsLayout.headingBorder)>0, 'heading separator must be visible');
    assert.ok(settingsLayout.mode < settingsLayout.separator && settingsLayout.separator < settingsLayout.globals &&
        settingsLayout.globals < settingsLayout.focus && settingsLayout.focus < settingsLayout.application && settingsLayout.application < settingsLayout.follow,
        JSON.stringify(settingsLayout));
    assert.equal(await js("document.getElementById('global-focus-help').textContent.includes('minimized')"), true);
    // Use default click activation, rather than assigning .checked: it exposes visual and dependency regressions.
    const checkboxChecks = [];
    const clickCheckbox = async (id, label = false) => {
        const result = await js(`(() => {const input=document.getElementById(${JSON.stringify(id)});input.scrollIntoView({block:'nearest'});input.focus();
            ${label ? `document.querySelector('label[for="${id}"]').click()` : 'input.click()'};
            const style=getComputedStyle(input);return {id:input.id,checked:input.checked,disabled:input.disabled,
                focused:document.activeElement===input,image:style.backgroundImage,background:style.backgroundColor};})()`);
        checkboxChecks.push({ id, label, checked: result.checked, disabled: result.disabled });
        if (result.checked && !result.disabled) assert.notEqual(result.image, 'none', 'checked checkbox must keep its check mark: '+JSON.stringify(result));
        return result;
    };
    const settingsBeforeClicks = config.getConfig();
    assert.equal((await clickCheckbox('allow-globals')).checked, true);
    assert.equal(await js("document.getElementById('focus-disabled-note').hidden"), false);
    assert.equal(await js("document.getElementById('shared-app-enabled').disabled&&document.getElementById('shared-app').disabled"), true);
    assert.equal((await clickCheckbox('shared-app-enabled')).checked, false);
    assert.equal((await clickCheckbox('shared-app-enabled', true)).checked, false, 'disabled focus option retains its saved preference');
    await external([[0, false]]); await external([[0, true]]);
    assert.equal(await js("document.getElementById('allow-globals').checked"), true, 'mixer updates cannot reset an unsaved checkbox');
    await capture('general-global-shortcuts');
    assert.equal((await clickCheckbox('allow-globals', true)).checked, false);
    assert.equal(await js("document.getElementById('shared-app-enabled').disabled"), false);
    assert.equal(await js("document.getElementById('focus-disabled-note').hidden"), true);
    assert.equal((await clickCheckbox('shared-app-enabled', true)).checked, true);
    assert.equal(await js("document.getElementById('shared-app').disabled"), false);
    assert.equal(await js("document.getElementById('stop-application-field').hidden"), true);
    await js("document.getElementById('shared-app').value='focus-test.exe'");
    await capture('general-focus-application'); await ui('setAppConfig()');
    assert.equal(config.sharedApplication.enabled, true); assert.equal(config.sharedApplication.application, 'focus-test.exe');
    await ui('showAppConfig()');
    assert.equal(await js("document.getElementById('shared-app-enabled').checked"), true);
    await clickCheckbox('allow-globals');
    assert.equal((await clickCheckbox('shared-app-enabled', true)).checked, true);
    await clickCheckbox('allow-globals', true);
    assert.equal(await js("document.getElementById('shared-app').disabled"), false, 'turning globals off restores the focus preference');
    assert.equal(await js("document.getElementById('shared-app').value"), 'focus-test.exe');
    assert.equal((await clickCheckbox('shared-app-enabled')).checked, false);
    assert.equal(await js("document.getElementById('shared-app').disabled"), true);
    assert.equal(await js("document.getElementById('stop-application-field').hidden"), false);
    assert.equal((await clickCheckbox('follow-external-triggers', true)).checked, true);
    assert.equal((await clickCheckbox('follow-external-triggers')).checked, false);
    await clickCheckbox('follow-external-triggers', true);
    await ui('closeAppConfig()');
    assert.equal(config.followExternalTriggers, false, 'Cancel must discard checkbox drafts');
    assert.equal(config.sharedApplication.enabled, true, 'Cancel must retain the previously saved focus setting');
    await ui('showAppConfig()');
    assert.equal(await js("document.getElementById('follow-external-triggers').checked"), false);
    await js("document.getElementById('v-pills-dom-tab').click()");
    await expect("document.getElementById('v-pills-dom').classList.contains('show')", 'Stop checkbox');
    assert.equal((await clickCheckbox('stop-on-close')).checked, false);
    assert.equal(await js("document.getElementById('stop-controls').hidden"), true);
    assert.equal((await clickCheckbox('stop-on-close', true)).checked, true);
    assert.equal(await js("document.getElementById('stop-controls').hidden"), false);
    await ui('closeAppConfig()');
    await controller.updateConfig({ allowGlobals: settingsBeforeClicks.allowGlobals, sharedApplication: settingsBeforeClicks.sharedApplication,
        followExternalTriggers: settingsBeforeClicks.followExternalTriggers });
    await ui('fetchAppConfig()'); await ui('showAppConfig()');
    await js("document.getElementById('v-pills-dom-tab').click()");
    await expect("document.getElementById('v-pills-dom').classList.contains('show')", 'Communication pane');
    const communicationLayout = await js(`(() => {const ids=['calrec-host','calrec-port','calrec-play-gpo'];
        return ids.map(id=>{const element=document.getElementById(id),r=element.getBoundingClientRect();
            return {id,top:r.top,left:r.left,right:r.right,height:r.height,width:r.width,arrow:getComputedStyle(element).backgroundImage};});})()`);
    assert.ok(communicationLayout.every(field => Math.abs(field.top-communicationLayout[0].top)<1 && field.width>0), JSON.stringify(communicationLayout));
    assert.ok(communicationLayout[0].right < communicationLayout[1].left && communicationLayout[1].right < communicationLayout[2].left);
    assert.notEqual(communicationLayout[2].arrow, 'none', 'text-field styling must preserve select arrows too');
    assert.equal(await js("(()=>{const r=document.querySelector('footer').getBoundingClientRect();return !!document.elementFromPoint(r.left+10,r.top+10)?.closest('footer')})()"), true, 'footer must remain unobscured in Settings');
    await capture('communications');
    assert.equal(provider.inputs.get(74), true); assert.deepEqual(errors, []);
    const report = { passed: true, version, electron: process.versions.electron, nativeBindingsLoaded: true, rendererArchive,
        windowSize: [630,665], contentSize: [contentWidth,contentHeight], displayScale: screen.getPrimaryDisplay().scaleFactor,
        bankCount: 8, totalButtons: 72, buttonsPerBank: 9, dropdownOptions: 81, settingsCombinations: combinations, playCalls: played,
        checkboxChecks, settingsLayout, communicationLayout,
        checks: ['fixed window and 3x3 grid', 'all eight banks', 'fixed design without Appearance', 'independent Cue and Shotbox feedback',
            'Shotbox mouse repeat', 'held mixer signals', 'hidden-bank Play and one-shot Stop', 'tab following and disabled default',
            'unsaved editor and preferences preserved', 'deferred navigation Save/Cancel/disable', 'number 36 editor identity',
            'cross-bank mapping validation', 'single-key and four-modifier capture', 'unsupported key preserves binding',
            'all eight global/shared/mode combinations', 'long label and shortcut layout', 'GPI 80', 'foreign GPI untouched', 'dynamic version',
            'focused checkbox check marks', 'checkbox and label click activation', 'global/focus dependency and saved preference',
            'checkbox Save/Cancel and live-update preservation', 'General order and separators', 'Calrec fields in one row', 'select arrow preservation'] };
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log('ELECTRON UI SMOKE PASS', JSON.stringify(report));
}).catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(async () => {
    await service?.shutdown(); await provider?.close(); win?.destroy(); app.exit(process.exitCode || 0);
});
