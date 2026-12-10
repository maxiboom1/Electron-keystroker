'use strict';
const { ipcRenderer } = require('electron');
const { showNotification } = require('./notifications.js');
const { formatShortcut } = require('../../services/shortcuts');
const { BANK_COUNT, BUTTONS_PER_BANK, GPIO_COUNT, collectionFor, bankFor, validateBank } = require('../../services/buttonLayout');
const { attachShortcutRecorder } = require('./shortcutRecorder');
const byId = id => document.getElementById(id);
const cueRecorder = attachShortcutRecorder(byId('key'), message => showNotification(message, true));
const stopRecorder = attachShortcutRecorder(byId('stop-key'), message => showNotification(message, true));
let savedConfig = null;
let viewBank = { kind: 'cue', bank: 1 };
let pendingBank = null;
let editorIdentity = null;
let editorRequest = 0;
let settingsOpen = false;
let initialized = false;
let navigationRevision = 0;
let pendingState = null;

function installConfig(config) {
    if (pendingState && pendingState.stateRevision >= config.stateRevision) {
        config.cues = pendingState.cues;
        config.shotboxes = pendingState.shotboxes;
        config.stateRevision = pendingState.stateRevision;
    }
    pendingState = null;
    if (savedConfig && config.stateRevision < savedConfig.stateRevision) {
        config.cues = savedConfig.cues;
        config.shotboxes = savedConfig.shotboxes;
        config.stateRevision = savedConfig.stateRevision;
    }
    if (config.navigationRevision < navigationRevision) config.activeBank = pendingBank || viewBank;
    savedConfig = config;
}

function bankLabel(bank) { return `${bank.kind === 'cue' ? 'Cues' : 'Shotbox'} ${bank.bank}`; }
function formsOpen() { return settingsOpen || editorIdentity !== null; }

async function fetchAppConfig(renderOnlyConfig = false) {
    try {
        const config = await ipcRenderer.invoke('getConfig');
        installConfig(config);
        const serialSelect = byId('serial-port');
        if (![...serialSelect.options].some(option => option.value === config.serialPort)) serialSelect.add(new Option(config.serialPort, config.serialPort));
        serialSelect.value = config.serialPort;
        byId('allow-globals').checked = config.allowGlobals;
        byId('mode-usb').checked = config.mode !== 'calrec';
        byId('mode-calrec').checked = config.mode === 'calrec';
        byId('shared-app-enabled').checked = config.sharedApplication?.enabled === true;
        byId('shared-app').value = config.sharedApplication?.application || '';
        byId('follow-external-triggers').checked = config.followExternalTriggers === true;
        const calrec = config.calrec || {};
        byId('calrec-host').value = calrec.host || '10.10.10.15';
        byId('calrec-port').value = calrec.port || 62001;
        byId('calrec-play-gpo').value = calrec.playGpo ?? '';
        byId('stop-on-close').checked = calrec.stopOnFaderClose === true;
        stopRecorder.set(calrec.stopShortcut);
        byId('stop-app').value = calrec.stopApplication || '';
        if (config.appVersion) byId('app-version').textContent = 'I/O Systems Keystroker ' + config.appVersion;
        applySavedVisibility();
        updateSettingsVisibility();
        if (!initialized) { viewBank = validateBank(config.activeBank || viewBank); initialized = true; }
        if (!renderOnlyConfig) renderBank(viewBank);
        return config;
    } catch (error) { showNotification(`Could not load settings: ${error.message}`, true); return null; }
}

function renderTabs() {
    if (!savedConfig) return;
    for (const tab of byId('bank-tabs').children) {
        const kind = tab.dataset.kind, bank = Number(tab.dataset.bank);
        const selected = kind === viewBank.kind && bank === viewBank.bank;
        const first = (bank - 1) * BUTTONS_PER_BANK + 1;
        const buttons = savedConfig[collectionFor(kind)];
        const hasSelection = Array.from({ length: BUTTONS_PER_BANK }, (_, i) => buttons?.[`${kind}${first + i}`]).some(button => button?.active);
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        tab.disabled = formsOpen();
        tab.classList.toggle('has-selection', hasSelection);
        tab.title = `${bankLabel({ kind, bank })}${hasSelection ? kind === 'cue' ? ' · Selected cue' : ' · Last-triggered Shotbox' : ''}`;
    }
}

