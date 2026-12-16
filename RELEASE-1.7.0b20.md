# HA Hikvision Bridge Card 1.7.0b20

Install [Bridge 1.2.0b17](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b17) first and restart Home Assistant. Update the card in HACS and hard-refresh the dashboard with **Ctrl + Shift + R** in Chrome. Keep your dashboard resource and existing YAML.

- **More → Stream quality** compares main, sub and active stream settings without opening extra feeds. Dots highlight differences from the majority on the same recorder.
- **More → Stream details** lets you save Fit, Fill or Stretch per camera in this browser and toggle live statistics. Measurements depend on the player.
- **More → Stream mode** shows the camera name, recorder channel, requested mode and browser connection. Incoming WebRTC video statistics confirm WebRTC delivery.
- The **magnifier** provides local zoom up to 8×. Scroll or pinch to zoom, drag to pan and select the zoom factor to reset. The physical camera stays still.
- **Automatic fullscreen HD** switches just this viewer to a separate main-stream camera. Enable the extra cameras in bridge options, review their access permissions and enable the feature in the card editor. The feature is off by default.
- Fixed YAML preferences apply on first camera selection. Routine updates now respect subsequent manual changes.

Try toggling fullscreen on a single sub-stream while another viewer stays on the normal feed. See the [video guide](https://github.com/skstussy/ha-hikvision-bridge-card/blob/1.7.0b20/README.md#video-sizing-and-stream-details) for details.
