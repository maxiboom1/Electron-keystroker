const { ipcRenderer } = require('electron');
const { showNotification } = require('./notifications.js');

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
    const displaySettings = normalizeDisplaySettings(config);

    document.getElementById('serial-port').value = config.serialPort;
    document.getElementById('allow-globals').checked = config.allowGlobals;
    const calrec = config.calrec || {};
    document.getElementById('calrec-enabled').checked = calrec.enabled === true;
    document.getElementById('calrec-host').value = calrec.host || '10.10.10.15';
    document.getElementById('calrec-port').value = calrec.port || 62001;
    document.getElementById('calrec-play-gpo').value = calrec.playGpo ?? '';
    if (config.appVersion) document.getElementById('app-version').textContent = 'I/O Systems Keystroker ' + config.appVersion;
    renderDisplaySettings(displaySettings);
    applyDisplaySettings(displaySettings);
    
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
    for (let i = 1; i <= 9; i++) {
        const cue = cues[`cue${i}`]; // Fetch cue by number
        const button = document.querySelector(`button[data-cue="${i}"]`);

        renderCueButton(
            button,
            cue?.name || `Button ${i}`,
            cue?.keyTap?.key || "",
            cue?.keyTap?.modifiers || [],
            Boolean(cue?.active)
        );
    }
}

function renderCueButton(button, name, key, modifiers, isActive) {
    const labelElement = document.createElement('span');
    labelElement.className = 'cue-label';
    labelElement.textContent = name;

    const modifierContainer = document.createElement('div');
    modifierContainer.className = 'modifier-container';

    // Add key representation
    if (key) {
        const keyElement = document.createElement('span');
        keyElement.className = 'key-indicator';
        keyElement.textContent = key;
        modifierContainer.appendChild(keyElement);
    }

    // Add modifiers
    modifiers.forEach(mod => {
        if(mod){// Don't render empty modifiers
            const modifierElement = document.createElement('span');
            modifierElement.className = 'key-modifier key-indicator';
            modifierElement.textContent = mod;
            modifierContainer.appendChild(modifierElement);
        }
    });

    button.replaceChildren(labelElement, modifierContainer);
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
        document.getElementById('key').value = selectedCue.keyTap.key || '';
        document.getElementById('cue-calrec-gpo').value = selectedCue.calrecGpo ?? '';
        document.getElementById('cue-feedback-gpi').value = selectedCue.feedbackGpi ?? '';

        // Set the modifiers
        const mod1Select = document.getElementById('mod1');
        const mod2Select = document.getElementById('mod2');

        // Resetting the selects
        mod1Select.value = ''; // Resetting to 'None'
        mod2Select.value = ''; // Resetting to 'None'

        // Set Modifier-1 if it exists
        if (selectedCue.keyTap.modifiers.length > 0) {
            mod1Select.value = selectedCue.keyTap.modifiers[0];
        }

        // Set Modifier-2 if it exists
        if (selectedCue.keyTap.modifiers.length > 1) {
            mod2Select.value = selectedCue.keyTap.modifiers[1];
        }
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
    const key = document.getElementById('key').value;
    const mod1 = document.getElementById('mod1').value;
    const mod2 = document.getElementById('mod2').value;
    const allowGlobals = document.getElementById('allow-globals').checked;

    // Config validation
    if (name === "" || key === "" ) {
        showNotification("Complete all fields first", true);
        return;
    }
    // Config App name validation
    if (!allowGlobals && app === "" ) {
        showNotification("Globals keystrokes disabled. Enter app name to focus", true);
        return;
    }


    const cue = {
        app,
        name,
        calrecGpo: document.getElementById('cue-calrec-gpo').value ? Number(document.getElementById('cue-calrec-gpo').value) : null,
        feedbackGpi: document.getElementById('cue-feedback-gpi').value ? Number(document.getElementById('cue-feedback-gpi').value) : null,
        keyTap: {
            key,
            modifiers: [mod1,mod2]
        }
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

function showAppConfig(){
    const renderOnlyConfig = true;
    fetchAppConfig(renderOnlyConfig);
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
        cueLabelFontSize: document.getElementById('cue-label-font-size').value,
        shortcutLabelFontSize: document.getElementById('shortcut-label-font-size').value,
        selectedCueBackground: document.getElementById('selected-cue-background').value,
        buttonFontFamily: document.getElementById('button-font-family').value,
        buttonFontWeight: document.getElementById('button-font-weight').value,
        calrec: {
            enabled: document.getElementById('calrec-enabled').checked,
            host: document.getElementById('calrec-host').value.trim(),
            port: Number(document.getElementById('calrec-port').value),
            playGpo: document.getElementById('calrec-play-gpo').value ? Number(document.getElementById('calrec-play-gpo').value) : null
        }
    }
    const displaySettings = normalizeDisplaySettings(config);

    try {
        await ipcRenderer.invoke('setConfig', config);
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
    const footer = document.getElementById('calrec-led');
    footer.textContent = 'CALREC: ' + text;
    footer.dataset.state = state;
    footer.title = status.message || text;
    const detail = document.getElementById('calrec-status');
    detail.textContent = `${text}${status.connection !== 'disabled' ? ` — ${status.host}:${status.port}` : ''}${status.message ? `. ${status.message}` : ''}`;
    detail.dataset.state = state;
}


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
    renderCalrecStatus
};
