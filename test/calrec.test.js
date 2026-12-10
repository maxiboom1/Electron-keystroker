'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CalrecService } = require('../src/services/calrecService');
const { MatrixState, INPUTS, OUTPUTS, feedbackRequest } = require('../src/services/calrecProtocol');
const { berDecode } = require('emberplus-connection');
const { Model } = require('emberplus-connection');
const { Provider, waitFor, fastTiming } = require('./support/provider');
const fixtures = require('./fixtures/calrec-packets.json');

async function setup(t, owned = [1, 2], desired = 1, timing = {}) {
    const provider = await new Provider().start();
    const service = new CalrecService({ ...fastTiming, ...timing });
    t.after(async () => { await service.shutdown(); await provider.close(); });
    await service.configure({ enabled: true, host: '127.0.0.1', port: provider.port });
    service.setFeedback(owned, desired);
    return { provider, service };
}

test('captured Calrec packets preserve baselines, partial updates and missing identifier metadata', () => {
    const service = new CalrecService();
    const changes = [];
    service.on('gpo-changes', c => changes.push(...c));
    const packet = name => Buffer.from(fixtures.find(p => p.name === name).berHex, 'hex');
    service.acceptPacket(packet('initial-off'));
    assert.equal(service.outputs.states.size, 80);
    assert.equal(changes.length, 0);
    service.acceptPacket(packet('identifier-omitted'));
    assert.equal(service.outputs.metadata.identifier, 'outputs');
    service.acceptPacket(packet('gpo1-on'));
    service.acceptPacket(packet('gpo1-on'));
    service.acceptPacket(packet('gpo1-off'));
    assert.deepEqual(changes.map(c => [c.gpo, c.active]), [[1, true], [1, false]]);
    service.outputs = new MatrixState();
    service.acceptPacket(packet('reconnect-gpo2-on'));
    assert.equal(service.outputs.states.get(1), true);
    assert.equal(changes.length, 2);
    service.acceptPacket(packet('gpo2-off'));
    assert.deepEqual(changes.at(-1), { gpo: 2, target: 1, active: false, initial: false });
});

test('feedback encoder only writes the inputs matrix and targets 0–79', () => {
    const root = berDecode(feedbackRequest([0, 19, 20, 79], true)).value;
    const matrix = Object.values(root)[0];
    assert.equal(matrix.path, INPUTS);
    assert.deepEqual(Object.values(matrix.contents.connections).map(c => [c.target, c.operation, c.sources]),
        [[0, 'CONNECT', [0]], [19, 'CONNECT', [0]], [20, 'CONNECT', [0]], [79, 'CONNECT', [0]]]);
    assert.throws(() => feedbackRequest([80], false));
});

test('TCP discovery, multipart frames and live edges work without background polling', async t => {
    const { provider, service } = await setup(t, [], null);
    const changes = []; service.on('gpo-changes', c => changes.push(...c));
    await waitFor(() => service.outputs.ready, 'output baseline');
    const directories = provider.requests.filter(n => n.contents.type === 'COMMAND').length;
    provider.output([[0, true]]);
    await waitFor(() => changes.length === 1);
    provider.output([[0, true]]);
    provider.output([[0, false]]);
    await waitFor(() => changes.length === 2);
    assert.deepEqual(changes.map(c => c.active), [true, false]);
    assert.equal(service.outputs.states.get(1), false);
    await waitFor(() => service.inputs.ready);
    assert.equal(provider.writes.length, 0);
    // Discovery has exactly five requests; the service does not poll live GPOs.
    assert.equal(provider.requests.filter(n => n.contents.type === 'COMMAND').length, Math.max(directories, 5));
});

test('feedback startup clears other assigned GPIs and never touches unassigned ones', async t => {
    const provider = await new Provider().start();
    provider.inputs.set(1, true); provider.inputs.set(9, true);
    const service = new CalrecService(fastTiming);
    t.after(async () => { await service.shutdown(); await provider.close(); });
    await service.configure({ enabled: true, host: '127.0.0.1', port: provider.port });
    service.setFeedback([1, 2], 1);
    await waitFor(() => service.status.feedback === 'synced');
    assert.equal(provider.inputs.get(0), true);
    assert.equal(provider.inputs.get(1), false);
    assert.equal(provider.inputs.get(9), true);
    assert.ok(provider.writes.every(w => w.path === INPUTS && w.connections.every(c => c.target === 0 || c.target === 1)));
    const count = provider.writes.length;
    service.setFeedback([1, 2], 1);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(provider.writes.length, count);
});

test('rapid selection waits for previous OFF confirmation and coalesces obsolete ON writes', async t => {
    const { provider, service } = await setup(t, [1, 2, 3], 1);
    await waitFor(() => service.status.feedback === 'synced');
    provider.mode = 'hold';
    const start = provider.writes.length;
    service.setFeedback([1, 2, 3], 2);
    await waitFor(() => provider.held.length === 1);
    assert.equal(provider.held[0].connections[0].operation, 'DISCONNECT');
    assert.equal(provider.inputs.get(1), false);
    service.setFeedback([1, 2, 3], 3);
    provider.mode = 'auto'; provider.complete(provider.held.shift());
    await waitFor(() => service.status.feedback === 'synced' && provider.inputs.get(2));
    assert.equal(provider.inputs.get(0), false); assert.equal(provider.inputs.get(1), false);
    assert.ok(!provider.writes.slice(start).some(w => w.connections.some(c => c.target === 1 && c.operation === 'CONNECT')));
    assert.deepEqual(provider.writes.slice(start).flatMap(w => w.connections.map(c => [c.target, c.operation])),
        [[0, 'DISCONNECT'], [2, 'CONNECT']]);
});

