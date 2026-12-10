const robot = require('robotjs');
const { windowManager } = require("node-window-manager");
const appConfig = require("../services/appConfig.js");

// Function to focus a window by its title
function focusWindow(cue = appConfig.getActiveCue()) {
    if (!cue || !cue.keyTap?.key) throw new Error('Select a configured cue first.');

    if (cue.app.length < 1) {
        if (!appConfig.allowGlobals) throw new Error('Global keystrokes are disabled.');
        sendKeystroke(cue.keyTap);
        return;
    }
    
    const windows = windowManager.getWindows();
    const targetWindow = windows.find(win => win.getTitle().includes(cue.app));
    if (targetWindow) {
        targetWindow.bringToTop();
        sendKeystroke(cue.keyTap);
        //targetWindow.minimize(); 
    } else throw new Error(`Application window not found: ${cue.app}`);

    return;
}

// Function to send keystrokes
function sendKeystroke(keys) {
    const filteredModifiers = keys.modifiers.filter(modifier => modifier);
    
    if (filteredModifiers.length === 0) {
        robot.keyTap(keys.key);
    } else if (filteredModifiers.length === 1) {
        robot.keyTap(keys.key, filteredModifiers[0]);
    } else {
        robot.keyTap(keys.key, filteredModifiers);
    }
}

// This function is preparation for returning valid process names of the system to user, and avoid user app name confusions.
function getAvailableWindows(){
    const windows = windowManager.getWindows();
    const titles = windows.map(win => win.getTitle()).filter(title => title && title.trim() !== '' && title !== 'Default IME'); 
    console.log(titles);
}

function focusWindowHTTP(gpi1) {
    const appName = gpi1.app;

    if (appName.length < 1) {
        sendKeystroke(gpi1.keyTap);
        return;
    }

    const windows = windowManager.getWindows();
    const targetWindow = windows.find(win => win.getTitle().includes(appName));
    if (targetWindow) {
        targetWindow.bringToTop();
        targetWindow.maximize();
        sendKeystroke(gpi1.keyTap);
    }

    return;
}

module.exports = {
    focusWindow,
    sendKeystroke,
    focusWindowHTTP,
    getAvailableWindows
};
