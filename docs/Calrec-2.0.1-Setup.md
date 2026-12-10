# Keystroker 2.0.1: setup and acceptance checks

## Run the application

Copy the complete `win-unpacked` folder to the playout PC and run `Keystroker.exe` inside it. Keep its supporting files alongside it. There is no installer and no need to install Node.js or npm on the target PC. About reports version 2.0.1. Configuration continues to use the existing Windows user-data location; replacing the program folder does not reset saved cues.

Existing 2.0.0 installations with Calrec enabled migrate to Calrec mode. Other installations default to USB mode. Existing cues, shortcuts, selection, mappings, appearance, COM port and Calrec endpoint are retained. Shared application and Stop on fader close start disabled.

## General settings and application focus

Open **Settings → Preferences → General** and select **USB GPIO Box** or **Calrec Ember+**. Only that communication service runs; its connection indicator appears in the footer. Changes take effect on Save; Cancel preserves the running configuration.

**Allow global shortcuts** sends shortcuts at OS level without focusing a target application. This applies even when a cue has an application name saved. The receiving application must already have focus or implement its own global shortcut handling. Keystroker does not register those key combinations as global hotkeys to control its own UI.

With globals off, enable **Use this application on all buttons** to focus the same application for every cue and Stop. Enter its executable name, for example `vlc.exe` (the `.exe` suffix is optional). In Task Manager's Processes view, right-click the app and choose **Go to details** to find that name. Existing window-title text continues to work as a fallback, with case-insensitive matching. The application must have a usable window. If several windows belong to the same executable, the first matching visible window is used.

| Global shortcuts | Shared application | Play target | Stop target |
|---|---|---|---|
| Off | Off | Selected cue's Application | Communication's Stop application |
| Off | On | Shared Application | Shared Application |
| On | Either saved value | OS level, without focusing | OS level, without focusing |

Shared application controls are disabled while globals are on; their values remain saved. Cue Application is hidden when overridden. Individual application names are restored when per-cue focusing is enabled again.

## Configure cues and record shortcuts

Right-click any of the nine cues. Edit its **Label**, **Application**, **Key**, **Trigger** and **Feedback**, then save.

Click the Key field and press the shortcut, such as `A`, `Space`, `F3` or `Ctrl+Alt+A`. Alternatively, Tab to the field and press Enter to start recording. One primary key with any combination of Ctrl, Alt, Shift and Win is supported, including all four modifiers. Modifier-only presses do not replace the saved binding. Leaving the field cancels an unfinished recording. Unsupported keys preserve the previous binding and show a diagnostic. The Stop field uses the same recorder.

The recorder identifies letter/digit keys by physical key code, including when a non-Latin keyboard layout is active. Delivery still uses the target PC's keyboard layout and the target application's shortcut interpretation. OS-reserved combinations may not reach the recorder. Recording does not invoke Keystroker's shortcut executor, though OS or other applications' independently registered hotkeys can still react to physically pressed keys. Sequences and multiple simultaneous non-modifier keys are not supported.

Trigger is an incoming Calrec GPO: its OFF → ON transition selects this cue. Feedback is an outgoing Calrec GPI: it stays ON while this cue is selected. Each dropdown offers None and 1–20. Cue Triggers must be unique and cannot use the Play Trigger. Feedback numbers must be unique; matching GPO/GPI numbers are allowed because their directions differ.

Trigger and Feedback fields and corner indicators are hidden in USB mode, while their assignments remain saved. Button indicators show assignment numbers, not live GPO state lamps.

## Communication settings

In USB mode, select the COM port. The GPIO Box driver download is available here. An open port shows yellow until the box acknowledges; green indicates a connected box. A box trigger executes the selected cue once, using the same shortcut executor as tray Simulate.

In Calrec mode:

1. Route the mixer's **External Control** virtual adapter in Configure to the network reachable from this PC. The endpoint previously verified on this system is `10.10.10.15:62001`.
2. In Assist, enable **System Settings → Control protocols → Ember+ → Ember+ GPIO**.
3. Enter the IP and TCP port in Keystroker's Communication tab. Choose a **Play Trigger**, typically GPO 20 when cue Triggers use 1–9.
4. Optionally enable **Send Stop on fader close** and record the Stop shortcut. Enter a **Stop application** if globals and shared application are both off. This application applies only to Stop; Play still uses the selected cue's application.
5. Save and check the footer: red means disconnected, yellow means connecting/reading the initial states, green means connected. Detailed feedback synchronization status remains in Communication settings. Feedback warnings do not turn an otherwise connected network indicator red or block shortcuts.

