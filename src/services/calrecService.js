'use strict';

const net = require('net');
const { EventEmitter } = require('events');
const { S101Codec, berDecode } = require('emberplus-connection');
const { INPUTS, OUTPUTS, directoryRequest, feedbackRequest, elements, MatrixState } = require('./calrecProtocol');

class CalrecService extends EventEmitter {
    constructor(timing = {}) {
        super();
        this.timing = { connect: 5000, baseline: 5000, retry: 3000, heartbeat: 10000,
            heartbeatResponse: 5000, feedbackAck: 2000, feedbackRetry: 3000, cleanup: 1000,
            discoveryStep: 100, ...timing };
        this.config = { enabled: false, host: '10.10.10.15', port: 62001 };
        this.status = { connection: 'disabled', feedback: 'inactive', message: '' };
        this.owned = new Set();
        this.retired = new Set();
        this.desired = null;
        this.feedbackRevision = 0;
        this.session = 0;
        this.timers = new Set();
        this.socket = null;
        this.stopped = true;
        this.closing = false;
        this.inputs = new MatrixState();
        this.outputs = new MatrixState();
        this.inputError = null;
        this.pending = null;
        this.feedbackTask = null;
        this.feedbackRetry = null;
        this.configureQueue = Promise.resolve();
    }

    getStatus() { return { ...this.status, host: this.config.host, port: this.config.port }; }

    setStatus(patch) {
        const next = { ...this.status, ...patch };
        if (JSON.stringify(next) === JSON.stringify(this.status)) return;
        this.status = next;
        this.emit('status', this.getStatus());
    }

    later(callback, ms) {
        const timer = setTimeout(() => { this.timers.delete(timer); callback(); }, ms);
        this.timers.add(timer);
        return timer;
    }

    cancel(timer) { clearTimeout(timer); this.timers.delete(timer); }

    configure(config) {
        const next = { enabled: config.enabled, host: config.host, port: config.port };
        const task = this.configureQueue.then(async () => {
            if (this.disposed) return;
            if (JSON.stringify(next) === JSON.stringify(this.config)) return;
            const endpointChanged = next.host !== this.config.host || next.port !== this.config.port;
            await this.close();
            if (this.disposed) return;
            if (endpointChanged) { this.owned.clear(); this.retired.clear(); this.desired = null; }
            this.config = next;
            this.emit('status', this.getStatus());
            if (next.enabled) { this.stopped = false; this.closing = false; this.connect(); }
        });
        this.configureQueue = task.catch(() => {});
        return task;
    }

    setFeedback(gpis, selectedGpi) {
        const next = new Set(gpis.filter(n => Number.isInteger(n) && n >= 1 && n <= 20).map(n => n - 1));
        for (const target of this.owned) if (!next.has(target)) this.retired.add(target);
        for (const target of next) this.retired.delete(target);
        const desired = selectedGpi == null ? null : selectedGpi - 1;
        if (desired !== null && !next.has(desired)) throw new Error('Selected feedback GPI must belong to an assigned cue.');
        const changed = desired !== this.desired || [...next].join(',') !== [...this.owned].join(',');
        this.owned = next;
        this.desired = desired;
        if (changed) this.feedbackRevision++;
        this.syncFeedback();
    }

