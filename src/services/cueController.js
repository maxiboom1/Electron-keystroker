'use strict';

const { EventEmitter } = require('events');

class CueController extends EventEmitter {
    constructor(config, calrec, execute, serial = null) {
        super();
        this.config = config;
        this.calrec = calrec;
        this.execute = execute;
        this.serial = serial;
        this.usbConnection = 'disconnected';
        this.calrecStatus = calrec.getStatus?.() || { connection: 'disabled', feedback: 'inactive' };
        this.gpoStates = new Map();
        this.settingsQueue = Promise.resolve();
        calrec.on('gpo-changes', changes => this.handleGpos(changes));
        calrec.on('status', status => {
            this.calrecStatus = status;
            if (status.connection !== 'connected') this.gpoStates.clear();
            this.emit('communication-status', this.getCommunicationStatus());
        });
        const usbState = connection => {
            this.usbConnection = connection;
            if (config.mode === 'usb') this.emit('communication-status', this.getCommunicationStatus());
        };
        serial?.on('connecting', () => usbState('connecting'));
        serial?.on('port-opened', () => usbState('connecting'));
        serial?.on('connected', () => usbState('connected'));
        serial?.on('disconnected', () => usbState('disconnected'));
        serial?.on('error', () => usbState('disconnected'));
    }

    refreshFeedback() {
        if (this.config.mode !== 'calrec') return;
        const assigned = Object.values(this.config.cues).map(cue => cue.feedbackGpi).filter(n => n !== null);
        this.calrec.setFeedback(assigned, this.config.getActiveCue()?.feedbackGpi ?? null);
    }

    async start() {
        await this.applyCommunications();
    }

    getCommunicationStatus() {
        const mode = this.config.mode;
        const status = mode === 'calrec' ? this.calrecStatus : { connection: this.usbConnection };
        const connection = this.switching ? 'connecting' : status.connection;
        return { ...status, mode, connection, label: mode === 'calrec' ? 'Calrec Mixer' : 'GPIO BOX',
            color: connection === 'connected' ? 'green' : ['connecting', 'synchronizing'].includes(connection) ? 'yellow' : 'red' };
    }

    async applyCommunications() {
        if (this.stopping) return;
        this.switching = true;
        this.gpoStates.clear();
        this.emit('communication-status', this.getCommunicationStatus());
        try {
            if (this.config.mode === 'calrec') {
                if (this.appliedMode !== 'calrec') this.serial?.closeConnection();
                this.usbConnection = 'disconnected';
                await this.calrec.configure({ ...this.config.calrec, enabled: true });
                if (this.stopping) return;
                this.refreshFeedback();
            } else {
                await this.calrec.configure({ ...this.config.calrec, enabled: false });
                if (this.stopping) return;
                if (this.appliedMode !== 'usb' || this.appliedPort !== this.config.getSerialPort()) {
                    if (this.appliedMode === 'usb') this.serial?.closeConnection();
                    this.usbConnection = 'connecting';
                    this.serial?.connect(this.config.getSerialPort());
                }
            }
            this.appliedMode = this.config.mode;
            this.appliedPort = this.config.getSerialPort();
        } finally {
            this.switching = false;
            this.emit('communication-status', this.getCommunicationStatus());
        }
    }

    select(number, source = 'mouse') {
        if (this.stopping) throw new Error('Keystroker is closing.');
        const changed = this.config.setCueToActive(number);
        if (changed) {
            this.emit('selection', { cues: this.config.cues, source });
            this.refreshFeedback();
        }
        return { cues: this.config.cues };
    }

    play(source = 'calrec') {
        if (this.stopping || this.switching || (source === 'usb' && this.config.mode !== 'usb') ||
            (source === 'calrec' && this.config.mode !== 'calrec')) return false;
        const cue = this.config.getActiveCue();
        if (!cue) { this.emit('diagnostic', 'Play ignored: select a cue first.'); return false; }
        try {
            this.execute(cue);
            this.emit('played', { source, name: cue.name });
            return true;
        } catch (error) {
            this.emit('diagnostic', `Could not play ${cue.name}: ${error.message}`);
            return false;
        }
    }

    stop() {
        if (this.stopping || this.switching || this.config.mode !== 'calrec' || !this.config.calrec.stopOnFaderClose) return false;
        try {
            this.execute({ name: 'Stop', app: this.config.calrec.stopApplication, keyTap: this.config.calrec.stopShortcut });
            this.emit('stopped', { source: 'calrec' });
            return true;
        } catch (error) {
            this.emit('diagnostic', `Could not send Stop: ${error.message}`);
            return false;
        }
    }

    handleGpos(changes) {
        if (this.stopping || this.switching || this.config.mode !== 'calrec') return;
        const edges = [];
        for (const change of changes) {
            const previous = this.gpoStates.get(change.gpo);
            this.gpoStates.set(change.gpo, change.active);
            if (!change.initial && previous !== change.active) edges.push(change);
        }
        const rising = new Set(edges.filter(change => change.active).map(change => change.gpo));
        try {
            // Lowest cue number wins a simultaneous tie; packets are processed in receive order.
            for (let number = 1; number <= 9; number++) {
                if (rising.has(this.config.cues[`cue${number}`].calrecGpo)) { this.select(number, 'calrec'); break; }
            }
            for (const edge of edges) if (edge.gpo === this.config.calrec.playGpo) {
                if (edge.active) this.play('calrec'); else this.stop();
            }
        } catch (error) { this.emit('diagnostic', error.message); }
    }

    enqueueSettings(change) {
        const task = this.settingsQueue.then(() => {
            if (this.stopping) throw new Error('Keystroker is closing.');
            return change();
        });
        this.settingsQueue = task.catch(() => {});
        return task;
    }

    updateCue(cue, number) {
        return this.enqueueSettings(() => {
            this.config.modifyCue(cue, number);
            this.emit('selection', { cues: this.config.cues, source: 'configuration' });
            this.refreshFeedback();
        });
    }

    updateConfig(config) {
        return this.enqueueSettings(async () => {
            this.config.setConfig(config);
            await this.applyCommunications();
        });
    }
}

module.exports = { CueController };
