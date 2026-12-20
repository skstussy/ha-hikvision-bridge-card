<p align="center">
  <img src="https://raw.githubusercontent.com/skstussy/ha-hikvision-bridge-card/main/IMG/applogo-small-ha-hikvision-bridge-card.png" width="320" alt="HA Hikvision Bridge Card">
</p>

# HA Hikvision Bridge Card

<p align="center">
  <strong>☕ Tip Me</strong> · <a href="https://ko-fi.com/skstussy43571">Ko-fi</a> · <a href="https://www.paypal.com/donate/?hosted_button_id=G2PU9CH6A53HU">PayPal</a>
</p>

View a single camera or a live grid in Home Assistant. Move a PTZ camera inside the video, find a recording, inspect alarms and select microphones for Audio Sentinel. Use the **full card** for all tools or a **mini card** for a compact live view.

[Bridge integration](https://github.com/skstussy/ha-hikvision-bridge) · [Configuration](#configuration) · [Troubleshooting](#troubleshooting) · [1.7.0 notes](RELEASE-1.7.0.md) · [Releases](https://github.com/skstussy/ha-hikvision-bridge-card/releases)

## Install with HACS

1. Install [HA Hikvision Bridge](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/installation.md) as an **Integration**. Restart Home Assistant, configure the recorder and open a camera entity to confirm live video.
2. Search HACS for **HA Hikvision Bridge Card**. If missing, add [this repository](https://github.com/skstussy/ha-hikvision-bridge-card) as a **Dashboard** repository using [Custom repositories](https://www.hacs.xyz/docs/faq/custom_repositories/). Download the card.
3. Hard-refresh the dashboard. Add a manual card and paste a configuration below. Keep recorder URLs and passwords out of the YAML.

**Upgrading?** Update to [Bridge 1.2.0](https://github.com/skstussy/ha-hikvision-bridge/releases) first and restart Home Assistant. Then update to Card 1.7.0 and hard-refresh each browser. Keep your existing resource and YAML. Check the loaded version in the editor.

### Manual installation

Download `ha-hikvision-bridge-card.js` from the chosen [release](https://github.com/skstussy/ha-hikvision-bridge-card/releases). Copy it to `/config/www/ha-hikvision-bridge-card.js`. Add `/local/ha-hikvision-bridge-card.js` under **Settings → Dashboards → Resources** as a **JavaScript module**. Refresh your browser. Load only one copy of the module.

## Configuration

### Full card

```yaml
type: custom:ha-hikvision-bridge-card
card_mode: full
auto_discover: true
```

Camera discovery pairs sensors with their recorder and channel. For a single recorder on a multi-recorder system, add `entry_id` using the exact value from a bridge camera in **Developer Tools → States**.

### Mini card with PTZ

```yaml
type: custom:ha-hikvision-bridge-card
card_mode: mini
auto_discover: true
show_title: false
show_camera_chips: true
show_controls: true
controls_mode: toggle
mini_camera_cycle_seconds: 60
```

Tap **PTZ** to open the pad inside the live video. Choose `controls_mode: always` to open it initially. Camera buttons wrap below the image. When idle, the mini card cycles through cameras. Reported motion can change the selected feed.

### Choose specific cameras and labels

Replace both example entity IDs with your own. Manual selection is useful when recorders share channel numbers. These aliases affect only this card.

```yaml
type: custom:ha-hikvision-bridge-card
auto_discover: false
cameras:
  - camera_entity: camera.front_yard
    name: Front yard
  - camera_entity: camera.driveway
    name: Driveway
```

### Settings

| Setting | Default | Effect |
| --- | --- | --- |
| `card_mode` | `full` | Choose `full` or `mini`. |
| `layout` / `theme` | `standard` / `auto` | Full-card spacing can be `compact`, `standard` or `expanded`. Theme can follow Home Assistant or use `light` or `dark`. |
| `show_controls` / `controls_mode` | `true` / `always` | `toggle` starts closed. Setting `show_controls` to `false` hides both the button and the pad. |
| `show_camera_chips` | `true` | Show the camera selectors. |
| `mini_camera_cycle_seconds` | `60` | Idle interval in mini mode. The editor accepts 5 to 3,600 seconds. |
| `video_fit` | `fit` | Single-camera video sizing in full and mini cards. `fit` keeps the whole picture, `fill` crops the edges, and `stretch` changes the proportions. |
| `fullscreen_hd` | `false` | Switch a single live sub-stream to the separate main-stream camera in fullscreen. Requires the bridge option below. |
| `show_quality_overlay` | `false` | Show player status and available measurements over the live video. |
| `digital_zoom` | `true` | Offer the magnifier on single-camera video. Scrolling works normally until you open it. |
| `stream_mode` / `stream_channel` | `auto` / `auto` | Follow the bridge or choose a [mode](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/streaming.md) and `main` or `sub`. Explicit `stream_channel` overrides legacy `stream_profile`. |
| `speed` / `ptz_duration` | `50` / `150` | Movement speed and pulse duration in milliseconds. |
| `show_playback_panel` / `show_alarm_dashboard` | `true` / `true` | Show the recording and alarm tools when available. |
| `show_audio_controls` / `show_audio_sentinel` | `true` / `true` | Show speaker controls and monitoring tools separately. Hiding a panel leaves backend monitoring unchanged. |
| `show_talkback` | `true` | Show the microphone button to administrators on supported live cameras. |
| `talk_mode` | `hold` | Hold to talk and release to stop. Choose `toggle` to tap once to start and again to stop. |
| `mute_during_talk` | `true` | Mute camera sound on this card while talking to reduce echo. |
| `speaker_default` | `false` | Start muted. Playback of sound depends on the active stream and browser. |

The visual editor preserves custom camera lists. Existing `lens_stop_safeguard` values are ignored because the bridge ends each timed lens pulse.

### Video sizing and stream details

Choose **Video sizing** in the card editor to set the default. Open **More → Stream details** to override it for one camera. This choice is stored in the current browser for the signed-in Home Assistant user when stable camera identity and browser storage are available. **Use default** clears it. Grid tiles and Channel Zero keep their own layouts.

Select the **magnifier** to zoom locally up to 8×, including on fixed cameras. Use the wheel, pinch or +/− to zoom and drag to pan. With the video focused, arrow keys pan and +/− adjust zoom. Select the magnification number or double-click to reset. Close the magnifier to resume normal scrolling and PTZ controls. Digital zoom never moves a camera.

**Player** shows decoded size, aspect ratio, frame rate and video bitrate. Toggle **Live stats** to keep readings on the live image after closing the panel. A dash indicates a missing measurement. Browser support varies, and a bitrate reading needs two consecutive samples. **Recorder settings** shows the selected profile and its configured limits. With variable bitrate (VBR), actual traffic can be lower than the cap.

**More → Stream mode** separates the requested mode from the browser connection. An RTSP feed from the recorder can reach the browser over WebRTC. The card confirms WebRTC only when it can read incoming video statistics from that player. **Unconfirmed** means those measurements are unavailable. Check the camera name, recorder channel and stream ID together, as entity IDs can retain old names.

**More → Stream quality** compares Sub, Main or Active profile settings without starting additional streams. A dot marks values that differ from a strict majority of reported values for that profile on the same recorder. Ties have no majority. Select a camera for its player readings.

### Automatic fullscreen HD

1. Under **Settings → Devices & services → HA Hikvision Bridge**, open the recorder options. Enable **Expose separate main-stream cameras for fullscreen HD**. Review who can access these extra camera entities.
2. Enable **Automatic fullscreen HD** in the card editor or add `fullscreen_hd: true` to the card YAML. Leave both settings off to keep the original behavior.
3. Open a single live sub-stream in fullscreen. The card uses the matching main-stream entity for this viewer only. Exiting fullscreen restores the ordinary player. If the HD camera is missing, ambiguous or fails to play, the card uses the normal feed. The grid, snapshots and recording playback do not switch.

Manual profile and mode changes still affect the shared Home Assistant camera. A fixed YAML preference applies when a camera is first selected in a card instance. Subsequent state updates respect manual changes. Leave both preferences on `auto` to follow the bridge.

## Using the full card

**System health.** Open **More → System health** to see available cameras, device response time, last poll, alarm stream, disk status, audio freshness and Sentinel load. Connection changes are local to this card session. For a visible single live player, the card checks video progress every five seconds. After 20 seconds without progress it retries up to three times with increasing delays. A minute of sustained progress restores the retry budget. Use **Retry** to try manually. Snapshot mode, playback, paused video and the grid are excluded.

**Diagnostics.** Administrators can select **Run diagnostics** to compare the recorder clock with Home Assistant and search the selected channel for clips from the last hour. A recorder clock without a time zone appears as unavailable. The checks use existing video and audio state and never enable a microphone. **Download sanitized report** exports version numbers and check results without camera names, addresses, stream URLs or raw errors.

**Event centre.** Under **More → Event centre**, choose a Home Assistant calendar day and filter by camera, event type or minimum sound confidence. The 10-second grouping applies separately to each camera. **Refresh** reads a new snapshot. Alarm messages come from the current connection and system changes from this card session. Motion and sound use the last 30 calendar days with up to 512 recent details per type per camera per day here. **Save** marks events in this card session. **Export CSV** includes all filtered rows with camera names and UTC timestamps, so treat it as private.

**Recording day.** In **Playback**, choose **Load timeline** to query the NVR without changing its source. Choose a zoom level, drag to seek or select a motion or sound marker. Previous and next navigate events. A 10-second lead is the default and can be changed for the timeline and event centre. The day uses Home Assistant time and labels use browser time. Playback still changes the shared camera source. A marker records an event and does not guarantee that footage exists.

**Cameras and grid.** Search the camera list by name or channel. The four-square button between the arrows opens the grid. Select a tile to give it priority, then press the button again to return to that feed. The speaker plays only the primary camera. A saved camera marked **Not loaded** needs a working Home Assistant entity before it can be selected.

**Optional Channel Zero.** For a compatible recorder, enable **Expose Channel Zero camera (001)** in the bridge options and choose **Grid video source → Channel Zero** in the full card editor. The single muted stream shows the entire NVR mosaic, including any cameras omitted from the card. Only use it where viewers may see every feed. Match the tile order to the recorder, then select a tile to open its individual live stream.

```yaml
grid_source: channel_zero
channel_zero_layout: "1,2,3/4,5,6/7,8,0"
```

This example is a 3×3 layout with an empty last cell. Slashes separate rows. Set `grid_source: individual` for the default grid, mixed recorders or asymmetric layouts. If the composite fails to start within 20 seconds the card falls back to separate feeds.

**PTZ.** The in-video pad covers pan, tilt, home and zoom. Speed, **Set home**, presets, focus and iris stay below the full player where supported. Return home estimates position from timed moves. Reset the reference after a preset or uncertain movement. [PTZ guide](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/ptz.md).

**Playback.** An idle playback window is blank. Choose a time in your browser's time zone and press **Play**. The panel shows loading, seeking and player state. The timeline needs known clip boundaries. The multiplier scales jump distance. **Pause** holds the last decoded frame on screen and saves the position from your player. If no frame is ready, the card tells you. Jumps use the playhead when available. The grid labels recorded feeds **Playback**. **Return to live** restores the camera source for viewers of that entity. [Playback guide](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/playback.md).

**Sentinel.** Open **Sentinel → Choose cameras** as an administrator. Choose microphones and press **Start monitoring** or **Apply selection**. Only **All cameras, including new ones** includes future channels automatically. Select a microphone to view its camera. Detected sounds appear briefly over the matching feed, including mini and grid views. Monitoring runs on Home Assistant with the dashboard closed. Use **Stop Audio Sentinel** to stop it. [Set up notifications](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/audio-sentinel.md).

**Motion history.** In the full card, open **Alarms → Motion today**. Compare all cameras, choose a day in the rolling 30-day calendar and select a detection to play from ten seconds earlier. The card flags unusually busy days once it has three comparable weekdays. This requires a bridge with the Motion today sensor. History starts after installation and recording availability depends on the NVR. If your browser pauses a loaded recording, use **Play video** to start it without sending another seek to the recorder.

**Last motion.** Open **Alarms → Selected camera** to see when the bridge last received an active motion report for that camera. A compatible bridge supplies `last_motion_at` on the Motion Alarm sensor. The time updates on repeated active reports and remains after a clear. **Idle · 30 s timeout** means the bridge received no further active report for 30 seconds and reset the alarm locally. An explicit stop clears it immediately. Older bridges omit the row. [Set up motion notifications](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/entities.md#set-up-motion-notifications).

**Alarms.** Check the connection, messages received, events applied and reported alarm states. A connected recorder can have unreported inputs. **Awaiting alarm reports** means no states have been reported for the selected camera and recorder yet. Heartbeats show connection activity and have their own count and timestamp. Expand **Recent messages** to inspect up to 50 non-heartbeat notifications across the recorder and see why a message was applied or skipped. The list resets on reconnect. Older bridge versions only provide counters. Storage health comes from a separate poll. [Understanding alarm coverage](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/entities.md).

**Debug log.** Enable **Show unified debug dashboard** in the full card editor, then open **More → Debug log**. Keep it open while reproducing an issue. The log records changes in the number of available cameras, including temporary losses. Bridge events require administrator access and debug logging in the integration options. Alarm message counts are separate from debug events.

Search or combine severity and category filters. Select an event for its details. Scrolling down pauses automatic following. Choose **Follow latest** to return to the newest event. **Copy matches** and **Download matches** include all matching events in the buffer, including older rows. **Clear card events** keeps bridge events. Review exports for private information before sharing them. Close the panel when finished to reduce browser load.

**Two-way audio.** The full and mini cards show a microphone button on a single live camera when the updated bridge reports a compatible speaker route. Open Home Assistant as an administrator over HTTPS. Hold the microphone, grant permission if prompted and speak when **Mic live** appears. If you let go during the prompt, press again. Release to stop. Switching cameras, losing window focus or reaching 60 seconds also ends talk. Only one camera per recorder can be used for talk at a time.

**Talk in Sentinel.** Select a camera tile and look for **Talk to**. Choose **Hold** to speak while pressing the button, or **Tap** to press **Start talk** once and **End talk** when finished. Wait for **Mic live** before speaking. The choice applies to this card's Talk controls until the card reloads or is reconfigured. To keep your preference, set **Talk button** in the editor or use `talk_mode: toggle` or `talk_mode: hold` in YAML. Changing the mode never starts the microphone.

If Talk stops before connecting, the card keeps the reason visible until you dismiss it or try again. If holding is difficult, select **Tap**. The camera tile shows **Talk live** during transmission. Sentinel skips speech alerts on that channel during talk and for two seconds afterward, including nearby speech. Other sounds and other cameras remain enabled. Talking leaves microphone selection and monitoring settings unchanged.

**Motion after reconnecting.** Under **Alarms → Selected camera**, **Awaiting first report** means Home Assistant is waiting for a fresh motion start or stop. Compare **Last motion** with **Stream connected** to see whether the last detection was on an earlier connection. Your daily count survives a reconnect.

**Camera speakers.** Open **More → Camera speakers** or the shortcut in **Sentinel** on the full card. The button appears when the selected recorder has compatible speaker entities and `show_talkback` is enabled. Set a low announcement level and press **Test** to play a chime through one camera. Select the desired speakers, choose a Home Assistant TTS provider, type a short message and press **Announce**. The chosen provider receives the message. Live Talk interrupts an announcement. Speakers on one recorder play in sequence.

Save up to 12 named groups and 12 messages per recorder and user in this browser. Selecting a saved item only fills the composer. Saved text stays in browser storage, so avoid sensitive content on shared devices. For shared groups and automated playback, see the [speaker setup and examples](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/entities.md#camera-speakers).

**More.** Find stream settings, camera and recorder information, storage, audio and diagnostics here. Individual monitoring under **More → Audio** is separate from recorder-wide Sentinel. Neither monitoring mode turns on the browser microphone.

### Sound preferences and history

With a compatible bridge, open **Sentinel → Choose sounds**. Search and select labels, then press **Save sounds**. There are 30 default categories and 30 additional options. **Restore defaults** resets the selection when you save. The recorder list applies to cameras without an override. Saving sounds leaves listening on or off as it was.

**Sentinel → Camera sounds** edits the selected camera. Start with the indoor or outdoor preset or choose individual sounds. Set an optional confidence percentage from 1 to 100 per sound. Blank fields follow the camera threshold. Expand **Copy to other cameras** to apply the same settings to additional channels. Use **Use recorder settings** to remove the override.

Select a microphone and open **30-day history**. Each count represents a Sentinel notification event. Select a day to review its labels and confidence scores and start available recordings ten seconds before an event. The most recent 512 details per day per camera are available, with full daily totals. A dash means no data. History begins with the updated bridge.

An **Individual session** is separate from Sentinel. Use the named camera’s **Stop monitoring** button above the diagnostics to end that session. Muting speaker playback leaves monitoring unchanged.

**Stopping…** confirms the card sent a stop request. Wait for **Off** to confirm shutdown. During monitoring, **Analysis interval** shows how often each microphone starts a new analysis window. The bridge can increase this from 480 to 975 ms under load. **Skipped audio windows** counts analysis work the recorder-wide worker could not keep up with. **Dropped audio chunks** shows losses during capture on the selected camera. Compare the last FFmpeg warning time with the last audio time to see whether audio has resumed.

## Troubleshooting

| Symptom | First check |
| --- | --- |
| No PTZ on a mini card | Choose **General → PTZ controls → Show PTZ button only** or **Show PTZ button and open pad**. Save and check a PTZ-capable live camera. |
| Configuration error after updating | Hard-refresh, verify the editor version and remove any duplicate resource after identifying the correct module. |
| Live picture keeps refreshing | Check for snapshot mode or a changing camera selection. Routine status updates should preserve the player and page position. |
| Camera list is shorter than expected | Open the missing camera in Home Assistant and check `entry_id` and availability. Check manual filters and any fixed-height container. |
| Microphones waiting or skipping windows | Check frame counts and the last audio time. Try two selected channels and compare the analysed and skipped counts one minute apart. |

Read the [bridge troubleshooting guide](https://github.com/skstussy/ha-hikvision-bridge/blob/main/docs/troubleshooting.md) or [report a card issue](https://github.com/skstussy/ha-hikvision-bridge-card/issues). Include both versions, browser, card mode and redacted YAML.

## Support and development

Run `node --check ha-hikvision-bridge-card.js` and `node --test --test-isolation=none tests/*.test.cjs` with Node.js 24. The optional browser check `node tests/stream-continuity.browser.cjs` requires Playwright and Chromium.

Supporters receive priority consideration for bug reports and feature requests. [License](LICENSE)

<p align="center">
  <strong>☕ Tip Me</strong> · <a href="https://ko-fi.com/skstussy43571">Ko-fi</a> · <a href="https://www.paypal.com/donate/?hosted_button_id=G2PU9CH6A53HU">PayPal</a>
</p>
