'use strict';

const net = require('net');
const { EventEmitter } = require('events');
const { S101Codec, berDecode } = require('emberplus-connection');
const { INPUTS, OUTPUTS, directoryRequest, feedbackRequest, elements, MatrixState } = require('./calrecProtocol');
const { GPIO_COUNT } = require('./buttonLayout');
const GROUP_NAMES = ['cues', 'shotboxes'];
const freshGroups = () => Object.fromEntries(GROUP_NAMES.map(name => [name,
    { owned: new Set(), desired: null, revision: 0, retry: null, error: '' }]));
const sameSet = (a, b) => a.size === b.size && [...a].every(value => b.has(value));

class CalrecService extends EventEmitter {
    constructor(timing = {}) {
        super();
        this.timing = { connect: 5000, baseline: 5000, retry: 3000, heartbeat: 10000,
            heartbeatResponse: 5000, feedbackAck: 2000, feedbackRetry: 3000, cleanup: 1000,
            discoveryStep: 100, ...timing };
        this.config = { enabled: false, host: '10.10.10.15', port: 62001 };
        this.status = { connection: 'disabled', feedback: 'inactive', message: '' };
        this.groups = freshGroups();
        this.retired = new Set();
        this.retiredOwners = new Map();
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
        this.configureQueue = Promise.resolve();
    }

    getStatus() { return { ...this.status, host: this.config.host, port: this.config.port }; }
    get owned() { return new Set(GROUP_NAMES.flatMap(name => [...this.groups[name].owned])); }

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
            if (endpointChanged) { this.groups = freshGroups(); this.retired.clear(); this.retiredOwners.clear(); }
            this.config = next;
            this.emit('status', this.getStatus());
            if (next.enabled) { this.stopped = false; this.closing = false; this.connect(); }
        });
        this.configureQueue = task.catch(() => {});
        return task;
    }

    setFeedback(specification, selectedGpi) {
        // Preserve the original single-group API for protocol tools and existing callers.
        if (Array.isArray(specification)) specification = { cues: { gpis: specification, selectedGpi } };
        const owners = new Map();
        const next = Object.fromEntries(GROUP_NAMES.map(name => {
            const settings = specification[name] || { gpis: [], selectedGpi: null };
            const owned = new Set();
            for (const number of settings.gpis) {
                if (!Number.isInteger(number) || number < 1 || number > GPIO_COUNT) throw new Error('Feedback GPI must be 1–80.');
                if (owners.has(number - 1)) throw new Error('Feedback GPIs must be unique across both groups.');
                owners.set(number - 1, name);
                owned.add(number - 1);
            }
            const desired = settings.selectedGpi == null ? null : settings.selectedGpi - 1;
            if (desired !== null && !owned.has(desired)) throw new Error('Selected feedback GPI must belong to an assigned button.');
            return [name, { owned, desired }];
        }));
        for (const name of GROUP_NAMES) {
            const group = this.groups[name];
            let retired = false;
            for (const target of group.owned) if (owners.get(target) !== name) {
                this.retired.add(target);
                this.retiredOwners.set(target, name);
                retired = true;
            }
            if (retired || group.desired !== next[name].desired || !sameSet(group.owned, next[name].owned)) {
                group.revision++;
                this.cancel(group.retry);
                group.retry = null;
                group.error = '';
            }
            Object.assign(group, next[name]);
        }
        this.syncFeedback();
    }

    connect() {
        if (this.stopped || this.closing) return;
        const session = ++this.session;
        this.inputs = new MatrixState();
        this.outputs = new MatrixState();
        this.inputError = null;
        for (const group of Object.values(this.groups)) { group.error = ''; group.retry = null; }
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
        for (const group of Object.values(this.groups)) group.retry = null;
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
        if (!this.isOpen() || !this.outputs.ready || this.closing || this.stopped || this.feedbackTask) return;
        this.publishFeedback();
        if (!GROUP_NAMES.some(name => this.groupRunnable(name))) return;
        const session = this.session;
        const task = this.feedbackLoop(session).catch(error => this.emit('diagnostic', error.message)).finally(() => {
            if (this.feedbackTask === task) {
                this.feedbackTask = null;
                this.syncFeedback();
            }
        });
        this.feedbackTask = task;
    }

    groupRetired(name) { return [...this.retired].filter(target => this.retiredOwners.get(target) === name); }

    groupOff(name) {
        const group = this.groups[name];
        return [...new Set([...group.owned].filter(target => target !== group.desired).concat(this.groupRetired(name)))];
    }

    groupNeedsSync(name) {
        const group = this.groups[name];
        return this.groupRetired(name).length > 0 ||
            (group.owned.size > 0 && !!this.inputError) ||
            [...group.owned].some(target => this.inputs.states.get(target) !== (target === group.desired)) ||
            (group.desired !== null && this.retired.has(group.desired));
    }

    groupRunnable(name) {
        const group = this.groups[name];
        if (group.retry || !this.groupNeedsSync(name)) return false;
        // A transferred mapping must finish its former owner's OFF acknowledgement first.
        const blocked = group.desired !== null && this.retired.has(group.desired) && this.retiredOwners.get(group.desired) !== name;
        return !blocked || !!this.inputError || this.groupRetired(name).length > 0 ||
            this.groupOff(name).some(target => this.inputs.states.get(target) !== false);
    }

    publishFeedback() {
        const feedbackGroups = {};
        const warnings = [];
        let pending = false;
        for (const name of GROUP_NAMES) {
            const group = this.groups[name];
            const needsSync = this.groupNeedsSync(name);
            if (!needsSync) { this.cancel(group.retry); group.retry = null; group.error = ''; }
            const state = group.error ? 'warning' : needsSync ? 'pending' : group.owned.size ? 'synced' : 'inactive';
            feedbackGroups[name] = { state, message: group.error };
            if (group.error) warnings.push(`${name === 'cues' ? 'Cue' : 'Shotbox'} feedback: ${group.error}`);
            pending ||= state === 'pending';
        }
        const feedback = warnings.length ? 'warning' : pending ? 'pending' : this.owned.size ? 'synced' : 'inactive';
        this.setStatus({ feedback, feedbackGroups, message: warnings.join(' ') });
    }

    async feedbackLoop(session) {
        // One writer, two independent retry lanes. Failure in one lane cannot starve the other.
        for (const name of GROUP_NAMES) {
            if (session !== this.session || this.closing || !this.isOpen()) return;
            if (!this.groupRunnable(name)) continue;
            const group = this.groups[name], revision = group.revision;
            try {
                if (this.inputError) throw this.inputError;
                const off = this.groupOff(name).filter(target => this.inputs.states.get(target) !== false);
                if (off.length) await this.writeFeedback(off, false);
                if (session !== this.session || this.closing) return;
                for (const target of this.groupRetired(name)) if (this.inputs.states.get(target) === false) {
                    this.retired.delete(target);
                    this.retiredOwners.delete(target);
                }
                if (revision !== group.revision) continue;
                if (group.desired !== null && !this.retired.has(group.desired) && this.inputs.states.get(group.desired) !== true) {
                    await this.writeFeedback([group.desired], true);
                }
                group.error = '';
            } catch (error) {
                if (session !== this.session || this.closing || !this.isOpen()) return;
                if (revision !== group.revision) continue;
                group.error = error.message;
                group.retry = this.later(() => {
                    group.retry = null;
                    if (this.inputError) this.requestDirectory(INPUTS);
                    this.syncFeedback();
                }, this.timing.feedbackRetry);
            }
            this.publishFeedback();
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
