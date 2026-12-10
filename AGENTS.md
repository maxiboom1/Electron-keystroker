# Keystroker working rules

- Preserve the nine-cue workflow, existing Calrec Ember+ protocol behavior, USB GPIO operation, tray operation, application ID and user-data location unless the user explicitly requests a change.
- For every completed release, update the application version in package.json and package-lock.json, the changelog, and relevant setup/build documentation. Use the requested version; otherwise use a patch increment for fixes and polish.
- Run the relevant automated tests, Electron UI checks and packaged-runtime smoke checks. Report actual results, limitations, unresolved issues and any checks that still require remote hardware.
- Commit each verified version and push it to the configured GitHub repository. The user has authorized release commits and pushes. Stage only relevant source, tests and documentation; exclude user-supplied reference PDFs, generated packages, local configuration and diagnostic logs. Do not force-push.
- Standard builds produce Windows directory output only: dist/win-unpacked. Build and verify in staging before replacing the current distribution. After a successful build, dist must contain only the current win-unpacked folder, with older packages and obsolete metadata removed.
- Build installers, standalone/self-extracting EXEs, ZIP packages or other distributions only when the user specifically requests them. Do not run a default installer-producing electron-builder command.
- Test all global-shortcut/shared-application combinations, single-key and modifier shortcuts, USB/Ember+ switching and existing communication behavior when these areas change.
- Keep incoming mixer Trigger (GPO) and outgoing Feedback (GPI) terminology clear. Mode is authoritative; only its communication service may run. Feedback failures must not block selection or shortcut execution.
- Cue buttons use the user-approved Clean style from 2.0.2. Appearance exposes only selected-button background and label text size (default 16px). Keep font family/weight, geometry, single shortcut pills and T:/F: badges fixed unless the user requests another style change.
