'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const staging = path.join(root, 'out', 'releases', `${version}-${Date.now()}`);
const dist = path.join(root, 'dist');
const retired = path.join(root, 'out', 'releases', `retired-${Date.now()}`);

function withinWorkspace(target) {
    const resolved = path.resolve(target);
    const relative = path.relative(root, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`Unsafe build path: ${resolved}`);
    if (fs.existsSync(resolved)) {
        const actual = path.relative(fs.realpathSync(root), fs.realpathSync(resolved));
        if (!actual || actual.startsWith('..') || path.isAbsolute(actual)) throw new Error(`Build path leaves workspace: ${resolved}`);
    }
    return resolved;
}
function run(script, args) {
    const result = spawnSync(process.execPath, [script, ...args], { cwd: root, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${path.basename(script)} failed (${result.status}). Previous dist was preserved.`);
}
try {
    withinWorkspace(staging); withinWorkspace(dist); withinWorkspace(retired);
    // Native modules are already built for the pinned Electron runtime. The packaged
    // smoke test below verifies their ABI; rebuilding locked binaries is unnecessary.
    run(path.join(root, 'node_modules', 'electron-builder', 'cli.js'), ['--win', '--dir',
        `--config.directories.output=${staging}`, '--config.npmRebuild=false']);
    const unpacked = withinWorkspace(path.join(staging, 'win-unpacked'));
    run(path.join(__dirname, 'run-packaged-smoke.cjs'), [path.join(unpacked, 'Keystroker.exe')]);
    run(path.join(__dirname, 'run-ui-smoke.cjs'), [path.join(unpacked, 'resources', 'app.asar')]);
    const hadDist = fs.existsSync(dist);
    if (hadDist) fs.renameSync(withinWorkspace(dist), withinWorkspace(retired));
    try {
        fs.mkdirSync(dist, { recursive: true });
        const destination = withinWorkspace(path.join(dist, 'win-unpacked'));
        fs.renameSync(withinWorkspace(unpacked), destination);
    } catch (error) {
        fs.rmSync(withinWorkspace(dist), { recursive: true, force: true });
        if (hadDist) fs.renameSync(withinWorkspace(retired), withinWorkspace(dist));
        throw error;
    }
    if (hadDist) fs.rmSync(withinWorkspace(retired), { recursive: true, force: true });
    fs.rmSync(withinWorkspace(staging), { recursive: true, force: true });
    console.log(`Keystroker ${version} ready: ${path.join(dist, 'win-unpacked', 'Keystroker.exe')}`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
