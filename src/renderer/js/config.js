const { ipcRenderer } = require('electron');
const { showNotification } = require('./notifications.js');
const { shortcutParts, formatShortcut } = require('../../services/shortcuts');
const { attachShortcutRecorder } = require('./shortcutRecorder');
const cueRecorder = attachShortcutRecorder(document.getElementById('key'), message => showNotification(message, true));
const stopRecorder = attachShortcutRecorder(document.getElementById('stop-key'), message => showNotification(message, true));
let savedConfig = null;

const DEFAULT_DISPLAY_SETTINGS = {
    cueLabelFontSize: "small",
    shortcutLabelFontSize: "small",
    selectedCueBackground: "#f59e0b",
    buttonFontFamily: "serif",
    buttonFontWeight: "400"
};

const DISPLAY_SIZE_VALUES = {
    cueLabelFontSize: {
        small: "20px",
        mid: "24px",
        big: "28px"
    },
    shortcutLabelFontSize: {
        small: "14px",
        mid: "16px",
        big: "18px"
    }
};

const BUTTON_FONT_FAMILIES = [
    "serif",
    "Calibri, Arial, sans-serif",
    "Arial, sans-serif",
    "'Segoe UI', Arial, sans-serif",
    "Tahoma, sans-serif",
    "Verdana, sans-serif",
    "Georgia, serif"
];

const BUTTON_FONT_WEIGHTS = ["400", "700"];
const BUTTON_FONT_WEIGHT_ALIASES = {
    "200": "400",
    "300": "400",
    "600": "700",
    "900": "700"
};


// ************** Onload config fetching and rendering ************** //

async function fetchAppConfig(renderOnlyConfig = false) {
    
    try {
    
    // Get config as {cues{}, number: serialPort, boolean: allowGlobals}
    const config = await ipcRenderer.invoke('getConfig');
    savedConfig = config;
    const displaySettings = normalizeDisplaySettings(config);

    const serialSelect = document.getElementById('serial-port');
    if (config.serialPort && ![...serialSelect.options].some(option => option.value === config.serialPort)) {
        serialSelect.add(new Option(config.serialPort, config.serialPort));
    }
    serialSelect.value = config.serialPort;
    document.getElementById('allow-globals').checked = config.allowGlobals;
    const calrec = config.calrec || {};
    document.getElementById('mode-usb').checked = config.mode !== 'calrec';
    document.getElementById('mode-calrec').checked = config.mode === 'calrec';
    document.getElementById('shared-app-enabled').checked = config.sharedApplication?.enabled === true;
    document.getElementById('shared-app').value = config.sharedApplication?.application || '';
    document.getElementById('calrec-host').value = calrec.host || '10.10.10.15';
    document.getElementById('calrec-port').value = calrec.port || 62001;
    document.getElementById('calrec-play-gpo').value = calrec.playGpo ?? '';
    document.getElementById('stop-on-close').checked = calrec.stopOnFaderClose === true;
    stopRecorder.set(calrec.stopShortcut);
    document.getElementById('stop-app').value = calrec.stopApplication || '';
    if (config.appVersion) document.getElementById('app-version').textContent = 'I/O Systems Keystroker ' + config.appVersion;
    renderDisplaySettings(displaySettings);
    applyDisplaySettings(displaySettings);
    applySavedVisibility();
    updateSettingsVisibility();
    
    if(renderOnlyConfig) return; // If we render only config values - return here.
    
    renderCues(config.cues);

    } catch (error) {
        console.error('Error fetching app config:', error);
    }
}

function normalizeDisplaySettings(config) {
    return {
        cueLabelFontSize: getValidSize(config.cueLabelFontSize, DEFAULT_DISPLAY_SETTINGS.cueLabelFontSize),
        shortcutLabelFontSize: getValidSize(config.shortcutLabelFontSize, DEFAULT_DISPLAY_SETTINGS.shortcutLabelFontSize),
        selectedCueBackground: getValidColor(config.selectedCueBackground, DEFAULT_DISPLAY_SETTINGS.selectedCueBackground),
        buttonFontFamily: getValidFontFamily(config.buttonFontFamily, DEFAULT_DISPLAY_SETTINGS.buttonFontFamily),
        buttonFontWeight: getValidFontWeight(config.buttonFontWeight, DEFAULT_DISPLAY_SETTINGS.buttonFontWeight)
    };
}

function getValidSize(value, fallback) {
    return DISPLAY_SIZE_VALUES.cueLabelFontSize[value] ? value : fallback;
}

function getValidColor(value, fallback) {
    return /^#[0-9a-f]{6}$/i.test(value || "") ? value : fallback;
}

