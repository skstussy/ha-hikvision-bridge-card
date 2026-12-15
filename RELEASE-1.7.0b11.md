# HA Hikvision Bridge Card 1.7.0b11

Use this prerelease with [HA Hikvision Bridge 1.2.0b8](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b8). Install the bridge first and restart Home Assistant. Then update the card through HACS and hard-refresh the dashboard. Keep your existing card resource and YAML.

## What changed

- Motion counters and calendar entries remain clickable while a camera shows an active motion badge.
- **Idle · 30 s timeout** distinguishes a local reset from a recorder-confirmed stop.
- When a recording loads paused, the card tries to start it once. If the browser blocks playback, **Play video** starts the loaded video without sending another seek. A deliberate pause stays paused.

## What to test

1. While motion is active, open **Alarms → Motion today**. Switch cameras using their counters and select a day with detections.
2. Choose a detection. Check that playback requests footage ten seconds before the event. The recorder must have footage for that time.
3. Pause, resume and seek. If prompted, press **Play video**. Confirm the time advances, then select **Return to live**.