function renderBank(bank) {
    viewBank = validateBank(bank);
    const palette = byId('button-palette');
    const first = (viewBank.bank - 1) * BUTTONS_PER_BANK + 1;
    const buttons = savedConfig?.[collectionFor(viewBank.kind)] || {};
    const nodes = Array.from({ length: BUTTONS_PER_BANK }, (_, index) => {
        const number = first + index, cue = buttons[`${viewBank.kind}${number}`];
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn-square';
        button.dataset.kind = viewBank.kind;
        button.dataset.number = String(number);
        if (viewBank.kind === 'cue') button.dataset.cue = String(number);
        else button.dataset.shotbox = String(number);
        const primary = document.createElement('div');
        primary.className = 'cue-primary';
        const label = document.createElement('span');
        label.className = 'cue-label';
        label.textContent = cue?.name || `${viewBank.kind === 'cue' ? 'Cue' : 'Shotbox'} ${number}`;
        const shortcut = document.createElement('span');
        shortcut.className = 'key-indicator';
        shortcut.textContent = formatShortcut(cue?.keyTap) || 'Not configured';
        primary.append(label, shortcut);
        const details = document.createElement('div');
        details.className = 'mixer-details';
        const separator = document.createElement('div');
        separator.className = 'cue-separator';
        const signals = document.createElement('div');
        signals.className = 'cue-signals';
        for (const [text, field, cssClass] of [['Trigger from Mixer', 'calrecGpo', 'cue-trigger'], ['Feedback to Mixer', 'feedbackGpi', 'cue-feedback']]) {
            const line = document.createElement('span');
            line.className = `cue-signal ${cssClass}`;
            line.textContent = `${text}: ${cue?.[field] ?? '—'}`;
            signals.appendChild(line);
        }
        details.append(separator, signals);
        button.append(primary, details);
        button.classList.toggle('is-active-cue', cue?.active === true);
        button.setAttribute('aria-pressed', String(cue?.active === true));
        button.setAttribute('aria-label', `${bankLabel(viewBank)}, button ${index + 1}: ${label.textContent}. ${shortcut.textContent}. ${signals.textContent}`);
        button.title = `${label.textContent}\n${shortcut.textContent}\n${viewBank.kind === 'cue' ? 'Click to select' : 'Click to trigger immediately'}; right-click to edit`;
        return button;
    });
    palette.replaceChildren(...nodes);
    palette.setAttribute('aria-label', bankLabel(viewBank));
    palette.setAttribute('aria-labelledby', `bank-${viewBank.kind}-${viewBank.bank}`);
    renderTabs();
}

function renderState(state) {
    if (!savedConfig) {
        if (!pendingState || state.stateRevision >= pendingState.stateRevision) pendingState = state;
        return;
    }
    if (state.stateRevision < savedConfig.stateRevision) return;
    if (state.cues) savedConfig.cues = state.cues;
    if (state.shotboxes) savedConfig.shotboxes = state.shotboxes;
    if (state.stateRevision !== undefined) savedConfig.stateRevision = state.stateRevision;
    // Selection and status messages never repopulate configuration forms or move tabs.
    renderBank(viewBank);
}
function renderCues(cues) { renderState({ cues }); }

function receiveBankNavigation(bank) {
    if (bank.revision !== undefined && bank.revision < navigationRevision) return;
    if (bank.revision !== undefined) navigationRevision = bank.revision;
    const next = validateBank(bank);
    if (savedConfig) savedConfig.activeBank = next;
    if (formsOpen()) { pendingBank = next; return; }
    renderBank(next);
}

async function navigateBank(bank) {
    if (formsOpen()) return;
    try { receiveBankNavigation(await ipcRenderer.invoke('setActiveBank', validateBank(bank))); }
    catch (error) { showNotification(error.message, true); }
}

function returnToGrid() {
    renderTabs();
    if (!pendingBank) { renderBank(viewBank); return; }
    const destination = savedConfig?.followExternalTriggers ? pendingBank : viewBank;
    pendingBank = null;
    renderBank(destination);
    // Disabling following while a form was open cancels its deferred navigation.
    if (!savedConfig?.followExternalTriggers) {
        ipcRenderer.invoke('setActiveBank', destination).catch(error => showNotification(error.message, true));
    }
}

