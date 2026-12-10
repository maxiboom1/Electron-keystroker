# Electron-keystroker
 
## Application overview

Keystroker runs on the playout PC with four Cue banks and four Shotbox banks, each holding nine buttons (72 total). Cues share one selection across all banks. A USB GPIO Box or Calrec Ember+ Play Trigger executes that cue's shortcut. Shotbox clicks and mixer Triggers execute their own shortcuts immediately, independently of the selected cue.

Calrec Trigger and Feedback mappings offer None or 1–80. Feedback independently identifies the selected Cue and last-triggered Shotbox, so two assigned GPIs may remain ON together. Optional Stop on fader close applies only to the Play Trigger's falling edge. Global shortcuts bypass application focusing; the shared application setting applies to Cues, Shotboxes and Stop.

The approved button design is fixed, with no Appearance settings. The window is 630 × 665 Windows logical pixels with resizing, maximizing and fullscreen disabled. General settings start with Mode, followed by global shortcuts, **Use Global Focus Application** and optional external-trigger tab following (initially disabled). Global Focus Application restores and focuses the common target before shortcuts, including when its window is minimized; it is disabled while global shortcuts bypass focusing. Changing tabs never selects or executes a button. See the [2.0.4 settings and setup guide](docs/2.0.4-Settings-and-Setup.md).

Click a shortcut field and press a single key or a key with Ctrl, Alt, Shift and/or Win. Up to all four modifiers are supported. Application entries accept executable names from Task Manager (such as `vlc.exe`) and existing window-title matches.
Cue data (`cue1`–`cue36`) and Shotbox data (`shotbox1`–`shotbox36`) share this structure. New slots have `keyTap: null` until configured:
```
cues:{
    cue1:{
        "active": false,
        "app": "",
        "name": "",
        "calrecGpo": null,
        "feedbackGpi": null,
        "keyTap": null
    },

}
```

AppConfig cue methods:

```
// Provides both button collections, current bank, follow option, mode, targeting, serial and Calrec settings.
getConfig(){}

// Return cues.cue${number} for front page - when user enter config of cue.
getCueByNumber(number){}

// Returns active cue when GPI trigger received - and we fire it.
getActiveCue()

// Sets cues.cue${number}.active - triggered by user cue select
async setCueToActive(number){}

// Modify cue. expected cue incoming without "active" prop. Triggered when user saves edited cue on UI config page.
async modifyCue(cue, number)

// Shotboxes have separate access/editing methods and an independent active button.
getShotboxByNumber(number)
modifyShotbox(shotbox, number)

// Main controller actions; neither bank navigation nor button editing executes shortcuts.
triggerShotbox(number, source)
navigate({ kind: 'cue' | 'shotbox', bank: 1 | 2 | 3 | 4 })

```


## Change-log:

### 2.0.4

- Added a separator beneath Configuration and placed Mode first in General, followed by a second separator, global shortcuts, Global Focus Application and tab following.
- Renamed the common application option to Use Global Focus Application and explained restoration/focus of minimized windows. Added an explicit explanation when global shortcuts disable this option, retaining its saved preference.
- Placed Calrec IP address, TCP port and Play Trigger in one row; retained the existing Stop controls and behavior.
- Fixed checkbox check marks being hidden by generic input/background styling. Preserved select arrows and added actual control/label activation, dependency, Save/Cancel and focused-indicator regression checks.
- Preserved 2.0.3 Cue/Shotbox, Calrec/USB, shortcut and feedback behavior; built only the verified current win-unpacked release.

See [2.0.4 settings/setup](docs/2.0.4-Settings-and-Setup.md) and [verification results](docs/2.0.4-Verification.md).

### 2.0.3

- Added four Cue banks and four independent instant-play Shotbox banks, with nine buttons each. Cue selection and Play remain global across the four Cue banks.
- Expanded Trigger/Feedback mappings to None or 1–80, validating assignments across all 72 buttons and the separate Play Trigger.
- Added independent sustained Cue and Shotbox feedback, serialized acknowledgements, separate retry lanes and cleanup for both groups.
- Applied the approved slate-blue/amber button design with a large label, plain shortcut, separator and full Trigger/Feedback text lines. Removed Appearance settings and fixed the window at 630 × 665 logical pixels.
- Added optional external-trigger tab following, default off, with deferred navigation during editing and protection against stale state/navigation responses.
- Preserved existing cues in Cues 1, application targets, shortcuts, USB/Calrec behavior, Play/Stop, tray operation and the user-data location. New slots are safely unconfigured.
- Verified Windows unpacked-only output; dist retains only the current win-unpacked folder.

