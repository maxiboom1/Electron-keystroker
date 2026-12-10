'use strict';

const fs = require('fs');
const { isIPv4 } = require('net');
const { normalizeShortcut } = require('./shortcuts');
const { BUTTON_COUNT, GPIO_COUNT, collectionFor, buttonNumber, validateBank } = require('./buttonLayout');
const CALREC_DEFAULTS = { host: '10.10.10.15', port: 62001, playGpo: null,
    stopOnFaderClose: false, stopShortcut: null, stopApplication: '' };

function mapping(value, label) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > GPIO_COUNT) throw new Error(`${label} must be None or 1–80.`);
    return number;
}

function validateMappings(cues, shotboxes, calrec) {
    const gpos = new Map(), gpis = new Map();
    for (const [kind, buttons] of [['Cue', cues], ['Shotbox', shotboxes]]) {
        for (const [index, button] of Object.values(buttons).entries()) {
            const owner = `${kind} ${index + 1}`;
            if (button.calrecGpo !== null) {
                if (gpos.has(button.calrecGpo)) throw new Error(`GPO ${button.calrecGpo} is already assigned to ${gpos.get(button.calrecGpo)}.`);
                if (button.calrecGpo === calrec.playGpo) throw new Error(`GPO ${button.calrecGpo} is reserved for Play.`);
                gpos.set(button.calrecGpo, owner);
            }
            if (button.feedbackGpi !== null) {
                if (gpis.has(button.feedbackGpi)) throw new Error(`Feedback GPI ${button.feedbackGpi} is already assigned to ${gpis.get(button.feedbackGpi)}.`);
                gpis.set(button.feedbackGpi, owner);
            }
        }
    }
}

class AppConfig {
    constructor() {
        this.configFilePath = '';
        this._serialPort = 'COM3';
        this.allowGlobals = false;
        this.mode = 'usb';
        this.sharedApplication = { enabled: false, application: '' };
        this.followExternalTriggers = false;
        this.activeBank = { kind: 'cue', bank: 1 };
        this.calrec = { ...CALREC_DEFAULTS };
        for (const kind of ['cue', 'shotbox']) {
            this[collectionFor(kind)] = Object.fromEntries(Array.from({ length: BUTTON_COUNT }, (_, i) =>
                [`${kind}${i + 1}`, this._createButton(kind, i + 1)]));
        }
    }

    _createButton(kind, number) {
        return { active: false, app: '', name: `${kind === 'cue' ? 'Cue' : 'Shotbox'} ${number}`,
            calrecGpo: null, feedbackGpi: null, keyTap: null };
    }

    getConfig() {
        return { schemaVersion: 1, cues: this.cues, shotboxes: this.shotboxes,
            serialPort: this._serialPort, allowGlobals: this.allowGlobals, mode: this.mode,
            sharedApplication: { ...this.sharedApplication }, followExternalTriggers: this.followExternalTriggers,
            activeBank: { ...this.activeBank }, calrec: { ...this.calrec } };
    }

    getButton(kind, number) { return this[collectionFor(kind)][`${kind}${buttonNumber(number)}`]; }
    getCueByNumber(number) { return this.getButton('cue', number); }
    getShotboxByNumber(number) { return this.getButton('shotbox', number); }
    getActiveButton(kind) { return Object.values(this[collectionFor(kind)]).find(button => button.active) || null; }
    getActiveCue() { return this.getActiveButton('cue'); }
    getActiveNumber(kind) {
        const index = Object.values(this[collectionFor(kind)]).findIndex(button => button.active);
        return index < 0 ? null : index + 1;
    }

    effectiveApplication(application) {
        return this.allowGlobals ? '' : this.sharedApplication.enabled ? this.sharedApplication.application : String(application || '').trim();
    }

    setActiveButton(kind, number) {
        number = buttonNumber(number);
        if (this.getButton(kind, number).active) return false;
        const collection = collectionFor(kind), previous = this[collection];
        this[collection] = Object.fromEntries(Object.entries(previous).map(([key, button]) =>
            [key, { ...button, active: key === `${kind}${number}` }]));
        try { this.saveToFile(); } catch (error) { this[collection] = previous; throw error; }
        return true;
    }
    setCueToActive(number) { return this.setActiveButton('cue', number); }

    setActiveBank(value) {
        const next = validateBank(value), previous = this.activeBank;
        if (next.kind === previous.kind && next.bank === previous.bank) return false;
        this.activeBank = next;
        try { this.saveToFile(); } catch (error) { this.activeBank = previous; throw error; }
        return true;
    }

    modifyButton(kind, button, number) {
        number = buttonNumber(number);
        const collection = collectionFor(kind), previous = this[collection], old = this.getButton(kind, number);
        const edited = { ...old, name: String(button.name || '').trim(), app: String(button.app || '').trim(),
            keyTap: normalizeShortcut(button.keyTap),
            calrecGpo: mapping(button.calrecGpo === undefined ? old.calrecGpo : button.calrecGpo, 'Trigger GPO'),
            feedbackGpi: mapping(button.feedbackGpi === undefined ? old.feedbackGpi : button.feedbackGpi, 'Feedback GPI') };
        if (!edited.name || !edited.keyTap.key) throw new Error('Button label and key are required.');
        if (!this.allowGlobals && !this.effectiveApplication(edited.app)) throw new Error('Enter an application name or enable global shortcuts.');
        const next = { ...previous, [`${kind}${number}`]: edited };
        validateMappings(kind === 'cue' ? next : this.cues, kind === 'shotbox' ? next : this.shotboxes, this.calrec);
        this[collection] = next;
        try { this.saveToFile(); } catch (error) { this[collection] = previous; throw error; }
    }
    modifyCue(cue, number) { this.modifyButton('cue', cue, number); }
    modifyShotbox(shotbox, number) { this.modifyButton('shotbox', shotbox, number); }
    getSerialPort() { return this._serialPort; }

