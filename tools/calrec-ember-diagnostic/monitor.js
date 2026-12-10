'use strict';

const net = require('node:net');
const { EventEmitter } = require('node:events');
const { S101Codec, berDecode } = require('emberplus-connection');
const { directoryRequest, MatrixTracker } = require('./protocol');

class Monitor extends EventEmitter {
    constructor(options, report) {
        super();
        this.options = { retryMs: 3000, connectTimeoutMs: 5000,
            keepaliveMs: 10000, keepaliveTimeoutMs: 5000, ...options };
        this.report = report;
        this.tracker = new MatrixTracker(options.matrixPath, options.gpoCount);
        this.stopped = true;
        this.connectionId = 0;
        this.packetId = 0;
        this.socket = null;
        this.retryTimer = null;
        this.timers = new Set();
        this.stats = { connections: 0, rxBytes: 0, txBytes: 0, packets: 0,
            changes: 0, initialStates: 0, decodeErrors: 0, keepaliveRequests: 0, keepaliveResponses: 0 };
    }

    record(type, data = {}) {
        const event = { type, connectionId: this.connectionId, ...data };
        this.report(event);
        this.emit('record', event);
    }

    later(callback, ms) {
        const timer = setTimeout(() => { this.timers.delete(timer); callback(); }, ms);
        this.timers.add(timer);
        return timer;
    }

    start() {
        this.stopped = false;
        this.connect();
    }

