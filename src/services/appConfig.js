'use strict';

const fs = require('fs');
const { isIPv4 } = require('net');
const { normalizeShortcut } = require('./shortcuts');
const CALREC_DEFAULTS = { host: '10.10.10.15', port: 62001, playGpo: null,
    stopOnFaderClose: false, stopShortcut: null, stopApplication: '' };
const DISPLAY_DEFAULTS = { selectedCueBackground: '#f59e0b', cueLabelFontSize: 16 };

function mapping(value, label) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > 20) throw new Error(`${label} must be None or 1–20.`);
    return number;
}

function validateMappings(cues, calrec) {
    const gpos = new Set();
    const gpis = new Set();
    for (const cue of Object.values(cues)) {
        if (cue.calrecGpo !== null) {
            if (gpos.has(cue.calrecGpo)) throw new Error(`GPO ${cue.calrecGpo} is already assigned to another cue.`);
            if (cue.calrecGpo === calrec.playGpo) throw new Error(`GPO ${cue.calrecGpo} is reserved for Play.`);
            gpos.add(cue.calrecGpo);
        }
        if (cue.feedbackGpi !== null) {
            if (gpis.has(cue.feedbackGpi)) throw new Error(`Feedback GPI ${cue.feedbackGpi} is already assigned to another cue.`);
            gpis.add(cue.feedbackGpi);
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
        Object.assign(this, DISPLAY_DEFAULTS);
        this.calrec = { ...CALREC_DEFAULTS };
        this.cues = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`cue${i + 1}`, this._createCueModel()]));
    }

    _createCueModel() {
        return { active: false, app: 'Some app', name: 'My custom name', calrecGpo: null, feedbackGpi: null,
            keyTap: { key: 'A', modifiers: ['alt', 'control'] } };
    }

    getConfig() {
        return { cues: this.cues, serialPort: this._serialPort, allowGlobals: this.allowGlobals,
            mode: this.mode, sharedApplication: { ...this.sharedApplication },
            ...Object.fromEntries(Object.keys(DISPLAY_DEFAULTS).map(key => [key, this[key]])), calrec: this.calrec };
    }

    getCueByNumber(number) {
        if (!Number.isInteger(Number(number)) || Number(number) < 1 || Number(number) > 9) throw new Error('Cue must be 1–9.');
        return this.cues[`cue${Number(number)}`];
    }

    getActiveCue() { return Object.values(this.cues).find(cue => cue.active) || null; }

    effectiveApplication(application) {
        return this.allowGlobals ? '' : this.sharedApplication.enabled ? this.sharedApplication.application : String(application || '').trim();
    }

    setCueToActive(number) {
        const selected = this.getCueByNumber(number);
        if (selected.active) return false;
        const previous = this.cues;
        this.cues = Object.fromEntries(Object.entries(previous).map(([key, cue]) => [key, { ...cue, active: key === `cue${Number(number)}` }]));
        try { this.saveToFile(); } catch (error) { this.cues = previous; throw error; }
        return true;
    }

    modifyCue(cue, number) {
        const previous = this.cues;
        const old = this.getCueByNumber(number);
        const edited = { ...old, name: String(cue.name || '').trim(), app: String(cue.app || '').trim(),
            keyTap: normalizeShortcut(cue.keyTap),
            calrecGpo: mapping(cue.calrecGpo === undefined ? old.calrecGpo : cue.calrecGpo, 'Cue GPO'),
            feedbackGpi: mapping(cue.feedbackGpi === undefined ? old.feedbackGpi : cue.feedbackGpi, 'Feedback GPI') };
        if (!edited.name || !edited.keyTap.key) throw new Error('Cue label and key are required.');
        if (!this.allowGlobals && !this.effectiveApplication(edited.app)) throw new Error('Enter an application name or enable global shortcuts.');
        const next = { ...previous, [`cue${Number(number)}`]: edited };
        validateMappings(next, this.calrec);
        this.cues = next;
        try { this.saveToFile(); } catch (error) { this.cues = previous; throw error; }
    }

    getSerialPort() { return this._serialPort; }

    setConfig(config, { persist = true } = {}) {
        const cueLabelFontSize = Number(config.cueLabelFontSize ?? this.cueLabelFontSize);
        if (!Number.isInteger(cueLabelFontSize) || cueLabelFontSize < 10 || cueLabelFontSize > 32) {
            throw new Error('Label text size must be a whole number from 10 to 32 px.');
        }
        const serialPort = String(config.serialPort ?? this._serialPort).trim();
        if (!serialPort) throw new Error('Choose a USB serial port.');
        const calrec = { ...this.calrec, ...(config.calrec || {}) };
        // Accept old callers/configuration during migration; mode is the persisted authority.
        const mode = config.mode ?? (Object.hasOwn(config.calrec || {}, 'enabled') ?
            (config.calrec.enabled ? 'calrec' : 'usb') : this.mode);
        if (!['usb', 'calrec'].includes(mode)) throw new Error('Choose USB GPIO Box or Calrec Ember+ mode.');
        delete calrec.enabled;
        const allowGlobals = config.allowGlobals === undefined ? this.allowGlobals : config.allowGlobals === true;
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
            if (!allowGlobals && !(sharedApplication.enabled ? sharedApplication.application : calrec.stopApplication)) {
                throw new Error('Enter the Stop application name.');
            }
        }
        if (!isIPv4(calrec.host)) throw new Error('Enter a valid Calrec IPv4 address.');
        if (!Number.isInteger(calrec.port) || calrec.port < 1 || calrec.port > 65535) throw new Error('Calrec port must be 1–65535.');
        validateMappings(this.cues, calrec);
        const previous = this.getConfig();
        const apply = values => {
            this._serialPort = values.serialPort;
            this.allowGlobals = values.allowGlobals === true;
            this.mode = values.mode;
            this.sharedApplication = values.sharedApplication;
            for (const key of Object.keys(DISPLAY_DEFAULTS)) this[key] = values[key] || DISPLAY_DEFAULTS[key];
            this.calrec = values.calrec;
        };
        apply({ ...previous, ...config, serialPort, allowGlobals, mode, sharedApplication, calrec, cueLabelFontSize });
        try { if (persist) this.saveToFile(); } catch (error) { apply(previous); throw error; }
    }

    setConfigFilePath(filePath) { this.configFilePath = filePath; this.loadFromFile(); }

    loadFromFile() {
        if (!fs.existsSync(this.configFilePath)) return;
        try {
            const saved = JSON.parse(fs.readFileSync(this.configFilePath, 'utf8'));
            this._serialPort = saved.serialPort || saved._serialPort || this._serialPort;
            this.allowGlobals = saved.allowGlobals === true;
            this.mode = saved.mode ?? (saved.calrec?.enabled === true ? 'calrec' : 'usb');
            if (!['usb', 'calrec'].includes(this.mode)) throw new Error('Invalid saved mode.');
            this.sharedApplication = { enabled: saved.sharedApplication?.enabled === true,
                application: String(saved.sharedApplication?.application || '').trim() };
            for (const key of Object.keys(DISPLAY_DEFAULTS)) this[key] = saved[key] || DISPLAY_DEFAULTS[key];
            const savedLabelSize = Number(saved.cueLabelFontSize);
            this.cueLabelFontSize = Number.isInteger(savedLabelSize) && savedLabelSize >= 10 && savedLabelSize <= 32 ?
                savedLabelSize : DISPLAY_DEFAULTS.cueLabelFontSize;
            let activeFound = false;
            for (let i = 1; i <= 9; i++) {
                const cue = saved.cues?.[`cue${i}`];
                if (!cue) continue;
                this.cues[`cue${i}`] = { ...this._createCueModel(), ...cue,
                    active: cue.active === true && !activeFound,
                    calrecGpo: mapping(cue.calrecGpo, 'Cue GPO'), feedbackGpi: mapping(cue.feedbackGpi, 'Feedback GPI') };
                activeFound ||= this.cues[`cue${i}`].active;
            }
            const candidate = { ...CALREC_DEFAULTS, ...(saved.calrec || {}) };
            candidate.playGpo = mapping(candidate.playGpo, 'Play GPO');
            candidate.port = Number(candidate.port);
            delete candidate.enabled;
            candidate.stopOnFaderClose = candidate.stopOnFaderClose === true;
            candidate.stopShortcut = normalizeShortcut(candidate.stopShortcut, { allowEmpty: true });
            candidate.stopApplication = String(candidate.stopApplication || '').trim();
            if (!isIPv4(candidate.host) || !Number.isInteger(candidate.port) || candidate.port < 1 || candidate.port > 65535) {
                throw new Error('Invalid saved Calrec endpoint.');
            }
            validateMappings(this.cues, candidate);
            this.calrec = candidate;
            this.setConfig({}, { persist: false });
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
