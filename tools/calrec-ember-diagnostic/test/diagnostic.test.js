'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { S101Codec, berEncode, berDecode, Model, Types } = require('emberplus-connection');
const { directoryRequest, elements, MatrixTracker } = require('../protocol');
const { Monitor } = require('../monitor');
const { createLogger, parseOptions } = require('../listener');

function matrix(connections, metadata = {}) {
    return new Model.QualifiedElementImpl('1.1.2', {
        type: Model.ElementType.Matrix, connections, ...metadata
    });
}

function encoded(node) { return berEncode([node], Types.RootType.Elements); }

function connections(count, active = []) {
    return Object.fromEntries(Array.from({ length: count }, (_, target) => [target, {
        target, sources: active.includes(target) ? [0] : [], operation: 'ABSOLUTE', disposition: 'TALLY'
    }]));
}

function waitFor(predicate, label, timeout = 4000) {
    const start = Date.now();
    return new Promise((resolve, reject) => {
        const timer = setInterval(() => {
            if (predicate()) { clearInterval(timer); resolve(); }
            else if (Date.now() - start > timeout) { clearInterval(timer); reject(new Error(`Timed out: ${label}`)); }
        }, 10);
    });
}

test('directory requests decode to GetDirectory only, with no mutation payload', () => {
    for (const matrixPath of ['', '1', '1.1', '1.1.2']) {
        for (const onlyConnections of [false, true]) {
            const decoded = berDecode(directoryRequest(matrixPath, onlyConnections));
            assert.equal(decoded.errors.length, 0);
            const nodes = elements(decoded.value);
            const commands = nodes.filter(node => node.contents.type === 'COMMAND');
            assert.equal(commands.length, 1);
            assert.equal(commands[0].contents.number, 32);
            assert.equal(commands[0].contents.dirFieldMask, onlyConnections ? 'CONNECTIONS' : 'ALL');
            for (const node of nodes) {
                assert.equal(node.contents.connections, undefined);
                assert.equal(node.contents.value, undefined);
                assert.equal(node.contents.invocation, undefined);
            }
        }
    }
});

test('first reports establish baseline, target numbers are zero-based, missing targets remain unknown', () => {
    const tracker = new MatrixTracker('1.1.2', 20);
    const events = tracker.accept([matrix({ 0: { target: 0, sources: [0] }, 19: { target: 19 } })], 1);
    assert.deepEqual(events.map(event => [event.type, event.gpo, event.active, event.edge]), [
        ['initial_state', 1, true, 'BASELINE'], ['initial_state', 20, false, 'BASELINE']
    ]);
    assert.equal(tracker.snapshot()[1].active, null);
    assert.equal(tracker.snapshot()[19].active, false);
});

test('partial matrix reports preserve other targets and repeated tallies do not duplicate edges', () => {
    const tracker = new MatrixTracker();
    tracker.accept([matrix(connections(20, [1]))], 1);
    const on = [matrix({ 0: { target: 0, sources: [0] } })];
    assert.equal(tracker.accept(on, 2)[0].edge, 'RISING');
    assert.equal(tracker.accept(on, 3).length, 0);
    assert.equal(tracker.snapshot()[1].active, true);
    assert.equal(tracker.accept([matrix({ 0: { target: 0 } })], 4)[0].edge, 'FALLING');
    assert.equal(tracker.accept([matrix({ 0: { target: 0, sources: [] } })], 5).length, 0);
});

test('pending/locked reports are not applied, delta updates need a baseline', () => {
    const tracker = new MatrixTracker();
    tracker.accept([matrix(connections(2, [1]))], 1);
    tracker.accept([matrix({ 1: { target: 1, sources: [], disposition: 'PENDING' } })], 2);
    tracker.accept([matrix({ 1: { target: 1, sources: [], disposition: 'LOCKED' } })], 3);
    assert.equal(tracker.snapshot()[1].active, true);
    assert.equal(tracker.accept([matrix({ 0: { target: 0, sources: [0], operation: 'CONNECT' } })], 4)[0].edge, 'RISING');
    assert.equal(tracker.accept([matrix({ 0: { target: 0, sources: [0], operation: 'DISCONNECT' } })], 5)[0].edge, 'FALLING');
    assert.equal(tracker.accept([matrix({ 9: { target: 9, sources: [0], operation: 'CONNECT' } })], 6)[0].type, 'warning');
    assert.equal(tracker.snapshot()[9].active, null);
});

