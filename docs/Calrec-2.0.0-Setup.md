# Keystroker 2.0.0: Calrec setup and acceptance checks

## Connect Keystroker

1. Install Keystroker 2.0.0. Existing cues, selection, shortcuts and appearance settings remain available. Calrec starts disabled when upgrading from 1.2.0.
2. In Calrec Configure, route the mixer's **External Control** virtual adapter to the network used by the Keystroker PC. The endpoint established for this system is **10.10.10.15:62001**.
3. In Assist, enable **System Settings → Control protocols → Ember+ → Ember+ GPIO**.
4. In Keystroker, open **Settings → Preferences → Communication**. Enable Calrec and enter its IP and TCP port. Choose a **Play GPO**, or leave it as None until ready to test. Save.
5. Confirm the Calrec indicator reports **Connected**. USB GPIO operation remains independent.

## Assign selection and feedback

Right-click a cue and configure:

| Setting | Meaning |
|---|---|
| Cue GPO | Calrec output that selects this Keystroker cue when it turns ON |
| Feedback GPI | Calrec input that stays ON while this cue is selected |
| Application / Key / Modifiers | Existing shortcut executed when Play or the USB box fires |

Each dropdown offers None and 1–20. Cue GPOs must be unique and cannot use the Play GPO. Feedback GPIs must also be unique. GPO 1 and GPI 1 can both be assigned: they are different signal directions.

For example, assign cue 1 to GPO 1 / feedback GPI 1, cue 2 to GPO 2 / feedback GPI 2, and use GPO 20 for Play. In Assist's **System Settings → GPO**, connect suitable mixer functions or GPO triggers to those Ember+ GPO outputs.

For surface indications, use Assist's **System Settings → GPI → Ember+ GPI** to connect the feedback inputs to the appropriate **Functions → GPI Tallies**. Configure the surface button's tally indication/color in Calrec. Keystroker sends ON/OFF states, not color values; this setup does not automatically configure the surface's button appearance.

The supplied Argo QSM Assist manual covers GPI functions and Ember+ patching on pages 193–196, and GPO patching/testing on pages 197–199. Confirm the surface's tally/color configuration matches the installed Calrec software.

## Operating rules

- The most recently activated cue GPO selects its cue. Turning that GPO OFF leaves the cue selected. Mouse selection has the same effect, including feedback.
- Play runs the selected cue once per OFF → ON transition. A held ON signal does not repeat. Play does not clear selection or feedback.
- If selection and Play arrive together, selection is handled first. If several cue GPOs rise in the same message, the lowest cue number wins that exact tie.
- Startup and reconnect retain Keystroker's saved cue. Already-ON GPOs establish the initial state without firing Play or selecting another cue.
- On connect, Keystroker synchronizes the assigned feedback GPIs. On selection change, previous feedback is confirmed OFF before new feedback is asserted.
- Keystroker owns the feedback GPIs assigned in its cues, including cleanup when an assignment is removed. It leaves all other GPIs untouched. Reserve those assigned GPIs for this application.
- With no selected feedback mapping, all assigned feedback GPIs are OFF. A cue may still be selected and played without a feedback assignment.
- A feedback warning does not block selection or Play. The application retries synchronization; check the detailed message in Communication settings.
- Closing the window hides it to the tray and keeps feedback active. **Settings → Exit** or tray **Exit** attempts to clear assigned feedback before quitting, with a one-second deadline. Disabling Calrec or changing its endpoint also attempts cleanup. If the mixer is unreachable or the process is forcibly terminated, feedback cannot be guaranteed to clear; reconnect to resynchronize.

## Remote acceptance checklist

Use spare, intentionally configured signals and a test application before using live playout. The following checks need the real Calrec; local automated tests cover the protocol and application logic but cannot certify surface configuration.

1. **Connection and saved settings:** Enable Calrec, save, restart and confirm endpoint/mappings are retained. Verify the version is 2.0.0 in About.
2. **Selection:** Activate the cue 1 GPO, then cue 2. The latest cue is highlighted. Release each GPO; the selection remains. Hold cue 1's GPO ON and select cue 2 with the mouse; cue 2 remains selected.
3. **Feedback:** Observe the inputs matrix in Ember+ Viewer or Assist's GPI indicators. Selecting cue 1 asserts its Feedback GPI. Selecting cue 2 clears cue 1's feedback and asserts cue 2's. Confirm the intended surface button colors follow these states.
4. **Play:** Press/release the Play GPO. Confirm exactly one saved shortcut is executed. Hold it ON for several seconds; confirm no repetition. Release and activate again; confirm one more execution.
5. **Startup baseline:** Leave the Play GPO ON and restart/reconnect Keystroker. It must not send a shortcut on connection. The saved cue and its feedback should be restored. Release Play before the next activation.
6. **Order:** Activate a cue-selection GPO and then Play using the actual intended mixer controls, first slowly and then close together. Confirm the expected cue plays.
7. **Network recovery:** Briefly interrupt only the Keystroker PC's mixer connection, then restore it. Confirm Reconnecting changes to Connected, feedback synchronizes and no Play action is fabricated.
8. **Configuration and cleanup:** Change or remove a feedback mapping and confirm the retired GPI clears. Try a duplicate mapping and confirm Save is rejected without losing the form. Disable Calrec and then test a graceful Exit while connected; assigned feedback should clear.
9. **USB regression:** With the intended cue selected, verify the existing GPIO box still fires its shortcut. Hide/show the application from the tray and confirm Calrec remains connected.

If a check fails, record the GPO/GPI mappings, connection/feedback status, Calrec software version and the exact sequence of actions. Outgoing GPI writes and physical button colors require this remote acceptance check even though reception was verified with the earlier diagnostic logs.
