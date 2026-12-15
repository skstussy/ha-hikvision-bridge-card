# HA Hikvision Bridge Card 1.7.0b9

In HACS, update [HA Hikvision Bridge to 1.2.0b6](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b6) first and restart Home Assistant. Then download **HA Hikvision Bridge Card 1.7.0b9** with prereleases enabled. Hard-refresh the dashboard and confirm the version in the card editor. Keep your existing YAML and JavaScript resource.

## What to test

- **Alarms → Recent messages** shows up to 50 recorder messages for the current connection. Check why each message was applied or skipped. **Awaiting alarm reports** means the stream is connected and the selected camera and recorder have yet to report any of the monitored states.
- **More → Debug log** shows camera, stream, PTZ and alarm status. Enable **Show unified debug dashboard** in the full card editor. Keep the panel open to capture changes in available camera count. Check that the log records a recovery if feeds disappear and return.
- **Event log** combines search, severity and category filters. Select a row to view details. Scrolling down pauses automatic following. Select **Follow latest** to resume. Repeated unchanged audio checks no longer crowd out other events.
- **Exports** include all matching events, even those past the first page. Review files before sharing. Bridge events require administrator access and integration debug logging.

Close the debug panel after testing. To roll back, restore Card 1.7.0b8 and Bridge 1.2.0b5, restart Home Assistant and refresh the dashboard.
