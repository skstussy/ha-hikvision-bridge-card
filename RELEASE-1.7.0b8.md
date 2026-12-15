# HA Hikvision Bridge Card 1.7.0b8

In HACS, update [HA Hikvision Bridge to 1.2.0b5](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b5) first and restart Home Assistant. Then download **HA Hikvision Bridge Card 1.7.0b8** with prereleases enabled. Hard-refresh the dashboard and verify the version in the card editor. Keep your existing YAML and JavaScript resource.

## What to test

- **Playback** uses elapsed media time for Resume and relative jumps. For example, a five-second jump 30 seconds into a recording should take you to 35 seconds. If a player has no usable media clock, the last confirmed start is the fallback.
- **Grid view** labels camera tiles playing recordings, including playback started by another dashboard.
- **Connectivity** distinguishes an unknown connection from a confirmed outage. Movement stays disabled when the target cannot be confirmed.
- **Audio Sentinel** shows incomplete shutdown and offers **Retry stop** after a failed group stop. An expired classification stays in history without showing as current.

Check mini-card PTZ on a supported live camera and verify camera selection and scroll position after the update. To roll back, restore your previous versions, restart Home Assistant if the bridge changed and refresh the dashboard.
