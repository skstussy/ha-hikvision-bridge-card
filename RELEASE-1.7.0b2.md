# HA Hikvision Bridge Card 1.7.0b2

- Mini cards have a PTZ toggle that works without hovering. The live pad follows the existing controls display setting. When PTZ support is missing, tap PTZ for details.
- The camera list shows channel numbers, motion and availability. Search by name or enter a channel number. Saved cameras can display as **Not loaded** if Home Assistant exposes their registry data.
- Grid thumbnails show the camera name and channel together. Selecting a camera manually gives its tile and audio priority for 45 seconds.
- Playback shortcuts fill in a start time of 5 minutes, 15 minutes or 1 hour ago. Press Play or Go to time to send the request.
- Audio Sentinel shows whether audio has arrived recently and identifies classifier fallback. Start monitoring now respects the classifier switch. To use classification, enable it separately. The speaker can stay muted.

- Alarms distinguishes a disconnected stream from an event stream waiting for reports. The panel lists known recorder inputs and shows the number of reported alarm states for the selected camera and recorder. The latest backend also provides per-connection message counts and the last event time.

## Upgrade

Back up Home Assistant. For the camera registration fix, install HA Hikvision Bridge 1.2.0b2 and restart Home Assistant. Update the card through HACS with prereleases enabled, then refresh the dashboard. Keep your existing resource and YAML. The card cannot load unavailable camera entities itself.

If a mini card has no PTZ button, check that **Show PTZ controls** is enabled in the card editor and the camera is in live view. Use **Controls display → Always show controls** to start with the pad visible. For rollback, restore the previous card version in HACS and refresh the dashboard.
