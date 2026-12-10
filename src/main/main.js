const { app, BrowserWindow, dialog } = require("electron");
const { ipcMain } = require("electron");
const fs = require('fs');
const path = require('path');
const appConfig = require("../services/appConfig.js");
const serialService = require("../services/serialService.js");
const createWindow = require('./windowManager');
const setupTray = require('./trayManager');
const { focusWindow } = require("./robotActions");
const expressApp = require('./server'); // Assuming the file is named server.js
const { CalrecService } = require('../services/calrecService');
const { CueController } = require('../services/cueController');
const calrecService = new CalrecService();
const cueController = new CueController(appConfig, calrecService, focusWindow);
const broadcast = (channel, data) => BrowserWindow.getAllWindows().forEach(window => {
    if (!window.isDestroyed()) window.webContents.send(channel, data);
});
cueController.on('selection', selection => broadcast('cue-selection', selection));
cueController.on('diagnostic', message => {
    console.warn(message);
    broadcast('cue-diagnostic', message);
});
calrecService.on('status', status => broadcast('calrec-status', status));
calrecService.on('diagnostic', message => console.warn(message));

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
    dialog.showErrorBox("Application Already Running", "Another instance of the application is already running.");
    app.quit();
    return;
}

app.whenReady().then(async () => {

    // Set userFolderPath in appConfig
    await appConfig.setConfigFilePath(path.join(app.getPath('userData'), 'config.json'));

    const win = createWindow();
    setupTray(win, () => cueController.play('tray'));
    serialService.connect(appConfig.getSerialPort());
    await cueController.start();
    //getAvailableWindows();
    expressApp();
});

let shutdownComplete = false;
let shuttingDown = false;
app.on('before-quit', event => {
    app.isQuitting = true;
    if (shutdownComplete) return;
    event.preventDefault();
    if (shuttingDown) return;
    shuttingDown = true;
    cueController.stopping = true;
    calrecService.shutdown().catch(error => console.warn(error.message)).finally(() => {
        serialService.closeConnection();
        shutdownComplete = true;
        app.quit();
    });
});

app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
        app.quit();
    }
});

serialService.on('port-opened', () => {
    console.log(`Event:port-opened`);

    BrowserWindow.getAllWindows().forEach(window => {
        window.webContents.send('update-led', 'yellow');
    });
});

serialService.on('connected', () => {
    console.log(`Event:connected`);
    BrowserWindow.getAllWindows().forEach(window => {
        window.webContents.send('update-led', 'green');
    });
});

serialService.on('data', (data) => {
    
    if (data === "tick") {
        console.log("tick");
        cueController.play('usb');
    } else if(data === "ack"){
        console.log(`Received ack from GPIO Box`);
    } else {
        console.error("Unexpected serial data received:", data);
    }
});

serialService.on('disconnected', () => {
    console.log(`Event:disconnected`);
    BrowserWindow.getAllWindows().forEach(window => {
        window.webContents.send('update-led', 'red');
    });
});

serialService.on('error', (error) => console.log(`Error: ${error.message}`));

// --------------------------- Ipc listeners/handlers --------------------------- //

ipcMain.handle('appClose', async (event) => { 
    app.isQuitting = true; 
    app.quit(); 
    return;
});

ipcMain.handle('getConfig', async () => ({ ...appConfig.getConfig(), appVersion: app.getVersion() }));
ipcMain.handle('getCalrecStatus', async () => calrecService.getStatus());

ipcMain.handle('getCueByNumber', async (event, number) => { return appConfig.getCueByNumber(number); });

ipcMain.handle('modifyCue', async (event, cue, number) => cueController.updateCue(cue, number));

ipcMain.handle('setCueToActive', async (event, number) => cueController.select(number));

ipcMain.handle('setConfig', async (event, config) => { 
    
    const previousPort = appConfig.getSerialPort();
    await cueController.updateConfig(config);
    if (appConfig.getSerialPort() !== previousPort) {
        serialService.closeConnection();
        serialService.connect(appConfig.getSerialPort());
    }
    return;
});

ipcMain.handle('downloadControllerDriver', async () => {
    const driverFileName = 'CH34x_Install_Windows_v3_4.zip';
    const sourcePath = path.join(app.getAppPath(), 'src', 'assets', 'drivers', driverFileName);

    if (!fs.existsSync(sourcePath)) {
        throw new Error(`Driver package was not found: ${sourcePath}`);
    }

    const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Save GPIO Box Controller Driver',
        defaultPath: path.join(app.getPath('downloads'), driverFileName),
        buttonLabel: 'Save driver',
        filters: [
            { name: 'ZIP archive', extensions: ['zip'] }
        ]
    });

    if (canceled || !filePath) {
        return { canceled: true };
    }

    const driverPackage = fs.readFileSync(sourcePath);
    fs.writeFileSync(filePath, driverPackage);

    return { canceled: false, filePath };
});