    connect() {
        if (this.stopped || this.closing) return;
        const session = ++this.session;
        this.inputs = new MatrixState();
        this.outputs = new MatrixState();
        this.inputError = null;
        this.setStatus({ connection: 'connecting', feedback: 'inactive', message: '' });
        const socket = new net.Socket();
        const codec = new S101Codec();
        this.socket = socket;
        this.codec = codec;
        socket.setNoDelay(true);
        const connectTimer = this.later(() => socket.destroy(new Error('Calrec connection timed out.')), this.timing.connect);
        socket.once('connect', () => {
            this.cancel(connectTimer);
            this.setStatus({ connection: 'synchronizing', message: '' });
            ['', '1', '1.1', OUTPUTS, INPUTS].forEach((path, i) => {
                this.later(() => this.requestDirectory(path), i * this.timing.discoveryStep);
            });
            this.baselineTimer = this.later(() => {
                if (!this.outputs.ready) socket.destroy(new Error('Calrec did not report a complete GPO baseline.'));
            }, this.timing.baseline);
            this.heartbeat(session);
        });
        codec.on('keepaliveReq', () => this.writeFrame(codec.keepAliveResponse()));
        codec.on('keepaliveResp', () => { this.cancel(this.heartbeatTimer); });
        codec.on('emberPacket', packet => {
            if (this.session !== session) return;
            try { this.acceptPacket(packet); }
            catch (error) { socket.destroy(error); }
        });
        socket.on('data', data => {
            if (this.session !== session) return;
            try { codec.dataIn(data); } catch (error) { socket.destroy(error); }
        });
        socket.on('error', error => {
            if (this.session === session) this.setStatus({ message: error.message });
        });
        socket.once('close', () => {
            if (this.session !== session) return;
            this.socket = null;
            this.clearTimers();
            this.pending?.finish(new Error('Calrec disconnected.'));
            this.inputs = new MatrixState();
            this.outputs = new MatrixState();
            if (!this.stopped && !this.closing) {
                this.setStatus({ connection: 'reconnecting', feedback: 'inactive' });
                this.later(() => this.connect(), this.timing.retry);
            }
        });
        socket.connect(this.config.port, this.config.host);
    }

    clearTimers() {
        for (const timer of this.timers) clearTimeout(timer);
        this.timers.clear();
        this.feedbackRetry = null;
    }

    heartbeat(session) {
        this.later(() => {
            if (this.session !== session || !this.isOpen()) return;
            this.writeFrame(this.codec.keepAliveRequest());
            this.heartbeatTimer = this.later(() => {
                this.socket?.destroy(new Error('Calrec keepalive response timed out.'));
            }, this.timing.heartbeatResponse);
            this.heartbeat(session);
        }, this.timing.heartbeat);
    }

    isOpen() { return this.socket && !this.socket.destroyed && this.socket.readyState === 'open'; }

    writeFrame(frame) {
        if (!this.isOpen()) return false;
        this.socket.write(frame);
        return true;
    }

    sendBER(bytes) {
        if (!this.isOpen()) return false;
        for (const frame of this.codec.encodeBER(bytes)) this.writeFrame(frame);
        return true;
    }

    requestDirectory(path) { return this.sendBER(directoryRequest(path)); }

    acceptPacket(packet) {
        const decoded = berDecode(packet);
        // A connection-only update may omit the matrix identifier. Its numeric
        // path still identifies the matrix; never replace cached metadata by ''.
        const errors = decoded.errors.filter(error => !/decode matrix contents: For required property 'identifier', value is missing/.test(error.message));
        if (errors.length) throw new Error(`Calrec decode error: ${errors.map(e => e.message).join('; ')}`);
        const wasReady = this.outputs.ready;
        const changes = [];
        for (const node of elements(decoded.value)) {
            if (node.contents.type !== 'MATRIX') continue;
            if (node.path === OUTPUTS) changes.push(...this.outputs.apply(node.contents).changes);
            else if (node.path === INPUTS) {
                let result;
                try { result = this.inputs.apply(node.contents); this.inputError = null; }
                catch (error) { this.inputError = error; this.pending?.finish(error); continue; }
                if (this.pending) {
                    if (result.locked.some(target => this.pending.expected.has(target))) {
                        this.pending.finish(new Error('Calrec locked a feedback GPI.'));
                    } else if ([...this.pending.expected].every(([target, active]) => this.inputs.states.get(target) === active)) {
                        this.pending.finish();
                    }
                }
            }
        }
        if (this.outputs.ready) {
            this.cancel(this.baselineTimer);
            if (!this.closing) this.setStatus({ connection: 'connected' });
            if (wasReady && !this.closing) {
                const live = changes.filter(change => !change.initial);
                if (live.length) this.emit('gpo-changes', live);
            }
            this.syncFeedback();
        }
    }

