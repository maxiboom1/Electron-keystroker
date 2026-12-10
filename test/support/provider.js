'use strict';
const net = require('net');
const { once } = require('events');
const { S101Codec, berEncode, berDecode, Model, Types } = require('emberplus-connection');
const { INPUTS, OUTPUTS, elements } = require('../../src/services/calrecProtocol');

const waitFor = (predicate, label = 'condition', timeout = 2500) => new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
        if (predicate()) { clearInterval(timer); resolve(); }
        else if (Date.now() - start > timeout) { clearInterval(timer); reject(new Error(`Timed out: ${label}`)); }
    }, 5);
});

class Provider {
    constructor() {
        this.inputs = new Map(Array.from({ length: 256 }, (_, n) => [n, false]));
        this.outputs = new Map(this.inputs);
        this.peers = new Set();
        this.writes = [];
        this.held = [];
        this.requests = [];
        this.mode = 'auto';
        this.behavior = null;
        this.keepalive = true;
        this.silent = false;
        this.sessions = 0;
        this.server = net.createServer(socket => this.accept(socket));
    }
    async start(port = 0) {
        this.server.listen(port, '127.0.0.1');
        await once(this.server, 'listening');
        this.port = this.server.address().port;
        return this;
    }
    accept(socket) {
        const peer = { socket, codec: new S101Codec(), id: ++this.sessions };
        this.peers.add(peer);
        socket.on('error', () => {});
        socket.on('close', () => this.peers.delete(peer));
        socket.on('data', bytes => peer.codec.dataIn(bytes));
        peer.codec.on('keepaliveReq', () => {
            if (this.keepalive) socket.write(peer.codec.keepAliveResponse());
        });
        peer.codec.on('emberPacket', bytes => {
            if (this.silent) return;
            const nodes = elements(berDecode(bytes).value);
            this.requests.push(...nodes);
            for (const node of nodes) {
                if (node.contents.connections) {
                    const write = { path: node.path, connections: Object.values(node.contents.connections), peer };
                    this.writes.push(write);
                    const mode = this.behavior ? this.behavior(write) : this.mode;
                    if (mode === 'hold') this.held.push(write);
                    else this.complete(write, mode === 'locked');
                }
            }
            for (const node of nodes.filter(n => n.contents.type === 'COMMAND' && n.contents.number === 32)) {
                const matrixPath = node.path.split('.').slice(0, -1).join('.');
                if ([INPUTS, OUTPUTS].includes(matrixPath)) this.sendMatrix(peer, matrixPath);
            }
        });
    }
    sendMatrix(peer, matrixPath, targets, disposition) {
        const states = matrixPath === INPUTS ? this.inputs : this.outputs;
        const chosen = targets || [...states.keys()];
        const connections = Object.fromEntries(chosen.map(target => [target, { target,
            ...(states.get(target) ? { sources: [0] } : {}), ...(disposition ? { disposition } : {}) }]));
        this.send(peer, new Model.QualifiedElementImpl(matrixPath, { type: 'MATRIX',
            identifier: matrixPath === INPUTS ? 'inputs' : 'outputs', targetCount: 256, sourceCount: 1,
            matrixType: 'ONE_TO_N', addressingMode: 'LINEAR', connections }));
    }
    send(peer, node) {
        if (peer.socket.destroyed) return;
        // Exercise both S101 multipart and arbitrary TCP segmentation.
        const bytes = Buffer.concat(peer.codec.encodeBER(berEncode([node], Types.RootType.Elements)));
        peer.socket.write(bytes.subarray(0, 3));
        peer.socket.write(bytes.subarray(3, 19));
        peer.socket.write(bytes.subarray(19));
    }
    complete(write, locked = false) {
        if (!locked) for (const c of write.connections) {
            this.inputs.set(c.target, c.operation === 'CONNECT');
        }
        this.sendMatrix(write.peer, INPUTS, write.connections.map(c => c.target), locked ? 'LOCKED' : 'MODIFIED');
    }
    output(changes) {
        for (const [target, active] of changes) this.outputs.set(target, active);
        for (const peer of this.peers) this.sendMatrix(peer, OUTPUTS, changes.map(([target]) => target), 'MODIFIED');
    }
    disconnect() { for (const peer of this.peers) peer.socket.destroy(); }
    async close() { this.disconnect(); await new Promise(resolve => this.server.close(resolve)); }
}

const fastTiming = { retry: 30, connect: 100, baseline: 500, heartbeat: 200, heartbeatResponse: 100,
    feedbackAck: 60, feedbackRetry: 100, cleanup: 100, discoveryStep: 2 };

module.exports = { Provider, waitFor, fastTiming };
