# HA Hikvision Bridge Card 1.7.0b1

This prerelease pairs with [Bridge 1.2.0b1](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b1). Live camera and speaker behavior still need validation.

## Upgrade

Back up Home Assistant. Enable prereleases in HACS for both repositories. Install the integration first and restart Home Assistant, then update the card and refresh the dashboard. Keep the existing HACS resource and YAML. A manual installation needs only the JavaScript file.

## Changes since 1.6.2

- Responsive dashboard controls and a compact layout improve navigation. Alarm summaries flag incomplete coverage.
- PTZ holds wait for each request to finish. Return home cancels a delayed refocus movement. Timed return is approximate, so verify the camera position.
- Grid audio follows the primary tile. Losing the second camera restores single view. A late player failure cannot replace a newer feed.
- The recording badge shows the confirmed start. Timeline selections and local input preserve the selected instant across time zones.
- Snapshot downloads stay tied to their camera. Legacy `stream_profile` continues to work, and an explicit `stream_channel` takes precedence.

The card includes 85 offline checks with simulated entities. For rollback, select the previously installed card and integration versions in HACS, restart Home Assistant if the integration changed and refresh your browser.