    syncFeedback() {
        if (!this.isOpen() || !this.outputs.ready || this.closing || this.stopped || this.feedbackTask || this.feedbackRetry) return;
        const session = this.session;
        const task = this.feedbackLoop(session).catch(error => {
            if (this.session !== session || this.closing || this.stopped || !this.isOpen()) return;
            this.setStatus({ feedback: 'warning', message: error.message });
            this.feedbackRetry = this.later(() => {
                this.feedbackRetry = null;
                if (this.inputError) this.requestDirectory(INPUTS);
                this.syncFeedback();
            }, this.timing.feedbackRetry);
        }).finally(() => {
            if (this.feedbackTask === task) {
                this.feedbackTask = null;
                const mismatch = [...new Set([...this.owned, ...this.retired])]
                    .some(target => this.inputs.states.get(target) !== (target === this.desired));
                if (this.session !== session || mismatch) this.syncFeedback();
            }
        });
        this.feedbackTask = task;
    }

    async feedbackLoop(session) {
        while (session === this.session && !this.closing && this.isOpen()) {
            if (this.inputError) throw this.inputError;
            const revision = this.feedbackRevision;
            const targets = new Set([...this.owned, ...this.retired]);
            if (!targets.size) { this.setStatus({ feedback: 'inactive', message: '' }); return; }
            this.setStatus({ feedback: 'pending', message: '' });
            const off = [...targets].filter(target => target !== this.desired && this.inputs.states.get(target) !== false);
            if (off.length) await this.writeFeedback(off, false);
            if (session !== this.session || this.closing) return;
            for (const target of this.retired) if (this.inputs.states.get(target) === false) this.retired.delete(target);
            if (revision !== this.feedbackRevision) continue;
            if (this.desired !== null && this.inputs.states.get(this.desired) !== true) await this.writeFeedback([this.desired], true);
            if (session !== this.session || this.closing) return;
            if (revision !== this.feedbackRevision) continue;
            this.setStatus({ feedback: this.owned.size ? 'synced' : 'inactive', message: '' });
            return;
        }
    }

    writeFeedback(targets, active) {
        if (!this.isOpen()) return Promise.reject(new Error('Calrec is disconnected.'));
        return new Promise((resolve, reject) => {
            const pending = { expected: new Map(targets.map(target => [target, active])), timer: null,
                finish: error => {
                    if (this.pending !== pending) return;
                    this.cancel(pending.timer);
                    this.pending = null;
                    error ? reject(error) : resolve();
                } };
            this.pending = pending;
            const arm = refreshed => {
                pending.timer = this.later(() => {
                    if (this.pending !== pending) return;
                    if (!refreshed) { this.requestDirectory(INPUTS); arm(true); }
                    else pending.finish(new Error(`Feedback GPI ${targets.map(n => n + 1).join(', ')} was not confirmed by Calrec.`));
                }, this.timing.feedbackAck);
            };
            arm(false);
            if (!this.sendBER(feedbackRequest(targets, active))) pending.finish(new Error('Could not send Calrec feedback.'));
        });
    }

    async close() {
        this.closing = true;
        this.stopped = true;
        this.pending?.finish(new Error('Calrec settings or application lifecycle changed.'));
        if (this.isOpen()) {
            const targets = [...new Set([...this.owned, ...this.retired])];
            if (targets.length) {
                let deadline;
                await Promise.race([
                    this.writeFeedback(targets, false).catch(error => this.emit('diagnostic', error.message)),
                    new Promise(resolve => { deadline = setTimeout(resolve, this.timing.cleanup); })
                ]);
                clearTimeout(deadline);
            }
        }
        this.pending?.finish(new Error('Calrec connection closed.'));
        this.session++;
        this.clearTimers();
        this.socket?.destroy();
        this.socket = null;
        this.feedbackTask = null;
        this.inputs = new MatrixState();
        this.outputs = new MatrixState();
        this.setStatus({ connection: 'disabled', feedback: 'inactive', message: '' });
    }

    shutdown() { this.disposed = true; return this.close(); }
}

module.exports = { CalrecService };
