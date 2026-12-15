# HA Hikvision Bridge Card 1.7.0b10

Update [HA Hikvision Bridge to 1.2.0b7](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b7) in HACS and restart Home Assistant first. Then install **HA Hikvision Bridge Card 1.7.0b10** with prereleases enabled. Hard-refresh the dashboard and check the version in the editor. Keep your existing YAML and resource.

## What to test

- Open **Alarms → Motion today** on the full card. Compare camera totals, select a camera, then choose a day with detections. Partial days have an asterisk. A dash means no monitoring data.
- Select a detection time to request playback ten seconds before the event. Availability depends on the NVR’s recording schedule, pre-record settings and retention.
- **More motion than usual** compares the count with previous matching weekdays through the current minute. [History](https://github.com/skstussy/ha-hikvision-bridge/blob/1.2.0b7/docs/entities.md#review-the-last-30-days) begins after installation and needs three comparable weekdays to establish a baseline.
- **Recent messages** separates heartbeats from alarm reports and shows motion post numbers when supplied. **Last motion** keeps the latest active report for the selected camera.
- The optional [Channel Zero grid](https://github.com/skstussy/ha-hikvision-bridge/blob/1.2.0b7/docs/streaming.md#channel-zero-grid) uses one recorder stream. Individual streams remain the default and fallback.

To roll back, restore Card 1.7.0b9 and Bridge 1.2.0b6, restart Home Assistant and hard-refresh.
