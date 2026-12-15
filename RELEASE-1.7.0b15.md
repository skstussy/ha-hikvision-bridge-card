# HA Hikvision Bridge Card 1.7.0b15

Install [Bridge 1.2.0b12](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b12) first and restart Home Assistant. Update the card in HACS, then hard-refresh Chrome with **Ctrl + Shift + R**. Keep your existing resource and YAML.

## Recording playback

- Pause preserves the size and position of the decoded picture, including margins around a fullscreen player.
- The recording badge moves to the upper right so the camera's upper-left clock stays visible. The grid playback label also moves to the right.

## What to test

Open a recorded event and compare the embedded clock with the timeline. Pause in fullscreen, check that the framing stays the same, then resume, seek in both directions and return to live video. Check badge placement on a narrow dashboard as well.

[Playback guide](https://github.com/skstussy/ha-hikvision-bridge/blob/1.2.0b12/docs/playback.md)