function getValidFontFamily(value, fallback) {
    return BUTTON_FONT_FAMILIES.includes(value) ? value : fallback;
}

function getValidFontWeight(value, fallback) {
    const normalizedValue = BUTTON_FONT_WEIGHT_ALIASES[String(value)] || String(value);
    return BUTTON_FONT_WEIGHTS.includes(normalizedValue) ? normalizedValue : fallback;
}

function renderDisplaySettings(settings) {
    document.getElementById('cue-label-font-size').value = settings.cueLabelFontSize;
    document.getElementById('shortcut-label-font-size').value = settings.shortcutLabelFontSize;
    document.getElementById('selected-cue-background').value = settings.selectedCueBackground;
    document.getElementById('button-font-family').value = settings.buttonFontFamily;
    document.getElementById('button-font-weight').value = settings.buttonFontWeight;
    updateSelectedCueBackgroundValue(settings.selectedCueBackground);
    updateAppearancePreview(settings);
}

function applyDisplaySettings(settings) {
    document.documentElement.style.setProperty('--cue-label-font-size', DISPLAY_SIZE_VALUES.cueLabelFontSize[settings.cueLabelFontSize]);
    document.documentElement.style.setProperty('--shortcut-label-font-size', DISPLAY_SIZE_VALUES.shortcutLabelFontSize[settings.shortcutLabelFontSize]);
    document.documentElement.style.setProperty('--selected-cue-background', settings.selectedCueBackground);
    document.documentElement.style.setProperty('--button-font-family', settings.buttonFontFamily);
    document.documentElement.style.setProperty('--button-font-weight', settings.buttonFontWeight);
}

function updateSelectedCueBackgroundValue(color) {
    document.getElementById('selected-cue-background-value').textContent = color;
}

function getDisplaySettingsFromControls() {
    return normalizeDisplaySettings({
        cueLabelFontSize: document.getElementById('cue-label-font-size').value,
        shortcutLabelFontSize: document.getElementById('shortcut-label-font-size').value,
        selectedCueBackground: document.getElementById('selected-cue-background').value,
        buttonFontFamily: document.getElementById('button-font-family').value,
        buttonFontWeight: document.getElementById('button-font-weight').value
    });
}

function updateAppearancePreview(settings = getDisplaySettingsFromControls()) {
    const previewButton = document.getElementById('appearance-preview-button');
    if (!previewButton) return;

    previewButton.style.setProperty('--cue-label-font-size', DISPLAY_SIZE_VALUES.cueLabelFontSize[settings.cueLabelFontSize]);
    previewButton.style.setProperty('--shortcut-label-font-size', DISPLAY_SIZE_VALUES.shortcutLabelFontSize[settings.shortcutLabelFontSize]);
    previewButton.style.setProperty('--selected-cue-background', settings.selectedCueBackground);
    previewButton.style.setProperty('--button-font-family', settings.buttonFontFamily);
    previewButton.style.setProperty('--button-font-weight', settings.buttonFontWeight);
}

function renderCues(cues) {
    if (savedConfig) savedConfig.cues = cues;
    for (let i = 1; i <= 9; i++) {
        const cue = cues[`cue${i}`]; // Fetch cue by number
        const button = document.querySelector(`button[data-cue="${i}"]`);

        renderCueButton(
            button,
            cue?.name || `Button ${i}`,
            cue?.keyTap?.key || "",
            cue?.keyTap?.modifiers || [],
            Boolean(cue?.active),
            cue
        );
    }
}

function renderCueButton(button, name, key, modifiers, isActive, cue = {}) {
    const labelElement = document.createElement('span');
    labelElement.className = 'cue-label';
    labelElement.textContent = name;

    const modifierContainer = document.createElement('div');
    modifierContainer.className = 'modifier-container';

    const parts = shortcutParts({ key, modifiers });
    parts.forEach((part, index) => {
        const element = document.createElement('span');
        element.className = 'key-indicator' + (index < parts.length - 1 ? ' key-modifier' : '');
        element.textContent = part;
        modifierContainer.appendChild(element);
    });
    const signals = document.createElement('div');
    signals.className = 'cue-signals mixer-only';
    for (const [label, value] of [['Trigger', cue.calrecGpo], ['Feedback', cue.feedbackGpi]]) {
        const element = document.createElement('span');
        element.className = 'cue-signal';
        element.textContent = `${label}: ${value ?? '—'}`;
        element.title = label === 'Trigger' ? 'Assigned mixer GPO; selects this cue on activation.' : 'Assigned mixer GPI; held ON while this cue is selected.';
        signals.appendChild(element);
    }
    button.replaceChildren(labelElement, modifierContainer, signals);
    button.title = `${name}\n${formatShortcut({ key, modifiers })}`;
    button.classList.toggle('is-active-cue', isActive);
}

