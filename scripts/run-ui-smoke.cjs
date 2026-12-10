'use strict';
const { execFile } = require('child_process');
const path = require('path');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
execFile(require('electron'), [path.join(__dirname, 'ui-smoke.cjs')], {
    env, windowsHide: true, timeout: 45000
}, (error, stdout, stderr) => {
    process.stdout.write(stdout);
    process.stderr.write(stderr);
    if (error) { console.error(error.message); process.exitCode = 1; }
});
