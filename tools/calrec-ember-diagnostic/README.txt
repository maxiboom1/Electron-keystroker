CALREC EMBER+ GPO DIAGNOSTIC - WINDOWS x64 - 1.0.0

RUN ON THE REMOTE PC
1. Extract the entire ZIP to a writable folder, e.g. your Desktop.
2. Close Hercules and Ember+ Viewer for this test.
3. Double-click Start-Calrec-Diagnostic.cmd.
4. The default endpoint is 10.10.10.15:62001, outputs matrix 1.1.2,
   monitoring Calrec GPOs 1-20 (matrix targets 0-19).
   To change these defaults, edit config.json in Notepad before starting.

No installation, administrator access, Node.js, npm or internet is needed.
The bundled runtime is used only by this utility. Do not launch runtime/node.exe
directly. Copy the whole extracted folder when moving the utility.

WHAT IT DOES
- Opens an Ember+ TCP connection, requests directory/matrix connection reports,
  and handles Ember+ keepalives.
- Logs incoming raw TCP chunks and decoded BER packets, including all matrix
  data received. Human-readable state events focus on GPOs 1-20.
- Reconnects automatically, discards cached states and requests a new baseline.
- Does NOT send GPIO controls, change labels, invoke mixer functions, select
  Keystroker cues or send keystrokes. Keystroker need not be running.
- Does not poll in the background; live changes should arrive spontaneously.

CONSOLE COMMANDS - TYPE COMMAND, THEN PRESS ENTER
  m your note   Insert a timestamped test marker, e.g. m pulse GPO 1
  s             Show cached states without sending a network request
  f             Request a fresh matrix connection report (logged explicitly)
  r             Disconnect this utility and reconnect after 3 seconds
  q             Stop cleanly and finish the logs
  Ctrl+C        Also stops cleanly

UNDERSTANDING THE OUTPUT
  INITIAL GPO  1 = ON   First absolute observation on this connection.
                        It is a baseline, NOT a proven new trigger.
  CHANGE  GPO  1 = ON   Observed OFF-to-ON transition (RISING).
  CHANGE  GPO  1 = OFF  Observed ON-to-OFF transition (FALLING).
  ?                     State not yet reported; UNKNOWN does not mean OFF.

Each decoded packet has a packetId. Changes in one Ember payload share its ID;
separate packets retain receive order. Raw TCP chunks are NOT assumed to be
protocol packet boundaries. All timestamps in the log are UTC, with elapsed
milliseconds and sequence numbers for ordering.

REMOTE CHECKLIST (ABOUT FIVE MINUTES)
Use only spare GPOs whose tests will not disturb other connected equipment.

1. Startup and coverage
   Start with the monitored spare GPOs OFF. After connection, enter s.
   Note whether they are reported OFF or remain UNKNOWN. Allow 10 seconds.
   If states stay unknown, enter m before manual refresh, then f, then s.

2. Pulse
   Enter m pulse GPO N (replace N with the spare GPO number).
   In Assist > System Settings > GPO > Ember+ GPO, press/release its Test.
   Confirm one ON and one OFF. Repeat several times, including a brief tap.

3. Hold
   Enter m hold GPO N. Hold Test for 5 seconds, then release.
   Confirm one activation, no repeated CHANGE ON lines while held, then OFF.

4. Already ON at connect
   Hold the spare GPO ON and enter r (or keep it active using a spare trigger).
   After reconnect, expect INITIAL ... ON, then CHANGE ... OFF on release.
   This specifically checks that reconnect does not fabricate a new trigger.

5. Network recovery
   Enter m network outage. Briefly interrupt THIS PC's connection to the mixer,
   then restore it. Do not unplug or reboot the processing core.
   Allow up to 20 seconds for lost-connection detection, then retry/rediscovery.

6. Selection / Play ordering
   Mark which spare GPO represents selection and which represents Play:
   e.g. m selection=GPO 2 play=GPO 3.
   Activate selection then Play using your intended mixer controls, first
   separated by 1 second and then close together. Repeat both orders.
   The log captures the actual packet grouping/order. It does not execute Play.

RETURN THE RESULTS
Enter q. Send back the matching .jsonl AND .txt files in the logs folder.
If that folder was not writable, the console prints a fallback folder under
your Windows user profile. You can ZIP the two files together in Explorer.
Also note any visible mixer behavior, GPO numbers used, and your software version.
Keep the raw log: it lets us resolve initial-state and matrix-update details.

The raw/decoded capture stops at 25 MiB; state/connection events keep logging.
If you see that warning, finish the session and start another for more raw data.

OPTIONAL COMMAND LINE
  Start-Calrec-Diagnostic.cmd --host 10.10.10.15 --port 62001
  Start-Calrec-Diagnostic.cmd --duration 300
  Start-Calrec-Diagnostic.cmd --count 256
  Start-Calrec-Diagnostic.cmd --help

The real Calrec hardware is remote. This utility has been validated locally
against a simulated Ember+ provider; your run establishes hardware compatibility.

DEVELOPER SOURCE
Source lives separately under tools/calrec-ember-diagnostic in Keystroker.
Development/build only: npm ci --ignore-scripts; npm test; npm run build.
Application source files and root package dependencies are unchanged.
Runtime and dependency licenses are included in this package.