// **************************** Cue editing / saving **************************** //


async function showCueConfig(cueNumber) {
    const selectedCue = await fetchCue(cueNumber);

    // Check if the selectedCue object has the expected structure
    if (selectedCue) {
        document.getElementById('cue-config-header').textContent = `Settings for cue-${cueNumber}`;
        // Set the cue name
        document.getElementById('name').value = selectedCue.name || '';

        // Set the application name
        document.getElementById('app').value = selectedCue.app || '';

        // Set the key to send
        cueRecorder.set(selectedCue.keyTap);
        document.getElementById('cue-calrec-gpo').value = selectedCue.calrecGpo ?? '';
        document.getElementById('cue-feedback-gpi').value = selectedCue.feedbackGpi ?? '';

        applySavedVisibility();
    }

    // Show the config page (if hidden)
    document.getElementById('cue-config-container').classList.remove('hidden');
}

async function fetchCue(number) {
    try {
        const cue = await ipcRenderer.invoke('getCueByNumber', number);
        return cue;
    } catch (error) {
        console.error('Error fetching cue:', error);
    }
}

async function saveCueConfig() {
    const cueNumber = document.getElementById('cue-config-header').textContent.slice(-1);
    const name = document.getElementById('name').value;
    const app = document.getElementById('app').value;
    const keyTap = cueRecorder.get();
    const allowGlobals = savedConfig?.allowGlobals;

    // Config validation
    if (name.trim() === "" || !keyTap) {
        showNotification("Complete all fields first", true);
        return;
    }
    // Config App name validation
    if (!allowGlobals && !savedConfig?.sharedApplication?.enabled && app.trim() === "" ) {
        showNotification("Globals keystrokes disabled. Enter app name to focus", true);
        return;
    }


    const cue = {
        app,
        name,
        calrecGpo: document.getElementById('cue-calrec-gpo').value ? Number(document.getElementById('cue-calrec-gpo').value) : null,
        feedbackGpi: document.getElementById('cue-feedback-gpi').value ? Number(document.getElementById('cue-feedback-gpi').value) : null,
        keyTap
    };
    try {
        await ipcRenderer.invoke('modifyCue',cue,cueNumber);
        showNotification(`Config for ${name} updated `);
    } catch (error) {
        showNotification(error.message || `Failed updating ${name}`, true);
        console.error(error);
        return;
    }

    await fetchAppConfig();
    
    // Hide the config page
    document.getElementById('cue-config-container').classList.add('hidden');
}

// ************** Selecting active cue button ************** //

async function setActiveCue(number) {
    try {
        const selection = await ipcRenderer.invoke('setCueToActive', number);
        if (selection?.cues) renderCues(selection.cues);
    } catch (error) {
        showNotification(`Failed to set cue`, true);
    }

}

// **************************** Application settings page **************************** //

async function showAppConfig(){
    const renderOnlyConfig = true;
    await fetchAppConfig(renderOnlyConfig);
    document.getElementById("app-main-div").classList.add('d-none');  
    document.getElementById('app-config-div').classList.remove('d-none');  
}

function closeAppConfig(){
    document.getElementById("app-main-div").classList.remove('d-none');  
    document.getElementById("app-config-div").classList.add('d-none');   
}

async function setAppConfig(){
    const config = {
        serialPort: document.getElementById('serial-port').value,
        allowGlobals: document.getElementById('allow-globals').checked,
        mode: document.getElementById('mode-calrec').checked ? 'calrec' : 'usb',
        sharedApplication: { enabled: document.getElementById('shared-app-enabled').checked,
            application: document.getElementById('shared-app').value.trim() },
        cueLabelFontSize: document.getElementById('cue-label-font-size').value,
        shortcutLabelFontSize: document.getElementById('shortcut-label-font-size').value,
        selectedCueBackground: document.getElementById('selected-cue-background').value,
        buttonFontFamily: document.getElementById('button-font-family').value,
        buttonFontWeight: document.getElementById('button-font-weight').value,
        calrec: {
            host: document.getElementById('calrec-host').value.trim(),
            port: Number(document.getElementById('calrec-port').value),
            playGpo: document.getElementById('calrec-play-gpo').value ? Number(document.getElementById('calrec-play-gpo').value) : null,
            stopOnFaderClose: document.getElementById('stop-on-close').checked,
            stopShortcut: stopRecorder.get(),
            stopApplication: document.getElementById('stop-app').value.trim()
        }
    }
    const displaySettings = normalizeDisplaySettings(config);

    try {
        await ipcRenderer.invoke('setConfig', config);
        await fetchAppConfig();
        renderDisplaySettings(displaySettings);
        applyDisplaySettings(displaySettings);
        showNotification(`Application settings updated`);
        closeAppConfig();
    } catch (error) {
        showNotification(error.message || 'Failed to update app settings', true);
    }

}