async function showButtonConfig(kind, number) {
    if (formsOpen()) return;
    const identity = { kind, number: Number(number) }, request = ++editorRequest;
    editorIdentity = identity;
    renderTabs();
    try {
        const button = await ipcRenderer.invoke(kind === 'cue' ? 'getCueByNumber' : 'getShotboxByNumber', identity.number);
        if (request !== editorRequest) return;
        const bank = bankFor(kind, number), position = (identity.number - 1) % BUTTONS_PER_BANK + 1;
        byId('cue-config-header').textContent = `${bankLabel(bank)} · Button ${position}`;
        byId('cue-config-container').dataset.kind = kind;
        byId('cue-config-container').dataset.number = String(identity.number);
        byId('name').value = button.name || '';
        byId('app').value = button.app || '';
        cueRecorder.set(button.keyTap);
        byId('cue-calrec-gpo').value = button.calrecGpo ?? '';
        byId('cue-feedback-gpi').value = button.feedbackGpi ?? '';
        byId('cue-calrec-help').textContent = kind === 'cue'
            ? 'Trigger selects this cue. Feedback stays ON while selected. Play uses the selected cue from any bank.'
            : 'Trigger fires this shortcut immediately. Feedback stays ON for the last-triggered Shotbox, independently of the selected Cue.';
        const triggerLabel = document.querySelector('label[for="cue-calrec-gpo"]');
        triggerLabel.title = `Incoming Ember+ mixer GPO. OFF to ON ${kind === 'cue' ? 'selects this cue' : 'fires this Shotbox once'}. Holding ON does not repeat.`;
        const feedbackLabel = document.querySelector('label[for="cue-feedback-gpi"]');
        feedbackLabel.title = `Outgoing Ember+ GPI. Held ON for the ${kind === 'cue' ? 'selected Cue' : 'last-triggered Shotbox'}. Configure its tally or button color in Calrec.`;
        for (const label of [triggerLabel, feedbackLabel]) byId(label.htmlFor).setAttribute('aria-description', label.title);
        applySavedVisibility();
        byId('button-palette').hidden = true;
        byId('cue-config-container').classList.remove('hidden');
        byId('name').focus();
    } catch (error) {
        editorIdentity = null;
        returnToGrid();
        showNotification(error.message, true);
    }
}
function showCueConfig(number) { return showButtonConfig('cue', number); }
function showShotboxConfig(number) { return showButtonConfig('shotbox', number); }

function closeCueConfig() {
    editorRequest++;
    editorIdentity = null;
    byId('cue-config-container').classList.add('hidden');
    byId('button-palette').hidden = false;
    returnToGrid();
}

async function saveCueConfig() {
    if (!editorIdentity) return;
    const identity = { ...editorIdentity };
    const button = { name: byId('name').value.trim(), app: byId('app').value.trim(), keyTap: cueRecorder.get(),
        calrecGpo: byId('cue-calrec-gpo').value ? Number(byId('cue-calrec-gpo').value) : null,
        feedbackGpi: byId('cue-feedback-gpi').value ? Number(byId('cue-feedback-gpi').value) : null };
    if (!button.name || !button.keyTap) { showNotification('Enter a label and record a shortcut first.', true); return; }
    if (!savedConfig.allowGlobals && !savedConfig.sharedApplication?.enabled && !button.app) {
        showNotification('Enter an application name or enable global shortcuts.', true); return;
    }
    try {
        await ipcRenderer.invoke(identity.kind === 'cue' ? 'modifyCue' : 'modifyShotbox', button, identity.number);
        const config = await ipcRenderer.invoke('getConfig');
        installConfig(config);
        applySavedVisibility();
        closeCueConfig();
        showNotification(`Settings for ${button.name} saved`);
    } catch (error) { showNotification(error.message, true); }
}

async function activateButton(kind, number) {
    if (formsOpen()) return;
    try {
        const result = await ipcRenderer.invoke(kind === 'cue' ? 'setCueToActive' : 'triggerShotbox', number);
        if (result?.cues) renderState(result);
    } catch (error) { showNotification(error.message, true); }
}
function setActiveCue(number) { return activateButton('cue', number); }

async function showAppConfig() {
    if (formsOpen()) { showNotification('Save or cancel the open settings first.', true); return; }
    settingsOpen = true;
    await fetchAppConfig(true);
    byId('app-main-div').classList.add('d-none');
    byId('app-config-div').classList.remove('d-none');
}

function closeAppConfig() {
    settingsOpen = false;
    byId('app-main-div').classList.remove('d-none');
    byId('app-config-div').classList.add('d-none');
    returnToGrid();
}

async function setAppConfig() {
    const config = { serialPort: byId('serial-port').value, allowGlobals: byId('allow-globals').checked,
        mode: byId('mode-calrec').checked ? 'calrec' : 'usb',
        sharedApplication: { enabled: byId('shared-app-enabled').checked, application: byId('shared-app').value.trim() },
        followExternalTriggers: byId('follow-external-triggers').checked,
        calrec: { host: byId('calrec-host').value.trim(), port: Number(byId('calrec-port').value),
            playGpo: byId('calrec-play-gpo').value ? Number(byId('calrec-play-gpo').value) : null,
            stopOnFaderClose: byId('stop-on-close').checked, stopShortcut: stopRecorder.get(), stopApplication: byId('stop-app').value.trim() } };
    try {
        await ipcRenderer.invoke('setConfig', config);
        await fetchAppConfig(true);
        closeAppConfig();
        showNotification('Application settings updated');
    } catch (error) { showNotification(error.message || 'Failed to update settings', true); }
}

async function downloadControllerDriver() {
    try {
        const result = await ipcRenderer.invoke('downloadControllerDriver');
        if (!result?.canceled) showNotification('Driver package saved');
    } catch (error) { showNotification(error.message, true); }
}

