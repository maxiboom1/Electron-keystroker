'use strict';
const { execFile } = require('child_process');
const path = require('path');
execFile(path.resolve(process.argv[2] || path.join(__dirname, '../dist/win-unpacked/Keystroker.exe')), [path.join(__dirname, 'packaged-smoke.cjs')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 15000
}, (error, stdout, stderr) => {
    process.stdout.write(stdout); process.stderr.write(stderr);
    if (error) { console.error(error.message); process.exitCode = 1; }
});