async function downloadControllerDriver() {
    try {
        const result = await ipcRenderer.invoke('downloadControllerDriver');
        if (result?.canceled) return;

        showNotification(`Driver package saved`);
    } catch (error) {
        showNotification(`Failed to save driver package`, true);
        console.error(error);
    }
}

document.getElementById('selected-cue-background').addEventListener('input', (event) => {
    updateSelectedCueBackgroundValue(event.target.value);
    updateAppearancePreview();
});
document.querySelectorAll('.appearance-control').forEach(control => {
    control.addEventListener('change', () => updateAppearancePreview());
    control.addEventListener('input', () => updateAppearancePreview());
});
document.getElementById('download-controller-driver').addEventListener('click', downloadControllerDriver);

document.querySelectorAll('.calrec-mapping').forEach(select => {
    select.add(new Option('None', ''));
    for (let i = 1; i <= 20; i++) select.add(new Option(String(i), String(i)));
});

function renderCalrecStatus(status) {
    const labels = { disabled: 'Disabled', connecting: 'Connecting', synchronizing: 'Reading states',
        connected: 'Connected', reconnecting: 'Reconnecting' };
    let text = labels[status.connection] || status.connection;
    let state = status.connection === 'connected' ? 'connected' : status.connection === 'disabled' ? 'disabled' : 'pending';
    if (status.connection === 'connected' && status.feedback === 'warning') { text += ' · Feedback warning'; state = 'warning'; }
    else if (status.connection === 'connected' && status.feedback === 'pending') { text += ' · Feedback pending'; state = 'pending'; }
    else if (status.connection === 'connected' && status.feedback === 'synced') text += ' · Feedback synced';
    const detail = document.getElementById('calrec-status');
    detail.textContent = `${text}${status.connection !== 'disabled' ? ` — ${status.host}:${status.port}` : ''}${status.message ? `. ${status.message}` : ''}`;
    detail.dataset.state = state;
}

function renderCommunicationStatus(status) {
    const indicator = document.getElementById('communication-led');
    document.getElementById('communication-label').textContent = status.label;
    document.getElementById('communication-dot').dataset.color = status.color;
    indicator.dataset.mode = status.mode;
    const description = `${status.label}: ${status.connection}${status.feedback ? `; feedback ${status.feedback}` : ''}${status.message ? `. ${status.message}` : ''}`;
    indicator.title = description;
    indicator.setAttribute('aria-label', description);
}

function applySavedVisibility() {
    if (!savedConfig) return;
    document.documentElement.dataset.mode = savedConfig.mode;
    const hideApplication = savedConfig.allowGlobals || savedConfig.sharedApplication?.enabled;
    document.getElementById('cue-application-field').hidden = Boolean(hideApplication);
    const editor = document.getElementById('cue-config-container');
    editor.classList.toggle('no-application', Boolean(hideApplication));
    editor.classList.toggle('usb-mode', savedConfig.mode !== 'calrec');
}

function updateSettingsVisibility() {
    const globals = document.getElementById('allow-globals').checked;
    const shared = document.getElementById('shared-app-enabled').checked;
    document.getElementById('shared-app-enabled').disabled = globals;
    document.getElementById('shared-app').disabled = globals || !shared;
    document.getElementById('stop-application-field').hidden = globals || shared;
    document.getElementById('stop-controls').hidden = !document.getElementById('stop-on-close').checked;
    const calrec = document.getElementById('mode-calrec').checked;
    document.getElementById('usb-settings').hidden = calrec;
    document.getElementById('usb-driver-settings').hidden = calrec;
    document.getElementById('calrec-settings').hidden = !calrec;
}
for (const id of ['allow-globals', 'shared-app-enabled', 'mode-usb', 'mode-calrec', 'stop-on-close']) {
    document.getElementById(id).addEventListener('change', updateSettingsVisibility);
}
document.querySelectorAll('label[title][for]').forEach(label => {
    document.getElementById(label.htmlFor)?.setAttribute('aria-description', label.title);
});
document.querySelectorAll('form').forEach(form => form.addEventListener('submit', event => event.preventDefault()));


module.exports = { 
    fetchAppConfig, 
    saveCueConfig , 
    showCueConfig, 
    setActiveCue,
    showAppConfig,
    closeAppConfig,
    setAppConfig,
    downloadControllerDriver,
    renderCues,
    renderCalrecStatus,
    renderCommunicationStatus
};