    connect() {
        if (this.stopped) return;
        this.connectionId++;
        this.tracker.reset();
        this.awaitingKeepalive = false;
        const codec = new S101Codec(); // fresh framing state on every connection
        this.codec = codec;
        const socket = new net.Socket();
        this.socket = socket;
        this.record('connecting', { host: this.options.host, port: this.options.port });
        socket.setNoDelay(true);
        const connectTimer = this.later(() => {
            this.record('warning', { message: 'TCP connection timed out.' });
            socket.destroy();
        }, this.options.connectTimeoutMs);
        socket.once('connect', () => {
            clearTimeout(connectTimer);
            this.timers.delete(connectTimer);
            this.stats.connections++;
            this.record('connected', { localAddress: socket.localAddress, localPort: socket.localPort,
                remoteAddress: socket.remoteAddress, remotePort: socket.remotePort });
            this.emit('connected');
            // Discover only the relevant hierarchy, then request matrix state explicitly.
            const parts = this.options.matrixPath.split('.');
            ['', parts.slice(0, 1).join('.'), parts.slice(0, 2).join('.'), this.options.matrixPath]
                .forEach((path, i) => this.later(() => this.requestDirectory(path), i * 100));
            this.later(() => this.requestDirectory(this.options.matrixPath, true), 600);
            this.later(() => this.snapshot('after-connect'), 2000);
            this.later(() => {
                if (!this.tracker.reports) this.record('warning', {
                    message: 'No output matrix report yet. Check Ember+ GPIO enable, endpoint and matrix path. Raw traffic is being saved.'
                });
            }, 8000);
            this.scheduleKeepalive();
        });
        codec.on('keepaliveReq', () => {
            this.stats.keepaliveRequests++;
            this.record('keepalive', { direction: 'rx', kind: 'request' });
            this.write(codec.keepAliveResponse(), 'keepalive-response');
        });
        codec.on('keepaliveResp', () => {
            this.stats.keepaliveResponses++;
            this.awaitingKeepalive = false;
            this.record('keepalive', { direction: 'rx', kind: 'response' });
        });
        codec.on('emberPacket', packet => this.acceptBER(packet, 'ember'));
        codec.on('emberStreamPacket', packet => this.acceptBER(packet, 'stream'));
        socket.on('data', data => {
            this.stats.rxBytes += data.length;
            this.record('wire', { direction: 'rx', bytes: data.length, hex: data.toString('hex') });
            try { codec.dataIn(data); }
            catch (error) {
                this.stats.decodeErrors++;
                this.record('decode_error', { message: error.message });
                // A malformed/oversized frame must not leave an unbounded buffer alive.
                socket.destroy();
            }
        });
        socket.on('error', error => this.record('socket_error', { code: error.code, message: error.message }));
        socket.once('close', hadError => {
            if (this.socket !== socket) return;
            for (const timer of this.timers) clearTimeout(timer);
            this.timers.clear();
            this.record('disconnected', { hadError, snapshot: this.tracker.snapshot() });
            this.socket = null;
            this.codec = null;
            this.tracker.reset();
            this.emit('disconnected');
            if (!this.stopped) {
                this.record('retry_scheduled', { delayMs: this.options.retryMs });
                this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, this.options.retryMs);
            }
        });
        socket.connect(this.options.port, this.options.host);
    }

    write(data, reason) {
        if (!this.socket || this.socket.destroyed || !this.socket.readyState || this.socket.readyState !== 'open') return;
        this.stats.txBytes += data.length;
        this.record('wire', { direction: 'tx', reason, bytes: data.length, hex: data.toString('hex') });
        this.socket.write(data);
    }

    requestDirectory(path, connectionsOnly = false) {
        if (!this.codec || this.socket?.readyState !== 'open') return;
        this.record('directory_request', { path: path || '<root>', connectionsOnly });
        for (const frame of this.codec.encodeBER(directoryRequest(path, connectionsOnly))) {
            this.write(frame, 'get-directory');
        }
    }

    acceptBER(packet, kind) {
        const packetId = ++this.packetId;
        this.stats.packets++;
        try {
            const decoded = berDecode(packet);
            this.record('decoded_packet', { packetId, kind, berHex: packet.toString('hex'), decoded });
            for (const error of decoded.errors || []) {
                this.stats.decodeErrors++;
                this.record('decode_error', { packetId, message: error.message || String(error) });
            }
            const events = this.tracker.accept(decoded.value, packetId);
            for (const event of events) {
                if (event.type === 'state_change') this.stats.changes++;
                if (event.type === 'initial_state') this.stats.initialStates++;
                this.record(event.type, event);
            }
        } catch (error) {
            this.stats.decodeErrors++;
            this.record('decode_error', { packetId, message: error.message, berHex: packet.toString('hex') });
        }
    }

    scheduleKeepalive() {
        this.later(() => {
            if (!this.codec || this.socket?.readyState !== 'open') return;
            this.awaitingKeepalive = true;
            this.record('keepalive', { direction: 'tx', kind: 'request' });
            this.write(this.codec.keepAliveRequest(), 'keepalive-request');
            this.later(() => {
                if (this.awaitingKeepalive && this.socket) {
                    this.record('warning', { message: 'No Ember+ keepalive response; reconnecting.' });
                    this.socket.destroy();
                }
            }, this.options.keepaliveTimeoutMs);
            this.scheduleKeepalive();
        }, this.options.keepaliveMs);
    }

    snapshot(reason = 'manual') {
        this.record('snapshot', { reason, matrixReports: this.tracker.reports,
            metadata: this.tracker.metadata, states: this.tracker.snapshot(), stats: { ...this.stats } });
    }

    refresh() {
        this.record('marker', { note: 'Manual state refresh requested. Subsequent replies are solicited, not necessarily spontaneous changes.' });
        this.snapshot('before-manual-refresh');
        this.requestDirectory(this.options.matrixPath, true);
    }

    reconnect() {
        this.record('marker', { note: 'Manual reconnect requested.' });
        if (this.socket) this.socket.destroy();
        // If already waiting for a retry, keep that one retry.
    }

    stop() {
        this.stopped = true;
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
        for (const timer of this.timers) clearTimeout(timer);
        this.timers.clear();
        this.snapshot('shutdown');
        this.socket?.destroy();
    }
}

module.exports = { Monitor };

