# HA Hikvision Bridge Card 1.7.0

**Draft for the stable release** · Changes since 1.6.2. Pair with [HA Hikvision Bridge 1.2.0](https://github.com/skstussy/ha-hikvision-bridge).

## What's changed

- **Live video** stays connected during routine state updates. The dashboard keeps your scroll position while you work below the camera. Changing the source or switching cameras can still reconnect video.
- **Full and mini cards** share an in-video pad for pan, tilt, home and zoom. The full card keeps additional controls below the image. Mini camera buttons wrap into rows, and discovered camera labels drop a trailing “Info”. Custom aliases stay intact.
- **Grid view** opens from the four-square button between the arrows. Select a tile to make it primary, then press the button again to return to that feed. The speaker follows the primary camera.
- **Playback** opens blank when idle. Choose a recording time and press **Play**. Status distinguishes a request from buffering, playing, pausing and seeking. **Return to live** restores the live source.
- **Audio Sentinel** shows microphone levels, peaks, selected channels and processing delays. A brief caption identifies detected sounds on the matching camera. The speaker can stay off. [Configure sound notifications](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/audio-sentinel.md).
- **Alarms** shows what the recorder has reported and what remains unknown. Review up to 50 recent messages and see why the bridge applied or skipped them.
- **Debug log** groups live status, records camera count changes and lets you filter, inspect and export events.

## Upgrade

1. Back up your dashboard and note the installed versions. Update the bridge in HACS and restart Home Assistant first.
2. Update **HA Hikvision Bridge Card** in HACS and hard-refresh the browser. Manual users can replace the JavaScript module at its existing path. Keep one resource and your current YAML.
3. Check the version in the editor. If a mini card has no PTZ button, set **General → PTZ controls → Show PTZ button only** or open the pad by default. A saved `show_controls: false` still hides both.
4. For microphone selection use **Sentinel → Choose cameras** with a compatible bridge. Existing recorder-wide monitoring can resume after upgrade. Hiding the dashboard panel does not stop it.

Existing `stream_profile` configurations remain valid. An explicit `stream_channel` takes precedence.

## Changes since 1.7.0b7

- Resume and relative jumps use elapsed media time when the player exposes it. Grid tiles label recordings, including playback started from another dashboard.
- An unknown connection has its own status. Movement controls stay disabled when the target cannot be confirmed.
- A failed Sentinel shutdown displays a warning and offers **Retry stop** when monitoring has stopped.

## Rollback

For rollback, restore your earlier card version and refresh the dashboard. If you also revert the bridge, restore the matching version and restart Home Assistant.
