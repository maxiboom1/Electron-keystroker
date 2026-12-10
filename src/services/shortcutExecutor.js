'use strict';
const path = require('path');
const { normalizeShortcut } = require('./shortcuts');

function createShortcutExecutor(config, robot, windowManager) {
    return function execute(cue = config.getActiveCue()) {
        if (!cue?.keyTap?.key) throw new Error('Select a configured cue first.');
        const shortcut = normalizeShortcut(cue.keyTap);
        const application = config.effectiveApplication(cue.app);
        if (!config.allowGlobals) {
            if (!application) throw new Error('Enter an application name or enable global shortcuts.');
            const query = application.toLowerCase();
            const processName = path.win32.basename(query).replace(/\.exe$/i, '');
            const windows = windowManager.getWindows().filter(win => {
                try { return (!win.isVisible || win.isVisible()) && Boolean(win.getTitle()?.trim()); }
                catch { return false; }
            });
            const target = windows.find(win => path.win32.basename(win.path || '').replace(/\.exe$/i, '').toLowerCase() === processName)
                || windows.find(win => win.getTitle().toLowerCase().includes(query));
            if (!target) throw new Error(`Application window not found: ${application}`);
            // Windows places minimized windows outside the desktop. Avoid restoring
            // normal/maximized windows, which would otherwise change their size.
            const bounds = target.getBounds?.();
            if (bounds && bounds.x <= -30000 && bounds.y <= -30000) target.restore?.();
            target.bringToTop();
            if (typeof windowManager.getActiveWindow === 'function' && target.id !== undefined) {
                const active = windowManager.getActiveWindow();
                if (!active || active.id !== target.id) throw new Error(`Could not focus application window: ${application}`);
            }
        }
        robot.keyTap(shortcut.key, shortcut.modifiers);
    };
}
module.exports = { createShortcutExecutor };