test('retired feedback mappings are cleared; an unmapped selected cue clears previous feedback', async t => {
    const { provider, service } = await setup(t);
    await waitFor(() => service.status.feedback === 'synced');
    service.setFeedback([2, 3], 3);
    await waitFor(() => service.status.feedback === 'synced' && provider.inputs.get(2));
    assert.equal(provider.inputs.get(0), false);
    assert.equal(service.retired.size, 0);
    service.setFeedback([2, 3], null);
    await waitFor(() => service.status.feedback === 'synced' && !provider.inputs.get(2));
    assert.equal(provider.inputs.get(1), false);
});

test('missing acknowledgements read back, warn and retry; GPO changes continue', async t => {
    const { provider, service } = await setup(t);
    await waitFor(() => service.status.feedback === 'synced');
    provider.mode = 'hold';
    const changes = []; service.on('gpo-changes', c => changes.push(...c));
    service.setFeedback([1, 2], 2);
    provider.output([[2, true]]);
    await waitFor(() => service.status.feedback === 'warning', 'feedback timeout');
    assert.equal(service.status.connection, 'connected');
    assert.equal(changes[0].gpo, 3);
    assert.match(service.status.message, /not confirmed/);
    provider.mode = 'auto';
    await waitFor(() => service.status.feedback === 'synced' && provider.inputs.get(1), 'feedback retry');
});

test('locked feedback is a warning and never asserts the next GPI before clearing the old one', async t => {
    const { provider, service } = await setup(t);
    await waitFor(() => service.status.feedback === 'synced');
    provider.mode = 'locked';
    service.setFeedback([1, 2], 2);
    await waitFor(() => service.status.feedback === 'warning');
    assert.match(service.status.message, /locked/);
    assert.equal(provider.inputs.get(0), true); assert.equal(provider.inputs.get(1), false);
});

test('an invalid feedback matrix warns without interrupting GPO reception', async t => {
    const { provider, service } = await setup(t);
    await waitFor(() => service.status.feedback === 'synced');
    for (const peer of provider.peers) provider.send(peer, new Model.QualifiedElementImpl(INPUTS, {
        type: 'MATRIX', identifier: 'inputs', sourceCount: 2
    }));
    await waitFor(() => service.status.feedback === 'warning');
    assert.equal(service.status.connection, 'connected');
    const changes = []; service.on('gpo-changes', c => changes.push(...c));
    provider.output([[3, true]]);
    await waitFor(() => changes.some(c => c.gpo === 4 && c.active));
    await waitFor(() => service.status.feedback === 'synced', 'feedback matrix refreshed');
});

test('reconnect retains selected feedback, refreshes baseline and never replays already-ON GPOs', async t => {
    const { provider, service } = await setup(t);
    await waitFor(() => service.status.feedback === 'synced');
    const changes = []; service.on('gpo-changes', c => changes.push(...c));
    provider.output([[0, true], [19, true]]);
    await waitFor(() => changes.length === 2);
    provider.disconnect();
    await waitFor(() => provider.sessions === 2 && service.status.feedback === 'synced');
    assert.equal(changes.length, 2);
    assert.equal(service.outputs.states.get(19), true);
    assert.equal(provider.inputs.get(0), true);
    provider.output([[19, false]]); await waitFor(() => changes.length === 3);
    provider.output([[19, true]]); await waitFor(() => changes.length === 4);
});

test('silent network loss triggers reconnect and shutdown clears feedback within its deadline', async t => {
    const { provider, service } = await setup(t);
    await waitFor(() => service.status.feedback === 'synced');
    provider.keepalive = false;
    await waitFor(() => provider.sessions >= 2, 'heartbeat reconnect');
    provider.keepalive = true;
    await waitFor(() => service.status.feedback === 'synced');
    await service.configure({ enabled: false, host: '127.0.0.1', port: provider.port });
    assert.equal(provider.inputs.get(0), false);
    assert.equal(service.status.connection, 'disabled');
    const sessions = provider.sessions;
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(provider.sessions, sessions);
});

test('an unreachable endpoint retries and shutdown cancels reconnect attempts', async t => {
    const provider = await new Provider().start(); const port = provider.port; await provider.close();
    const service = new CalrecService(fastTiming); t.after(() => service.shutdown());
    const states = []; service.on('status', s => states.push(s.connection));
    await service.configure({ enabled: true, host: '127.0.0.1', port });
    await waitFor(() => states.filter(s => s === 'reconnecting').length >= 2);
    await service.shutdown();
    const sessions = service.session;
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(service.session, sessions);
});

test('endpoint changes clear the old mixer before synchronizing the new mixer', async t => {
    const { provider, service } = await setup(t);
    const second = await new Provider().start(); t.after(() => second.close());
    await waitFor(() => service.status.feedback === 'synced');
    await service.configure({ enabled: true, host: '127.0.0.1', port: second.port });
    assert.equal(provider.inputs.get(0), false);
    service.setFeedback([3], 3);
    await waitFor(() => service.status.feedback === 'synced' && second.inputs.get(2));
    assert.ok(second.writes.every(w => w.connections.every(c => c.target === 2)));
});

test('a stuck feedback acknowledgement cannot prevent bounded shutdown', async t => {
    const { provider, service } = await setup(t, [1, 2], 1, { feedbackAck: 2000, cleanup: 50 });
    await waitFor(() => service.status.feedback === 'synced');
    provider.mode = 'hold'; service.setFeedback([1, 2], 2);
    await waitFor(() => provider.held.length === 1);
    const start = Date.now();
    await service.shutdown();
    assert.ok(Date.now() - start < 300);
    assert.equal(service.status.connection, 'disabled');
});
