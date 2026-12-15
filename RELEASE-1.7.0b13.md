# HA Hikvision Bridge Card 1.7.0b13

Install [Bridge 1.2.0b10](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b10) first and restart Home Assistant. Then update this card through HACS, hard-refresh Chrome and check the version in the card editor. Keep the existing dashboard resource and YAML.

## Sentinel and speaker controls

- Meter and counter updates preserve the controls and video player. Rapid Home Assistant updates are grouped so the panel remains responsive.
- Start and Stop show progress while a command is pending. Updates wait for a press or drag to finish before replacing controls.
- Speaker playback uses a single output path. Mute takes effect immediately and stops the speaker meter. Muting leaves Sentinel running.
- The panel shows the analysis interval, dropped capture chunks and recent FFmpeg warning details when available from the bridge.

## What to test

1. Start Sentinel with two microphones and leave the panel open as the counters advance.
2. Enable the speaker, adjust volume and mute it from the video overlay. Confirm that audio stops while microphone levels keep updating.
3. Press **Stop Audio Sentinel** during a meter update. Confirm that the group returns to **Off** and that Chrome stays responsive.
