const { ipcRenderer } = require('electron');
const { fetchAppConfig, saveCueConfig, showButtonConfig, closeCueConfig, activateButton, closeAppConfig,
    setAppConfig, renderState, receiveBankNavigation, renderCalrecStatus, renderCommunicationStatus } = require('./js/config.js');
require(`./js/menu.js`); // Connect menu.js file

// *************************** Event Listeners ******************************** //
document.getElementById("set-cue-config").addEventListener("click", saveCueConfig);
document.getElementById('cancel-cue-config').addEventListener('click', closeCueConfig);
document.getElementById("set-app-config").addEventListener("click", setAppConfig);
document.getElementById("close-app-config").addEventListener("click", closeAppConfig);
document.getElementById("logo").addEventListener("click",() => openModal("about-app-container")); // Open about on logo click
// listeners to cue buttons
const palette = document.getElementById('button-palette');
palette.addEventListener('click', event => {
    const button = event.target.closest('.btn-square');
    if (button) activateButton(button.dataset.kind, Number(button.dataset.number));
});
palette.addEventListener('contextmenu', event => {
    event.preventDefault();
    const button = event.target.closest('.btn-square');
    if (button) showButtonConfig(button.dataset.kind, Number(button.dataset.number));
});
palette.addEventListener('keydown', event => {
    if (event.repeat && ['Enter', ' '].includes(event.key)) event.preventDefault();
});
// Async com-status updates from main.js
ipcRenderer.on('communication-status', (_event, status) => renderCommunicationStatus(status));
ipcRenderer.invoke('getCommunicationStatus').then(renderCommunicationStatus).catch(console.error);

// Live cue/status updates must not reload configuration forms being edited.
ipcRenderer.on('cue-selection', (_event, selection) => renderState(selection));
ipcRenderer.on('bank-navigation', (_event, bank) => receiveBankNavigation(bank));
ipcRenderer.on('calrec-status', (_event, status) => renderCalrecStatus(status));
ipcRenderer.on('cue-diagnostic', (_event, message) => require('./js/notifications.js').showNotification(message, true));
ipcRenderer.invoke('getCalrecStatus').then(renderCalrecStatus).catch(console.error);

// *************************** MODAL ******************************** //

// Close modal
const modal = document.getElementById("modal");
window.addEventListener("click", function(event) {if (event.target == modal) {modal.style.display = "none";}});

// Open the modal with specific content
function openModal(contentId) {
    const modalContent = document.getElementById("modal-content");
    const content = document.getElementById(contentId);
    modalContent.innerHTML = content.innerHTML; // Update the modal content
    modal.style.display = "flex"; // Open the modal
}


// Entry point on load - request config from main and set app version
fetchAppConfig();
