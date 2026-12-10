'use strict';

const { EventEmitter } = require('events');

class CueController extends EventEmitter {
    constructor(config, calrec, execute) {
        super();
        this.config = config;
        this.calrec = calrec;
        this.execute = execute;
        this.settingsQueue = Promise.resolve();
        calrec.on('gpo-changes', changes => this.handleGpos(changes));
    }

    refreshFeedback() {
        const assigned = Object.values(this.config.cues).map(cue => cue.feedbackGpi).filter(n => n !== null);
        this.calrec.setFeedback(assigned, this.config.getActiveCue()?.feedbackGpi ?? null);
    }

    async start() {
        await this.calrec.configure(this.config.calrec);
        this.refreshFeedback();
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
        if (this.stopping) return false;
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

    handleGpos(changes) {
        if (!this.config.calrec.enabled) return;
        const rising = new Set(changes.filter(change => !change.initial && change.active).map(change => change.gpo));
        try {
            // Lowest cue number wins a simultaneous tie; packets are processed in receive order.
            for (let number = 1; number <= 9; number++) {
                if (rising.has(this.config.cues[`cue${number}`].calrecGpo)) { this.select(number, 'calrec'); break; }
            }
            if (rising.has(this.config.calrec.playGpo)) this.play('calrec');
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
            await this.calrec.configure(this.config.calrec);
            this.refreshFeedback();
        });
    }
}

module.exports = { CueController };
