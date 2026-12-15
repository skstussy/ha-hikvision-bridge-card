# HA Hikvision Bridge Card 1.7.0b14

Install [Bridge 1.2.0b11](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b11) first and restart Home Assistant. Update the card through HACS, hard-refresh Chrome with **Ctrl + Shift + R** and check the loaded version in the editor. Keep your existing resource and YAML.

## Sentinel and recording playback

- Live microphone readings update in place. The card also looks up cameras in a single pass when resolving a command, reducing repeated work on large dashboards.
- Pause keeps the decoded recording frame on screen while the player disconnects. If there is no decoded frame yet, the card shows a message. Resume replaces the still frame with the recording.

## What to test

1. Monitor two microphones for at least a minute. Scroll through Sentinel, open history, adjust the speaker volume, mute and stop monitoring while the meters update.
2. Open a recorded event from history. Pause once the video is playing, check that the picture stays visible, then resume, seek and return to live video.

[Playback guide](https://github.com/skstussy/ha-hikvision-bridge/blob/1.2.0b11/docs/playback.md)
