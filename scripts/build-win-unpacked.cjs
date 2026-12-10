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
    fs.mkdirSync(withinWorkspace(dist), { recursive: true });
    fs.mkdirSync(withinWorkspace(retired), { recursive: true });
    const moved = [];
    let installed = false;
    try {
        // Keep dist itself in place: Windows directory watchers can lock its name
        // even when no application is running. Move only the previous contents.
        for (const name of fs.readdirSync(dist)) {
            const source = withinWorkspace(path.join(dist, name));
            const backup = withinWorkspace(path.join(retired, name));
            fs.renameSync(source, backup);
            moved.push({ source, backup });
        }
        const destination = withinWorkspace(path.join(dist, 'win-unpacked'));
        fs.renameSync(withinWorkspace(unpacked), destination);
        installed = true;
    } catch (error) {
        if (installed) fs.rmSync(withinWorkspace(path.join(dist, 'win-unpacked')), { recursive: true, force: true });
        for (const entry of moved.reverse()) fs.renameSync(withinWorkspace(entry.backup), withinWorkspace(entry.source));
        fs.rmSync(withinWorkspace(retired), { recursive: true, force: true });
        throw error;
    }
    fs.rmSync(withinWorkspace(retired), { recursive: true, force: true });
    fs.rmSync(withinWorkspace(staging), { recursive: true, force: true });
    console.log(`Keystroker ${version} ready: ${path.join(dist, 'win-unpacked', 'Keystroker.exe')}`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
