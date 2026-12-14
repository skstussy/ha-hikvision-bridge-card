# HA Hikvision Bridge Card 1.7.0b5

- The full PTZ pad, home button and zoom controls sit inside the live video in full and mini views. The full card keeps speed, home settings, presets, focus and iris below the player.
- Playback distinguishes live preview, searching, seeking, loading, buffering, playing, paused and ended video. A recording request alone no longer means the video is playing.
- Open **More → Audio → Enable for all cameras** with backend 1.2.0b3 to start local Audio Sentinel sound recognition for the selected recorder. Check the listening count, waiting channels and last detection. Monitoring starts off. The speaker can stay muted.
- [Set up Home Assistant notifications](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/audio-sentinel.md) using the included automation blueprint.

## Upgrade

Install **HA Hikvision Bridge 1.2.0b3** through HACS, restart Home Assistant, then install **HA Hikvision Bridge Card 1.7.0b5** and hard-refresh your dashboard. Keep your YAML and existing resource. If previously hidden, enable the video controls in **General → PTZ controls**. Earlier backends retain individual monitoring without the all-camera switch.
