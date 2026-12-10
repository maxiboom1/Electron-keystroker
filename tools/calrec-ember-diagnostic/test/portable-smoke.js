'use strict';

// Run after npm run build: node test/portable-smoke.js EXTRACTED_PACKAGE_FOLDER
// The tested child receives no Node/npm PATH and no project dependencies.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { S101Codec, berEncode, berDecode, Model, Types } = require('emberplus-connection');
const { elements } = require('../protocol');

const folder = path.resolve(process.argv[2] || 'build/Calrec-Ember-Diagnostic');
const peers = new Set();
let mutations = 0;
const server = net.createServer(socket => {
    peers.add(socket);
    const codec = new S101Codec();
    socket.on('error', () => {});
    socket.on('close', () => peers.delete(socket));
    socket.on('data', data => codec.dataIn(data));
    codec.on('keepaliveReq', () => socket.write(codec.keepAliveResponse()));
    function send(active) {
        const connections = Object.fromEntries(Array.from({ length: 20 }, (_, target) =>
            [target, { target, sources: target === 0 && active ? [0] : [] }]));
        const node = new Model.QualifiedElementImpl('1.1.2', {
            type: 'MATRIX', identifier: 'outputs', targetCount: 256, sourceCount: 1,
            matrixType: 'ONE_TO_N', addressingMode: 'LINEAR', connections
        });
        for (const frame of codec.encodeBER(berEncode([node], Types.RootType.Elements))) socket.write(frame);
    }
    codec.on('emberPacket', packet => {
        for (const node of elements(berDecode(packet).value)) {
            if (node.contents.connections || node.contents.value !== undefined) mutations++;
            if (node.path === '1.1.2') send(false);
        }
    });
    const onTimer = setTimeout(() => send(true), 1000);
    const offTimer = setTimeout(() => send(false), 1400);
    socket.once('close', () => { clearTimeout(onTimer); clearTimeout(offTimer); });
});

server.listen(0, '127.0.0.1', () => {
    const env = { ...process.env, PATH: `${process.env.SystemRoot}\\System32`, NODE_PATH: '', NODE_OPTIONS: '' };
    execFile(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'Start-Calrec-Diagnostic.cmd',
        '--host', '127.0.0.1', '--port', String(server.address().port), '--duration', '3'], {
        cwd: folder, env, windowsHide: true, timeout: 10000
    }, (error, stdout, stderr) => {
        for (const socket of peers) socket.destroy();
        server.close();
        try {
            assert.ifError(error);
            assert.equal(stderr, '');
            const logs = path.join(folder, 'logs');
            const filename = fs.readdirSync(logs).filter(name => name.endsWith('.jsonl')).sort().at(-1);
            const records = fs.readFileSync(path.join(logs, filename), 'utf8').trim().split('\n').map(JSON.parse);
            assert.equal(records.filter(event => event.type === 'initial_state').length, 20);
            assert.deepEqual(records.filter(event => event.type === 'state_change').map(event => event.edge), ['RISING', 'FALLING']);
            assert.ok(records.some(event => event.type === 'session_end'));
            assert.equal(mutations, 0);
            console.log('PORTABLE SMOKE PASS: bundled .cmd/runtime, clean PATH, matrix discovery and ON/OFF logs.');
            console.log(stdout);
        } catch (failure) {
            console.error(failure, stdout, stderr);
            process.exitCode = 1;
        }
    });
});
