# HA Hikvision Bridge Card 1.7.0b16

Install [Bridge 1.2.0b13](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b13) first and restart Home Assistant. Update the card in HACS and hard-refresh Chrome with **Ctrl + Shift + R**. Keep the existing resource and card YAML.

## What to test

- **More → System health** shows camera availability, recent connection changes, recorder response, alarm and audio status. Select **Run diagnostics** as an administrator to check the clock and recording search. The report omits names, addresses and raw errors.
- **More → Event centre** brings camera activity together. Filter, group, bookmark and export events. Bookmarks and connection history last for the card session. The CSV includes camera names.
- **Playback → Load timeline** shows recording ranges and motion and sound markers. Zoom, change pre-roll and navigate between events. Loading the timeline leaves the source alone. Starting playback affects other viewers of that camera entity.
- **Sentinel → Camera sounds** lets you set thresholds, use presets, copy profiles and restore recorder defaults.
- The single live player retries stalled video up to three times. Pause a recording and switch fullscreen in both directions to check framing. The Live badge now shares the upper right with sound captions to leave the clock clear.