Play executes the selected cue once on OFF → ON. Stop executes once on each observed ON → OFF when enabled. Initial snapshots send neither action. If connection starts while Play is ON, closing that fader later sends Stop once. No Play/Stop is generated simply by disconnecting, reconnecting, exiting or changing modes; events missed while disconnected are not replayed. Stop does not require a selected cue, and does not clear the saved selection or Feedback.

Map the selected mixer fader's **Fader Open**, **Fader Open & On**, or other intended GPO condition to the Play Trigger in Calrec. Stop follows that condition turning OFF; it is a literal fader-close signal only when the chosen Calrec condition represents the intended fader state.

## Feedback and existing operating rules

The Ember+ output matrix `1.1.2` supplies Triggers; input matrix `1.1.1` receives Feedback. Number N maps to zero-based target N−1, source 0. The existing tested S101/BER service, connection heartbeat, reconnect baseline and feedback confirmation/retry behavior are retained.

Configure assigned Feedback GPIs in Calrec to drive the desired tally/button indication. Keystroker sends ON/OFF, not RGB colors. Follow the GPI/tally and surface configuration in the installed Calrec documentation.

- The latest cue Trigger activation wins. OFF does not deselect. A held Trigger cannot override a later mouse selection.
- Selection is applied before Play within one received message. Simultaneous cue activations use the lowest cue number as the tie-breaker.
- Startup/reconnect restore the saved selection and synchronize its assigned Feedback. Initially ON cue Triggers do not select a different cue.
- Previous Feedback is confirmed OFF before new Feedback is asserted. Only assigned or retired application-owned GPIs are modified; unassigned GPIs remain untouched.
- Hiding to the tray keeps communication active. Switching to USB, changing endpoints or exiting attempts assigned-feedback cleanup with the existing bounded deadline. An unreachable mixer or forced termination may prevent cleanup; reconnect to synchronize again.
- A feedback warning does not block cue selection, Play or Stop. Missing applications and shortcut errors produce diagnostics without crashing.

## Remote acceptance checklist

The previous 2.0.0 Calrec hardware acceptance passed. Local 2.0.1 tests use captured traffic, a simulated provider, controlled application mocks and the actual Electron renderer/native bindings. Actual mixer surface behavior, physical USB hardware and application focus must be checked on the target PC.

1. Confirm About is 2.0.1 and all previous cues/mappings/selection survive the upgrade.
2. Select Calrec mode. Activate two cue Triggers in order; confirm latest selection and surface Feedback. Hold one Trigger ON, select another cue with the mouse and verify the held signal does not reselect it.
3. Open/close the mapped fader. Confirm one Play on opening and one Stop on closing. Hold each state and confirm there is no repeat. Stop must preserve the selection and its surface indication.
4. Connect/restart with the fader already open. Confirm no shortcut on initial connection, then one Stop when closed. Disconnect/reconnect with it held ON and repeat. Restored snapshots must not fabricate actions.
5. Verify plain keys and modifier combinations in the actual target app. Test per-cue Play plus the separate Stop application, shared application for both, then global shortcuts with both saved shared-checkbox values. Global mode must not change focus.
6. Switch to USB mode while connected. Check assigned Feedback clears, only GPIO BOX appears, mixer events are ignored, and the physical USB box and tray Simulate execute the selected cue. Confirm the COM port and driver control appear.
7. Switch back to Calrec. Check saved mappings/endpoint return, USB triggers are ignored, baseline causes no playback and selected Feedback synchronizes. Repeat switching while the mixer is unreachable; local UI/selection must remain usable.
8. Check duplicate mapping rejection, missing application diagnostics, feedback warnings, unsaved form preservation and graceful Exit cleanup. Record any mismatch with the precise action sequence and communication status.

## Build policy

Developers run `npm test`, `npm run test:ui` and `npm run dist`. The build verifies a staged packaged runtime before replacing dist; its final contents are only the current `win-unpacked` directory. Exit a running copy from that folder first. Installers, standalone EXEs and archives are produced only on explicit request. Version metadata, changelog/setup instructions and GitHub release commits are updated for every version; generated distributions and user reference PDFs are not committed.