test('multiple changes retain packet grouping/order; reset does not fabricate rising edges', () => {
    const tracker = new MatrixTracker();
    tracker.accept([matrix(connections(20))], 1);
    const events = tracker.accept([matrix(connections(20, [0, 1]))], 2);
    assert.deepEqual(events.map(e => [e.gpo, e.packetId, e.edge]), [[1, 2, 'RISING'], [2, 2, 'RISING']]);
    tracker.reset();
    assert.ok(tracker.snapshot().every(s => s.active === null));
    assert.ok(tracker.accept([matrix(connections(20, [0, 1]))], 3).every(e => e.type === 'initial_state'));
});

test('numbered nested trees and qualified reports decode consistently', () => {
    const nested = new Model.NumberedTreeNodeImpl(1, new Model.EmberNodeImpl('calrecroot'), {
        1: new Model.NumberedTreeNodeImpl(1, new Model.EmberNodeImpl('gpio'), {
            2: new Model.NumberedTreeNodeImpl(2, matrix(connections(20)).contents)
        })
    });
    const decoded = berDecode(encoded(nested));
    assert.equal(decoded.errors.length, 0);
    assert.equal(new MatrixTracker().accept(decoded.value, 1).filter(e => e.type === 'initial_state').length, 20);
});

test('JSONL logger serializes decoded parent cycles and captures raw packet contents', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'calrec-diagnostic-test-'));
    const log = createLogger(temp);
    const nested = new Model.NumberedTreeNodeImpl(1, new Model.EmberNodeImpl('root'), {
        1: new Model.NumberedTreeNodeImpl(1, new Model.EmberNodeImpl('gpio'))
    });
    log.record({ type: 'decoded_packet', decoded: berDecode(encoded(nested)), berHex: 'ab' });
    log.record({ type: 'wire', direction: 'rx', hex: 'fe00ff' });
    log.close();
    const records = fs.readFileSync(log.jsonPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(records.length, 2);
    assert.equal(records[0].berHex, 'ab');
    assert.equal(records[1].hex, 'fe00ff');
    assert.ok(records[1].seq > records[0].seq);
});

test('invalid endpoint/options fail before opening a socket', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'calrec-options-test-'));
    assert.throws(() => parseOptions(['--port', '0'], base), /Port/);
    assert.throws(() => parseOptions(['--count', '257'], base), /GPO count/);
    assert.throws(() => parseOptions(['--path', '1.1'], base), /Matrix path/);
    assert.throws(() => parseOptions(['--duration', 'NaN'], base), /Duration/);
    assert.equal(parseOptions([], base).port, 62001);
});