See [2.0.3 setup and remote acceptance checks](docs/2.0.3-UI-and-Setup.md) and [verification results](docs/2.0.3-Verification.md).

### 2.0.2

- Applied the user-approved Clean cue style: 207 × 100 CSS-pixel buttons, Segoe UI labels, one shortcut pill, compact T:/F: badges and a soft red selection glow.
- Fixed font family/weight, badge styling, geometry and positions. Appearance contains Selected Button Background and Label Text Size with a live preview; the smaller label default is 16px.
- Preserved saved selected-button colors while retiring the former font, weight and shortcut-size settings. Label size is adjustable from 10–32px. Cue mappings, shortcuts, selected state and communication behavior are retained.
- Kept the nine-button palette responsive, with full text available in tooltips when a label or shortcut needs ellipsis.
- Built and verified Windows unpacked output only; dist retains only the current version.

See [2.0.2 setup and fixed button style](docs/2.0.2-UI-and-Setup.md).

See [2.0.2 verification results](docs/2.0.2-Verification.md).

### 2.0.1

- Added single-field shortcut recording, including single keys and combinations with up to four modifiers.
- Added exclusive USB GPIO Box / Calrec Ember+ modes, a shared application setting and explicit OS-level global shortcuts.
- Added optional one-shot Stop on the Play Trigger's falling edge, with its own shortcut and application target.
- Renamed cue mappings to Trigger and Feedback, added cue corner indicators and explanatory tooltips, and compacted the editor into one responsive row.
- Unified the footer connection indicator and retained feedback diagnostics in Communication settings.
- Preserved saved cues, legacy application-title entries, mappings, selection, appearance, USB triggers, tray actions and Calrec protocol/feedback behavior.
- Added release rules in AGENTS.md and a verified Windows unpacked-only build that keeps only the current distribution in dist.

See [2.0.1 setup and remote acceptance checks](docs/Calrec-2.0.1-Setup.md).

See [2.0.1 verification results and limitations](docs/2.0.1-Verification.md).

### 2.0.0

- Added Calrec Ember+ cue selection, one-shot Play GPO triggers and selected-cue GPI feedback.
- Added per-cue Cue GPO / Feedback GPI mappings (1–20), communication settings and live status.
- Added reconnect baselines, confirmed feedback handoffs, bounded exit cleanup and mapping validation.
- Preserved existing cues, appearance settings and USB operation; existing installations start with Calrec disabled.
- Obtained the About version from Electron and corrected the Windows startup executable path.
- Kept all nine cues visible at the default window size and added a compact cue editor.

See [Calrec setup and remote acceptance checklist](docs/Calrec-2.0.0-Setup.md).

### 1.2.0

- Release build renamed to Keystroker 1.2.0.
- Consolidated the top menu into Settings with Preferences, About, and Exit.
- Reduced button font weight choices to the two reliably rendered states: Regular and Bold.
- Updated About screen year to 2026.

### 1.1.9

- Release build for the Appearance settings and bundled controller driver updates.

### 1.1.8

- Added Appearance settings for cue button typography and selected-state styling.
- Added a live cue button preview that reflects appearance changes before saving.
- Added configurable button font family and font weight, including Calibri.

### 1.1.7

- Removed the top in-app header to keep the cue grid as the primary operator surface.
- Centered cue labels inside buttons and bottom-aligned shortcut indicators.
- Added General settings for cue label size, shortcut label size, and selected button background color.
- Improved selected cue visibility with configurable background color plus red border.
- Updated cue and shortcut typography to use normal font weight.
- Added bundled CH34x USB serial controller driver download from Communication settings.

### 1.1.6

- Finished with app-settings UI - implemented solid settings canvas, with left-sided vertical tabs togglers.
- Save settings now sends config{serialPort, allowGlobals} - while allowGlobals allows user to leave the app field empty and send global keystrokes.
- Cue-button key indicator styling
- Adjusted AppConfig methods and props to handle allowGlobals.
- App version dynamic injection from index.js (should be moved to backend appVersion prop.)

