'use strict';

// Developer-side packaging only. Nothing is installed on the target PC.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const esbuild = require('esbuild');

async function build() {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Build with Windows x64 Node to package its runtime.');
    const source = __dirname;
    const buildDir = path.join(source, 'build');
    const bundleDir = path.join(buildDir, 'Calrec-Ember-Diagnostic');
    fs.mkdirSync(path.join(bundleDir, 'runtime'), { recursive: true });
    await esbuild.build({ entryPoints: [path.join(source, 'listener.js')], bundle: true,
        platform: 'node', target: 'node20', format: 'cjs',
        outfile: path.join(bundleDir, 'calrec-listener.cjs'), legalComments: 'eof' });
    fs.copyFileSync(process.execPath, path.join(bundleDir, 'runtime', 'node.exe'));
    const nodeLicense = path.join(path.dirname(process.execPath), 'LICENSE');
    if (!fs.existsSync(nodeLicense)) throw new Error(`Node runtime license not found at ${nodeLicense}`);
    fs.copyFileSync(nodeLicense, path.join(bundleDir, 'runtime', 'LICENSE.txt'));
    for (const filename of ['config.json', 'Start-Calrec-Diagnostic.cmd', 'README.txt']) {
        fs.copyFileSync(path.join(source, filename), path.join(bundleDir, filename));
    }
    const credits = ['Calrec Ember+ GPO Diagnostic\nBundled dependencies and licenses\n'];
    for (const name of ['emberplus-connection', 'long', 'debug', 'ms', 'smart-buffer', 'eventemitter3', 'tslib']) {
        const directory = path.join(source, 'node_modules', name);
        const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
        const licenseName = fs.readdirSync(directory).find(n => /^(license|copyright)(\.|$)/i.test(n));
        if (!licenseName) throw new Error(`Missing license for ${name}`);
        credits.push(`\n--- ${name}@${pkg.version} (${pkg.license}) ---\n` + fs.readFileSync(path.join(directory, licenseName), 'utf8'));
    }
    fs.writeFileSync(path.join(bundleDir, 'THIRD-PARTY-LICENSES.txt'), credits.join('\n'));
    const hashes = [];
    for (const filename of ['calrec-listener.cjs', 'runtime/node.exe', 'config.json', 'Start-Calrec-Diagnostic.cmd']) {
        hashes.push(crypto.createHash('sha256').update(fs.readFileSync(path.join(bundleDir, filename))).digest('hex') + '  ' + filename);
    }
    fs.writeFileSync(path.join(bundleDir, 'SHA256SUMS.txt'), hashes.join('\r\n') + '\r\n');
    const outputDir = path.resolve(source, '../../dist');
    fs.mkdirSync(outputDir, { recursive: true });
    const zipPath = path.join(outputDir, 'Calrec-Ember-Diagnostic-Windows-x64.zip');
    // Pass paths as process arguments rather than interpolating shell expressions.
    const script = path.join(buildDir, 'package.ps1');
    fs.writeFileSync(script, 'param([string]$SourcePath, [string]$OutputPath)\n' +
        "$ErrorActionPreference = 'Stop'\n" +
        'Compress-Archive -LiteralPath $SourcePath -DestinationPath $OutputPath -Force\n');
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
        '-SourcePath', bundleDir, '-OutputPath', zipPath], { stdio: 'inherit', windowsHide: true });
    const hash = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
    fs.writeFileSync(zipPath + '.sha256', `${hash}  ${path.basename(zipPath)}\r\n`);
    console.log(`Portable package: ${zipPath}\nSHA256: ${hash}\nSize: ${(fs.statSync(zipPath).size / 1024 / 1024).toFixed(1)} MiB`);
}

build().catch(error => { console.error(error); process.exitCode = 1; });

