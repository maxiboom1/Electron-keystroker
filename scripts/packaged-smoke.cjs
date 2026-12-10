'use strict';
// Invoked by the packaged executable in Electron's Node mode; no app profile
// or production mixer is opened and no keystrokes are sent.
const assert = require('assert/strict');
const path = require('path');
const fs = require('fs');
const { Provider, waitFor, fastTiming } = require('../test/support/provider');
const archive = path.resolve(process.argv[2] || path.join(path.dirname(process.execPath), 'resources/app.asar'));
const packagedRequire = require('module').createRequire(path.join(archive, 'package.json'));
const { AppConfig } = packagedRequire('./src/services/appConfig');
const { CalrecService } = packagedRequire('./src/services/calrecService');
const { CueController } = packagedRequire('./src/services/cueController');
const { createShortcutExecutor } = packagedRequire('./src/services/shortcutExecutor');

(async () => {
    const metadata = packagedRequire('./package.json');
    assert.equal(metadata.version, require('../package.json').version);
    // electron-builder removes its build configuration from the packaged manifest.
    assert.equal(metadata.name, 'serial-keystroker');
    assert.ok(packagedRequire.resolve('emberplus-connection').startsWith(archive));
    for (const name of ['robotjs', 'node-window-manager', 'serialport', 'emberplus-connection']) packagedRequire(name);
    const provider = await new Provider().start();
    const service = new CalrecService(fastTiming);
    try {
        provider.inputs.set(9, true); // foreign GPI must remain untouched
        provider.outputs.set(19, true); // held Play at startup must not fire
        const config = new AppConfig();
        config.setConfig({ mode: 'calrec', allowGlobals: true, calrec: { host: '127.0.0.1', port: provider.port, playGpo: 20,
            stopOnFaderClose: true, stopShortcut: { key: 's', modifiers: ['control'] }, stopApplication: 'stop.exe' } });
        for (let n = 1; n <= 2; n++) config.modifyCue({ ...config.getCueByNumber(n),
            name: `Clip ${n}`, calrecGpo: n, feedbackGpi: n }, n);
        config.setCueToActive(1);
        const played = [];
        const controller = new CueController(config, service, cue => played.push(cue.name));
        await controller.start();
        await waitFor(() => service.status.feedback === 'synced');
        assert.equal(played.length, 0);
        assert.equal(provider.inputs.get(0), true);
        provider.output([[19, false]]); await waitFor(() => service.outputs.states.get(19) === false);
        await waitFor(() => played.length === 1);
        assert.deepEqual(played, ['Stop']);
        provider.output([[1, true], [19, true]]);
        await waitFor(() => played.length === 2 && service.status.feedback === 'synced' && provider.inputs.get(1));
        assert.deepEqual(played, ['Stop', 'Clip 2']);
        assert.equal(provider.inputs.get(0), false);
        controller.select(1);
        provider.output([[19, true]]); // repeated ON must not fire
        await waitFor(() => provider.inputs.get(0) && !provider.inputs.get(1));
        assert.equal(played.length, 2);
        provider.disconnect();
        await waitFor(() => provider.sessions === 2 && service.status.feedback === 'synced');
        assert.equal(played.length, 2);
        provider.output([[19, false]]); await waitFor(() => played.length === 3);
        provider.output([[19, false]]);
        provider.output([[19, true]]); await waitFor(() => played.length === 4);
        assert.deepEqual(played, ['Stop', 'Clip 2', 'Stop', 'Clip 1']);
        assert.equal(provider.inputs.get(9), true);
        await service.shutdown();
        assert.equal(provider.inputs.get(0), false);
        assert.equal(provider.inputs.get(1), false);
        let combinations = 0;
        for (const mode of ['usb', 'calrec']) for (const global of [false, true]) for (const shared of [false, true]) {
            const settings = new AppConfig();
            settings.setConfig({ mode, allowGlobals: global, sharedApplication: { enabled: shared, application: 'shared.exe' } });
            const focus = [], keys = [];
            const executor = createShortcutExecutor(settings, { keyTap: (...value) => keys.push(value) },
                { getWindows: () => ['cue', 'shared'].map(name => ({ path: `C:\\${name}.exe`, getTitle: () => name,
                    bringToTop: () => focus.push(name) })) });
            executor({ app: 'cue.exe', keyTap: { key: 'f24', modifiers: ['control', 'alt', 'shift', 'command'] } });
            assert.deepEqual(focus, global ? [] : [shared ? 'shared' : 'cue']);
            assert.deepEqual(keys, [['f24', ['control', 'alt', 'shift', 'command']]]);
            combinations++;
        }
        const report = { passed: true, version: metadata.version, electron: process.versions.electron,
            executable: process.execPath,
            archiveSha256: require('crypto').createHash('sha256').update(require('original-fs').readFileSync(archive)).digest('hex'),
            productionDependency: packagedRequire('emberplus-connection/package.json').version,
            nativeBindings: 'loaded', playCalls: played, foreignGpiUntouched: true,
            settingsCombinationsVerified: combinations,
            checks: ['packaged dependencies', 'startup baseline', 'selection before Play',
                'GPI handoff', 'duplicate ON/OFF', 'reconnect', 'Stop after initial ON', 'shutdown cleanup', 'global/shared/mode matrix'] };
        const reportPath = process.env.KEYSTROKER_SMOKE_REPORT || path.resolve(__dirname, '../out', `${metadata.version}-smoke`, 'packaged-report.json');
        fs.mkdirSync(path.dirname(reportPath), { recursive: true });
        fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
        console.log('PACKAGED SMOKE PASS', JSON.stringify(report));
    } finally { await service.shutdown(); await provider.close(); }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
