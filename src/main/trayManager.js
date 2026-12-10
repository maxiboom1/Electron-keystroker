const { app, Tray, Menu } = require('electron');
const path = require('path');

function setupTray(win, play) {
  
  const iconPath = path.join(__dirname, '..', 'assets', 'tray-logo.png');

  let tray = new Tray(iconPath);
  tray.setToolTip('I/O Systems Keystroker');

  const contextMenu = Menu.buildFromTemplate([
    { label: 'Show App', click: () => win.show() },
    {
      label: 'Simulate',
      click: () => {
          play();
      }
  },
    { label: 'Exit', click: () => { 
      app.isQuitting = true; 
      app.quit(); 
      } 
    }
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('click', () => {
    win.isVisible() ? win.hide() : win.show();
  });
}

module.exports = setupTray;