    setConfig(config, { persist = true } = {}) {
        const serialPort = String(config.serialPort ?? this._serialPort).trim();
        if (!serialPort) throw new Error('Choose a USB serial port.');
        const calrec = { ...this.calrec, ...(config.calrec || {}) };
        const mode = config.mode ?? (Object.hasOwn(config.calrec || {}, 'enabled') ? (config.calrec.enabled ? 'calrec' : 'usb') : this.mode);
        if (!['usb', 'calrec'].includes(mode)) throw new Error('Choose USB GPIO Box or Calrec Ember+ mode.');
        delete calrec.enabled;
        const allowGlobals = config.allowGlobals === undefined ? this.allowGlobals : config.allowGlobals === true;
        const followExternalTriggers = config.followExternalTriggers === undefined ? this.followExternalTriggers : config.followExternalTriggers === true;
        const sharedApplication = { ...this.sharedApplication, ...(config.sharedApplication || {}) };
        sharedApplication.enabled = sharedApplication.enabled === true;
        sharedApplication.application = String(sharedApplication.application || '').trim();
        if (!allowGlobals && sharedApplication.enabled && !sharedApplication.application) throw new Error('Enter the shared application name.');
        calrec.host = String(calrec.host).trim();
        calrec.port = Number(calrec.port);
        calrec.playGpo = mapping(calrec.playGpo, 'Play GPO');
        calrec.stopOnFaderClose = calrec.stopOnFaderClose === true;
        calrec.stopShortcut = normalizeShortcut(calrec.stopShortcut, { allowEmpty: true });
        calrec.stopApplication = String(calrec.stopApplication || '').trim();
        if (calrec.stopOnFaderClose) {
            if (calrec.playGpo === null) throw new Error('Assign a Play Trigger before enabling Stop on fader close.');
            if (!calrec.stopShortcut) throw new Error('Record the Stop shortcut.');
            if (!allowGlobals && !(sharedApplication.enabled ? sharedApplication.application : calrec.stopApplication)) throw new Error('Enter the Stop application name.');
        }
        if (!isIPv4(calrec.host)) throw new Error('Enter a valid Calrec IPv4 address.');
        if (!Number.isInteger(calrec.port) || calrec.port < 1 || calrec.port > 65535) throw new Error('Calrec port must be 1–65535.');
        validateMappings(this.cues, this.shotboxes, calrec);
        const previous = this.getConfig();
        const apply = values => {
            this._serialPort = values.serialPort;
            this.allowGlobals = values.allowGlobals;
            this.mode = values.mode;
            this.sharedApplication = values.sharedApplication;
            this.followExternalTriggers = values.followExternalTriggers;
            this.calrec = values.calrec;
        };
        apply({ serialPort, allowGlobals, mode, sharedApplication, followExternalTriggers, calrec });
        try { if (persist) this.saveToFile(); } catch (error) { apply(previous); throw error; }
    }

    setConfigFilePath(filePath) { this.configFilePath = filePath; this.loadFromFile(); }

    loadFromFile() {
        if (!fs.existsSync(this.configFilePath)) return;
        try {
            const saved = JSON.parse(fs.readFileSync(this.configFilePath, 'utf8'));
            // Parse into a candidate so a failed migration cannot partially overwrite live state.
            const candidate = new AppConfig();
            for (const kind of ['cue', 'shotbox']) {
                const collection = collectionFor(kind);
                let activeFound = false;
                for (let number = 1; number <= BUTTON_COUNT; number++) {
                    const button = saved[collection]?.[`${kind}${number}`];
                    if (!button) continue;
                    candidate[collection][`${kind}${number}`] = {
                        ...candidate._createButton(kind, number), name: String(button.name || `${kind === 'cue' ? 'Cue' : 'Shotbox'} ${number}`),
                        app: String(button.app || ''), keyTap: normalizeShortcut(button.keyTap, { allowEmpty: true }),
                        active: button.active === true && !activeFound,
                        calrecGpo: mapping(button.calrecGpo, 'Trigger GPO'), feedbackGpi: mapping(button.feedbackGpi, 'Feedback GPI') };
                    activeFound ||= candidate[collection][`${kind}${number}`].active;
                }
            }
            candidate.setConfig({ serialPort: saved.serialPort || saved._serialPort || candidate._serialPort,
                allowGlobals: saved.allowGlobals === true,
                mode: saved.mode ?? (saved.calrec?.enabled === true ? 'calrec' : 'usb'),
                sharedApplication: saved.sharedApplication || candidate.sharedApplication,
                followExternalTriggers: saved.followExternalTriggers === true,
                calrec: saved.calrec || {} }, { persist: false });
            candidate.activeBank = saved.activeBank ? validateBank(saved.activeBank) : candidate.activeBank;
            const configFilePath = this.configFilePath;
            Object.assign(this, candidate, { configFilePath });
        } catch (error) {
            this.calrec = { ...CALREC_DEFAULTS };
            this.mode = 'usb';
            console.error('Could not fully load configuration; Calrec remains disabled:', error.message);
        }
    }

    saveToFile() {
        if (!this.configFilePath) return;
        const temporary = `${this.configFilePath}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify(this.getConfig(), null, 2), 'utf8');
        fs.renameSync(temporary, this.configFilePath);
    }
}

module.exports = new AppConfig();
Object.defineProperty(module.exports, 'AppConfig', { value: AppConfig });
