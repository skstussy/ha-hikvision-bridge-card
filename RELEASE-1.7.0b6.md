# HA Hikvision Bridge Card 1.7.0b6

This card-only prerelease works with HA Hikvision Bridge 1.2.0b3. Update the dashboard card in HACS, then hard-refresh the dashboard. Keep your existing resource and YAML.

## What to try

- **Grid view** keeps the four-square button connected during Home Assistant updates. Open the grid, select a camera and press the button again to return to that feed. All cameras now fit into rows.
- **Mini card** wraps camera selectors and long names. Set `show_controls: true` with `controls_mode: toggle` to show the in-video PTZ button on supported cameras.
- **Playback** opens with a blank player when no recording is playing. Select a time and press Play, or choose Return to live.
- **Audio Sentinel** shows microphone levels, peaks, listening status and the latest detection for the selected recorder. Open Sentinel on the full card or use More → Audio. Choose Enable for all cameras to opt in. The speaker can stay muted.
- **Sound captions** display a detected sound and confidence on the matching live camera for eight seconds. Grid tiles show a compact label.