test('real TCP/S101 simulation covers multipart snapshots, edges, keepalives, reconnect and read-only traffic', async t => {
    const peers = new Set();
    const requests = [];
    const server = net.createServer(socket => {
        const codec = new S101Codec();
        const peer = { socket, codec };
        peers.add(peer);
        socket.on('error', () => {});
        socket.on('close', () => peers.delete(peer));
        socket.on('data', data => codec.dataIn(data));
        codec.on('keepaliveReq', () => socket.write(codec.keepAliveResponse()));
        codec.on('emberPacket', packet => {
            const decoded = berDecode(packet);
            requests.push(...elements(decoded.value));
            const requestedMatrix = elements(decoded.value).find(e => e.path === '1.1.2');
            if (requestedMatrix) {
                // A full 256-target snapshot forces multi-frame S101 reassembly.
                send(peer, matrix(connections(256, [1]), {
                    identifier: 'outputs', targetCount: 256, sourceCount: 1,
                    matrixType: 'ONE_TO_N', addressingMode: 'LINEAR'
                }), true);
            }
        });
    });
    function send(peer, node, fragment = false) {
        const bytes = Buffer.concat(peer.codec.encodeBER(encoded(node)));
        if (fragment) {
            // Deliberately split in the middle of framing/header/payload data.
            peer.socket.write(bytes.subarray(0, 3));
            peer.socket.write(bytes.subarray(3, 17));
            peer.socket.write(bytes.subarray(17));
        } else peer.socket.write(bytes);
    }
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const records = [];
    const monitor = new Monitor({ host: '127.0.0.1', port: server.address().port,
        matrixPath: '1.1.2', gpoCount: 20, retryMs: 30,
        keepaliveMs: 120, keepaliveTimeoutMs: 300, connectTimeoutMs: 500 }, e => records.push(e));
    t.after(async () => {
        monitor.stop();
        for (const peer of peers) peer.socket.destroy();
        await new Promise(resolve => server.close(resolve));
    });
    monitor.start();
    await waitFor(() => records.filter(e => e.type === 'initial_state').length === 20, '20 baselines');
    assert.equal(monitor.tracker.snapshot()[1].active, true);
    assert.equal(monitor.stats.changes, 0);
    // Wait for the explicit initial connection request before testing live-only updates.
    await waitFor(() => records.filter(e => e.type === 'directory_request').length === 5, 'initial requests');
    await waitFor(() => monitor.tracker.reports >= 2, 'both initial responses');
    const peer = [...peers][0];
    send(peer, matrix({ 0: { target: 0, sources: [0] } }), true);
    await waitFor(() => monitor.stats.changes === 1, 'ON');
    send(peer, matrix({ 0: { target: 0, sources: [0] } }));
    send(peer, matrix({ 0: { target: 0 } }));
    await waitFor(() => monitor.stats.changes === 2, 'OFF');
    assert.deepEqual(records.filter(e => e.type === 'state_change').map(e => e.edge), ['RISING', 'FALLING']);
    await waitFor(() => monitor.stats.keepaliveResponses >= 2, 'keepalive replies');
    peer.socket.write(peer.codec.keepAliveRequest());
    await waitFor(() => monitor.stats.keepaliveRequests === 1, 'provider keepalive');
    peer.socket.destroy();
    await waitFor(() => records.filter(e => e.type === 'initial_state' && e.connectionId === 2).length === 20, 'reconnect baselines');
    assert.equal(monitor.stats.connections, 2);
    assert.equal(monitor.stats.changes, 2);
    assert.equal(monitor.stats.decodeErrors, 0);
    // Every outgoing Ember payload must consist exclusively of directory requests.
    for (const node of requests) {
        assert.equal(node.contents.connections, undefined);
        assert.equal(node.contents.value, undefined);
        if (node.contents.type === 'COMMAND') assert.equal(node.contents.number, 32);
    }
    assert.ok(records.some(e => e.type === 'wire' && e.direction === 'rx'));
    assert.ok(records.some(e => e.type === 'decoded_packet'));
});

test('a silent provider triggers keepalive reconnect and stop cancels all retries', async t => {
    const sockets = new Set();
    const server = net.createServer(socket => {
        sockets.add(socket);
        socket.on('error', () => {});
        socket.on('close', () => sockets.delete(socket));
        socket.on('data', () => {}); // deliberately no keepalive response
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const records = [];
    const monitor = new Monitor({ host: '127.0.0.1', port: server.address().port,
        matrixPath: '1.1.2', gpoCount: 20, retryMs: 30,
        keepaliveMs: 50, keepaliveTimeoutMs: 50 }, e => records.push(e));
    t.after(async () => {
        monitor.stop();
        for (const socket of sockets) socket.destroy();
        await new Promise(resolve => server.close(resolve));
    });
    monitor.start();
    await waitFor(() => monitor.stats.connections === 2, 'reconnect silent provider');
    assert.ok(records.some(e => e.type === 'warning' && /keepalive/.test(e.message)));
    monitor.stop();
    const attempts = monitor.connectionId;
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(monitor.connectionId, attempts);
});
