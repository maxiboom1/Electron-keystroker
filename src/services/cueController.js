'use strict';

const { EventEmitter } = require('events');
const { BUTTON_COUNT, bankFor, buttonNumber } = require('./buttonLayout');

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
        this.stateRevision = 0;
        this.navigationRevision = 0;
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
        const group = kind => ({ gpis: Object.values(this.config[kind === 'cue' ? 'cues' : 'shotboxes'])
            .map(button => button.feedbackGpi).filter(n => n !== null),
            selectedGpi: this.config.getActiveButton(kind)?.feedbackGpi ?? null });
        this.calrec.setFeedback({ cues: group('cue'), shotboxes: group('shotbox') });
    }

    snapshot(source) {
        return { cues: this.config.cues, shotboxes: this.config.shotboxes, activeBank: { ...this.config.activeBank },
            stateRevision: this.stateRevision, source };
    }

    publishSelection(source) { this.stateRevision++; this.emit('selection', this.snapshot(source)); }

    navigate(bank, source = 'mouse') {
        if (this.stopping) throw new Error('Keystroker is closing.');
        this.config.setActiveBank(bank);
        const navigation = { ...this.config.activeBank, source, revision: ++this.navigationRevision };
        this.emit('bank-navigation', navigation);
        return navigation;
    }

    activity(kind, number, source, action) {
        this.emit('button-activity', { kind, number: buttonNumber(number), source, action });
        if (this.config.followExternalTriggers && ['calrec', 'usb'].includes(source)) {
            try { this.navigate(bankFor(kind, number), source); }
            catch (error) { this.emit('diagnostic', `Could not save the displayed bank: ${error.message}`); }
        }
    }

    canAct(source) {
        return !this.stopping && !(source === 'usb' && this.config.mode !== 'usb') &&
            !(source === 'calrec' && this.config.mode !== 'calrec') &&
            !(this.switching && ['usb', 'calrec'].includes(source));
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
            this.publishSelection(source);
            this.refreshFeedback();
        }
        this.activity('cue', number, source, 'select');
        return this.snapshot(source);
    }

    play(source = 'calrec') {
        if (!this.canAct(source)) return false;
        const cue = this.config.getActiveCue();
        if (!cue) { this.emit('diagnostic', 'Play ignored: select a cue first.'); return false; }
        if (!cue.keyTap?.key) { this.emit('diagnostic', `Play ignored: ${cue.name} has no shortcut configured.`); return false; }
        this.activity('cue', this.config.getActiveNumber('cue'), source, 'play');
        try {
            this.execute(cue);
            this.emit('played', { source, name: cue.name });
            return true;
        } catch (error) {
            this.emit('diagnostic', `Could not play ${cue.name}: ${error.message}`);
            return false;
        }
    }

    triggerShotbox(number, source = 'mouse') {
        if (!this.canAct(source)) return false;
        const shotbox = this.config.getShotboxByNumber(number);
        if (!shotbox.keyTap?.key) {
            this.emit('diagnostic', `Shotbox ignored: ${shotbox.name} has no shortcut configured.`);
            return false;
        }
        // This is a last-requested tally, not confirmation that a clip is playing.
        if (this.config.setActiveButton('shotbox', number)) {
            this.publishSelection(source);
            this.refreshFeedback();
        }
        this.activity('shotbox', number, source, 'trigger');
        try {
            this.execute(shotbox);
            this.emit('played', { source, kind: 'shotbox', number: Number(number), name: shotbox.name });
            return true;
        } catch (error) {
            this.emit('diagnostic', `Could not trigger ${shotbox.name}: ${error.message}`);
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
            for (let number = 1; number <= BUTTON_COUNT; number++) {
                if (rising.has(this.config.cues[`cue${number}`].calrecGpo)) { this.select(number, 'calrec'); break; }
            }
            for (const edge of edges) {
                if (edge.gpo === this.config.calrec.playGpo) {
                    if (edge.active) this.play('calrec'); else this.stop();
                } else if (edge.active) {
                    const index = Object.values(this.config.shotboxes).findIndex(button => button.calrecGpo === edge.gpo);
                    if (index >= 0) {
                        try { this.triggerShotbox(index + 1, 'calrec'); }
                        catch (error) { this.emit('diagnostic', error.message); }
                    }
                }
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
            this.publishSelection('configuration');
            this.refreshFeedback();
        });
    }

    updateShotbox(shotbox, number) {
        return this.enqueueSettings(() => {
            this.config.modifyShotbox(shotbox, number);
            this.publishSelection('configuration');
            this.refreshFeedback();
        });
    }

    updateConfig(config) {
        return this.enqueueSettings(async () => {
            const previous = this.config.getConfig();
            this.config.setConfig(config);
            const current = this.config.getConfig();
            if (previous.mode !== current.mode || previous.serialPort !== current.serialPort ||
                previous.calrec.host !== current.calrec.host || previous.calrec.port !== current.calrec.port) {
                await this.applyCommunications();
            } else this.refreshFeedback();
            return this.config.getConfig();
        });
    }
}

module.exports = { CueController };