function renderCalrecStatus(status) {
    const labels = { disabled: 'Disabled', connecting: 'Connecting', synchronizing: 'Reading states', connected: 'Connected', reconnecting: 'Reconnecting' };
    let text = labels[status.connection] || status.connection;
    let state = status.connection === 'connected' ? 'connected' : status.connection === 'disabled' ? 'disabled' : 'pending';
    if (status.connection === 'connected') {
        text += ` · Feedback ${status.feedback}`;
        if (status.feedback === 'warning') state = 'warning';
        else if (status.feedback === 'pending') state = 'pending';
        if (status.feedbackGroups) text += ` (Cue: ${status.feedbackGroups.cues.state}; Shotbox: ${status.feedbackGroups.shotboxes.state})`;
    }
    const detail = byId('calrec-status');
    detail.textContent = `${text}${status.connection !== 'disabled' ? ` — ${status.host}:${status.port}` : ''}${status.message ? `. ${status.message}` : ''}`;
    detail.dataset.state = state;
}

function renderCommunicationStatus(status) {
    const indicator = byId('communication-led');
    byId('communication-label').textContent = status.label;
    byId('communication-dot').dataset.color = status.color;
    indicator.dataset.mode = status.mode;
    const description = `${status.label}: ${status.connection}${status.feedback ? `; feedback ${status.feedback}` : ''}${status.message ? `. ${status.message}` : ''}`;
    indicator.title = description;
    indicator.setAttribute('aria-label', description);
}

function applySavedVisibility() {
    if (!savedConfig) return;
    document.documentElement.dataset.mode = savedConfig.mode;
    const hideApplication = savedConfig.allowGlobals || savedConfig.sharedApplication?.enabled;
    byId('cue-application-field').hidden = Boolean(hideApplication);
    byId('cue-config-container').classList.toggle('no-application', Boolean(hideApplication));
    byId('cue-config-container').classList.toggle('usb-mode', savedConfig.mode !== 'calrec');
}

function updateSettingsVisibility() {
    const globals = byId('allow-globals').checked, shared = byId('shared-app-enabled').checked;
    byId('shared-app-enabled').disabled = globals;
    byId('shared-app').disabled = globals || !shared;
    byId('focus-disabled-note').hidden = !globals;
    byId('shared-app-enabled').title = globals ? 'Turn off Allow global shortcuts to use application focusing.' :
        'Restore and focus the same application before Cue, Shotbox and Stop shortcuts.';
    byId('stop-application-field').hidden = globals || shared;
    byId('stop-controls').hidden = !byId('stop-on-close').checked;
    const calrec = byId('mode-calrec').checked;
    byId('usb-settings').hidden = calrec;
    byId('usb-driver-settings').hidden = calrec;
    byId('calrec-settings').hidden = !calrec;
}

for (const kind of ['cue', 'shotbox']) for (let bank = 1; bank <= BANK_COUNT; bank++) {
    const tab = document.createElement('button');
    tab.type = 'button'; tab.className = 'bank-tab'; tab.id = `bank-${kind}-${bank}`;
    tab.dataset.kind = kind; tab.dataset.bank = String(bank); tab.textContent = bankLabel({ kind, bank });
    tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', 'button-palette');
    tab.addEventListener('click', () => navigateBank({ kind, bank }));
    byId('bank-tabs').appendChild(tab);
}
byId('bank-tabs').addEventListener('keydown', event => {
    const tabs = [...byId('bank-tabs').children], index = tabs.indexOf(event.target);
    if (index < 0 || formsOpen()) return;
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length :
        event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    tabs[next].focus();
    navigateBank({ kind: tabs[next].dataset.kind, bank: Number(tabs[next].dataset.bank) });
});
document.querySelectorAll('.calrec-mapping').forEach(select => {
    select.add(new Option('None', ''));
    for (let number = 1; number <= GPIO_COUNT; number++) select.add(new Option(String(number), String(number)));
});
byId('download-controller-driver').addEventListener('click', downloadControllerDriver);
for (const id of ['allow-globals', 'shared-app-enabled', 'mode-usb', 'mode-calrec', 'stop-on-close']) byId(id).addEventListener('change', updateSettingsVisibility);
document.querySelectorAll('label[title][for]').forEach(label => byId(label.htmlFor)?.setAttribute('aria-description', label.title));
document.querySelectorAll('form').forEach(form => form.addEventListener('submit', event => event.preventDefault()));

module.exports = { fetchAppConfig, saveCueConfig, showCueConfig, showShotboxConfig, showButtonConfig, closeCueConfig,
    activateButton, setActiveCue, showAppConfig, closeAppConfig, setAppConfig, downloadControllerDriver,
    renderState, renderCues, receiveBankNavigation, navigateBank, renderCalrecStatus, renderCommunicationStatus };