### 1.1.5

- Style: Hidden Vertical scrollbar now on app - small change with big impact app visibility
- Style: Added sticky option to top menu - it always on the top of the screen
- Added new config page struct html with tabs (not styled yet)
### 1.1.4

- Added Application menu: File (Exit), Settings(preferences), About(about page).

### 1.1.3

- HTML && CSS Name convention changed:
* Moved from camelCase (```communicationConfig```) to kebab-case (```app-config-container```), which is a good practice for HTML and CSS.
* Semantic class names like navbar, footer, modal, and notification.
* The use of descriptive IDs like ```gpio-led```, ```set-cue-config```, and ```about-app-container``` makes it easier to understand the functionality of each element.
- CSS file was cleaned from some duplicate rules, minimized and separated by page areas (General, navbar, main buttons, config forms etc..)
- RobotJs focusWindow() adapted to new appConfig methods and cue structure

### 1.1.2

- Changed appConfig data struct and methods.
- UI buttons now Reflects cue custom labels, key+ modifiers data, and active status (red border).
- If user click with mouse on cue button - it set it to active. Then we re-sync the UI.
- If user right-click the cue button - it opens cue setting - where user can modify name, app, key and modifiers.
when he click "save" - it save it to appConfig (without sending "active" prop). Then we re-sync the UI.
- An minimal app overview documentation attempt ("application overview).

### 1.1.1

- New branch for working on cue palette 9 cues.
- Completely refactored appConfig data struct, and its methods.
- On front - implemented 9 styled buttons, with click handlers and "active" state. 
- Some starter characteristics for the logic:

    1. Each button on palette must to have active state. once i click on btn 3, its state should be changed to active while other selected before button should reset.
    2. If i enter the config (show config page), it should render the cue values of this button (eg perform fetch to main appConfig with corresponding cui number - so if i hit button 3, it should fetch cues.cue3 values and set it to app, key, modifiers.)
    3. I removed for now the comPort property from config, as this setup is global, so we will do it from other menu.

- Work is it the middle - I still have some parts undone.

### 1.1.0

- Refactored renderer js into index, config and notifications files. 
- Implemented ipcRenderer.invoke that returns data async, for set-config (user save new config), and getAppConfig on load

```
const appConfig = await ipcRenderer.invoke('getAppConfig');
```

## Notes

Calrec tests use a local simulated provider and captured hardware packets. They do not send keystrokes or connect to the production mixer:

```
npm test
npm run test:ui
npm run dist
```

The staged build also runs the actual packaged renderer through the Electron UI checks before replacing the previous distribution.

`npm run dist` builds Windows directory output in staging, runs the packaged protocol, feedback, shortcut-targeting and native-dependency smoke check, then replaces the previous distribution. After success, `dist` contains only `win-unpacked`. Run `dist/win-unpacked/Keystroker.exe`; copy the entire folder to the target PC. No target-machine Node.js/npm installation is needed. Exit any copy running from dist before replacing the folder.

Installers, standalone/self-extracting EXEs and ZIP packages are built only on explicit request. Standard releases do not create them or retain old versions in dist. Existing installer configuration remains available for specifically requested installer builds.

Use `npm run test:packaged` to recheck the current unpacked folder. UI captures and test reports are written under `out/<version>-smoke/`. The Electron UI check verifies that native shortcut modules load and exercises all global/shared/mode combinations without sending OS shortcuts. Packaging reuses the pinned Electron native bindings and verifies their ABI in staging. Close a running development instance before rebuilding those bindings.

- After running `npm i`, rebuild RobotJS for the Electron runtime:

```
npm run rebuild:robotjs

```

- Path are relative to html location, not to js.

## Installations

Electron:
```
npm install electron --save-dev
```
Python:

Install it globally on pc (ver 3.xx). Check "Add Python to PATH" option, to make it accessible from the command line.

Electron rebuild:

```
npm install @electron/rebuild@3.7.2 --save-dev
```

## Dependencies

This Electron project's dependencies include 
- Node.js, 
- Python 3.x (for building native modules),
- Visual Studio Build Tools (for compiling native modules on Windows) - Download Visual Studio, and install "Desktop development with C++". 
- electron, 
- robotjs (and its prerequisites like node-gyp for building native addons), 
- node-window-manager for window management functions
- @electron/rebuild
