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

(async () => {
    const metadata = packagedRequire('./package.json');
    assert.equal(metadata.version, '2.0.0');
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
        config.setConfig({ calrec: { enabled: true, host: '127.0.0.1', port: provider.port, playGpo: 20 } });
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
        provider.output([[1, true], [19, true]]);
        await waitFor(() => played.length === 1 && service.status.feedback === 'synced' && provider.inputs.get(1));
        assert.deepEqual(played, ['Clip 2']);
        assert.equal(provider.inputs.get(0), false);
        controller.select(1);
        provider.output([[19, true]]); // repeated ON must not fire
        await waitFor(() => provider.inputs.get(0) && !provider.inputs.get(1));
        assert.equal(played.length, 1);
        provider.disconnect();
        await waitFor(() => provider.sessions === 2 && service.status.feedback === 'synced');
        assert.equal(played.length, 1);
        assert.equal(provider.inputs.get(9), true);
        await service.shutdown();
        assert.equal(provider.inputs.get(0), false);
        assert.equal(provider.inputs.get(1), false);
        const report = { passed: true, version: metadata.version, electron: process.versions.electron,
            executable: process.execPath,
            archiveSha256: require('crypto').createHash('sha256').update(require('original-fs').readFileSync(archive)).digest('hex'),
            productionDependency: packagedRequire('emberplus-connection/package.json').version,
            nativeBindings: 'loaded', playCalls: played, foreignGpiUntouched: true,
            checks: ['packaged dependencies', 'startup baseline', 'selection before Play',
                'GPI handoff', 'duplicate ON', 'reconnect', 'shutdown cleanup'] };
        fs.writeFileSync(process.env.KEYSTROKER_SMOKE_REPORT || path.resolve(__dirname, '../out/v2-smoke/packaged-report.json'), JSON.stringify(report, null, 2));
        console.log('PACKAGED SMOKE PASS', JSON.stringify(report));
    } finally { await service.shutdown(); await provider.close(); }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
