# HA Hikvision Bridge Card 1.7.0

Pair this release with [HA Hikvision Bridge 1.2.0](https://github.com/skstussy/ha-hikvision-bridge/releases). If you already run 1.7.0b20, the only change to the JavaScript is the version number.

## What's changed

- **Live video** stays connected during routine state updates. The dashboard keeps your scroll position while you work below the camera. Changing the source or switching cameras can still reconnect video.
- **Stream quality** compares profiles across cameras. **Stream details** shows browser measurements and saves Fit, Fill or Stretch per camera in this browser. Use the magnifier for up to 8× digital zoom and drag to pan.
- **Automatic fullscreen HD** switches one viewer to the main stream. Enable separate main-stream cameras in bridge options, review access to those entities and turn on **Display → Automatic fullscreen HD** in the card. Both options start off.
- **System health** shows camera, recorder and audio status. The card retries stalled live video. **Event centre** groups motion and sound activity with session bookmarks and CSV export.
- **Full and mini cards** share an in-video pad for pan, tilt, home and zoom. The full card keeps additional controls below the image. Mini camera buttons wrap into rows, and discovered camera labels drop a trailing “Info”. Custom aliases stay intact.
- **Grid view** opens from the four-square button between the arrows. Select a tile to make it primary, then press the button again to return to that feed. The speaker follows the primary camera.
- **Playback** opens blank when idle. Load the timeline to see recordings and motion and sound markers. Playback changes the feed for viewers sharing that camera entity. **Return to live** restores the live source.
- **Talk and camera speakers** support live intercom, test chimes and announcements on compatible cameras. Talk requires administrator access and a secure browser connection. A chime or announcement plays through the physical camera. A text-to-speech provider receives the message you enter.
- **Audio Sentinel** shows microphone levels, peaks, selected channels and processing delays. A brief caption identifies detected sounds on the matching camera. The speaker can stay off. [Configure sound notifications](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/audio-sentinel.md).
- **Motion and sound history** shows daily counts for the last 30 days. Choose an event to play a recording from just before it occurred. Sentinel offers 60 sound categories, with 30 enabled by default and optional thresholds for each camera.
- **Alarms** shows what the recorder has reported and what remains unknown. Review up to 50 recent messages and see why the bridge applied or skipped them.
- **Debug log** groups live status, records camera count changes and lets you filter, inspect and export events.

## Upgrade

1. Back up your dashboard and note the installed versions. Update the bridge in HACS and restart Home Assistant first.
2. Update **HA Hikvision Bridge Card** in HACS and hard-refresh the browser. Manual users can replace the JavaScript module at its existing path. Keep one resource and your current YAML.
3. Check the version in the editor. If a mini card has no PTZ button, set **General → PTZ controls → Show PTZ button only** or open the pad by default. A saved `show_controls: false` still hides both.
4. For microphone selection use **Sentinel → Choose cameras** with a compatible bridge. Existing recorder-wide monitoring can resume after upgrade. Hiding the dashboard panel does not stop it.

Existing `stream_profile` configurations remain valid. An explicit `stream_channel` takes precedence. Fixed preferences apply on first camera selection. Routine state updates respect later manual changes.

## Playback and monitoring details

- Resume and relative jumps use elapsed media time when the player exposes it. Grid tiles label recordings, including playback started from another dashboard.
- An unknown connection has its own status. Movement controls stay disabled when the target cannot be confirmed.
- A failed Sentinel shutdown displays a warning and offers **Retry stop** when monitoring has stopped.

## Rollback

For rollback, restore your earlier card version and refresh the dashboard. If you also revert the bridge, restore the matching version and restart Home Assistant.
