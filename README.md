<p align="center">
  <img src="IMG/applogo-small-ha-hikvision-bridge-card.png" alt="ha-hikvision-bridge-card logo" width="500">
</p>

<h1 align="center">hikvision-bridge-card </h1>
<p align="center"><strong>Professional Lovelace control surface for ha-hikvision-bridge integration</strong></p>
<p align="center"><em>Clean dashboard controls for live view, PTZ, playback, alarms, and storage visibility.</em></p>

<p align="center">
  <a href="https://github.com/skstussy/ha-hikvision-bridge-card/releases"><img src="https://img.shields.io/github/v/release/skstussy/ha-hikvision-bridge-card?include_prereleases&sort=semver&style=for-the-badge&logo=github" alt="Latest Release"></a>
  <a href="https://img.shields.io/github/downloads/skstussy/ha-hikvision-bridge-card/latest/total?style=for-the-badge&logo=home-assistant&logoColor=white"><img src="https://img.shields.io/github/downloads/skstussy/ha-hikvision-bridge-card/latest/total?style=for-the-badge&logo=home-assistant&logoColor=white" alt="Latest Release Downloads"></a>
  <a href="https://github.com/skstussy/ha-hikvision-bridge-card"><img src="https://img.shields.io/badge/Home%20Assistant-Custom%20Card-41BDF5?style=for-the-badge&logo=home-assistant&logoColor=white" alt="Home Assistant Custom Card"></a>
  <a href="https://www.hacs.xyz/"><img src="https://img.shields.io/badge/HACS-Frontend-41BDF5.svg?style=for-the-badge&logo=home-assistant&logoColor=white" alt="HACS Frontend"></a>
</p>

<p align="center">
  <a href="https://github.com/skstussy/ha-hikvision-bridge-card"><img src="https://img.shields.io/github/stars/skstussy/ha-hikvision-bridge-card?style=social" alt="Stars"></a>
  <a href="https://github.com/skstussy/ha-hikvision-bridge-card/issues"><img src="https://img.shields.io/github/issues/skstussy/ha-hikvision-bridge-card" alt="Issues"></a>
  <a href="https://github.com/skstussy/ha-hikvision-bridge-card/releases"><img src="https://img.shields.io/github/downloads/skstussy/ha-hikvision-bridge-card/total" alt="Downloads"></a>
</p>

<p align="center">
  <a href="https://github.com/skstussy/ha-hikvision-bridge-card">Documentation</a> •
  <a href="https://github.com/skstussy/ha-hikvision-bridge-card/issues">Report Bug</a> •
  <a href="https://github.com/skstussy/ha-hikvision-bridge-card/issues">Request Feature</a>
</p>

---

## 🔥 Recent Progress Snapshot

- ✅ Unified PTZ controls for Pan, Tilt, Zoom, Focus, and Iris
- ✅ Stream Info and Stream Mode Info split into cleaner dashboard sections
- ✅ Improved Alarm Dashboard display
- ✅ Storage panel accent and tint synchronization fixes
- ✅ Better mobile-aware layout direction
- ✅ Playback controls with clip boundaries and configurable jumps
- Speaker controls for supported Home Assistant camera streams

## 🚀 Priority Support

Support this project to receive priority attention and direct influence on the roadmap.

- 🥇 Bug reports investigated first
- 🧠 Feature requests reviewed first
- 🔍 Faster feedback on your use case
- 🎯 Direct input on what gets built next

## ☕ Wall of Fame

These legends help fuel development.

- 🥇 This could be you
- 🥈 This could be you
- 🥉 This could be you

[![Ko-fi](https://img.shields.io/badge/Ko--fi-Support%20Me-ff5e5b?style=for-the-badge&logo=ko-fi&logoColor=white)](https://ko-fi.com/skstussy43571)
[![PayPal](https://img.shields.io/badge/PayPal-Donate-00457C?style=for-the-badge&logo=paypal&logoColor=white)](https://www.paypal.com/donate/?hosted_button_id=G2PU9CH6A53HU)

## What this card is

This Lovelace card provides live viewing, PTZ controls, playback and recorder information for [HA Hikvision Bridge](https://github.com/skstussy/ha-hikvision-bridge). Install the card and integration separately.

## 1.7.0b7 prerelease

With HA Hikvision Bridge 1.2.0b4, open **Sentinel → Choose cameras** to select microphones and view processing times. The saved selection applies only to that recorder.

Use the four-square button between the camera arrows to open the grid. Select
a tile and press the same button again to return to that camera. Mini cards
wrap the camera buttons into rows. Full and mini views share the in-video PTZ pad.
Speed and extra controls stay below the full player.

Open **Sentinel** on the full card to view microphone levels and the latest
detection. See the [upgrade notes](RELEASE-1.7.0b7.md).

Routine Home Assistant updates now leave the camera player connected. Status changes can
update the controls while you scroll through Audio, Alarms and other panels.
Discovered camera labels omit the trailing Info sensor suffix.

### Camera controls

In **General → PTZ controls**, select **Show PTZ button and open pad** or **Show PTZ button only**.
Choosing either option also re-enables controls hidden in older configurations.
Mini cards keep the **PTZ** button on the live toolbar. Tap it to show or hide pan,
tilt, home and zoom. With `controls_mode: always` the pad starts open. With `controls_mode: toggle`
it starts closed. Set `show_controls: false` to hide the button and pad.

On full cards, open the camera list to search by name or channel. A count such as **1/8**
means one of eight cameras is available. Saved cameras that Home Assistant has not loaded are
marked **Not loaded** and cannot be selected.

## Why this card exists

The backend integration exposes the entities, attributes, and services. This card turns those capabilities into a practical day-to-day operator interface.

It is built for users who want more than a basic camera tile:

- a cleaner PTZ workflow
- stream profile switching
- stream mode switching
- playback controls
- rich channel, stream, and DVR visibility
- a more polished and mobile-aware experience

## ✨ Features

### 🎮 Unified controls
- PTZ controls
- Zoom, Focus, and Iris controls
- Adjustable PTZ speed
- Optional controls toggle mode
- Mobile-friendly layout improvements
- Position and state visibility where available

### 🎥 Live video handling
- Live video, snapshots and recordings use Home Assistant's picture entity player.
- The stream mode selects how the backend gets video. The card does not need a recorder URL.
- Playback uses `playback_active` and `playback_requested_time` from the camera.
- Speaker audio depends on the camera stream. This backend does not provide talkback. The card never requests microphone access.

### 📼 Playback UI
- Opening Playback while idle disconnects the live view and shows a blank player. Choose **Return to live** to reconnect.
- Select a time in your browser's time zone and choose **Play**. The card sends the selected instant in UTC. The recording badge shows the last start time confirmed by Home Assistant. Editing the time field alone leaves the recording unchanged.
- The jump buttons display the effective interval. Relative jumps from legacy recordings with no time zone preserve the recorder's local time.
- The timeline appears only while playing a recording with valid start and end times from the recorder. Choose a time on the slider to seek within that clip.
- **Pause** pauses the local view. **Return to live** stops recording playback for the camera.

### 🧾 Information panels
- Camera Information
- Channel Stream Info
- Stream Mode Info
- DVR and NVR Information
- NVR Storage Info
- Alarm Dashboard

### 🎨 UI customization
- Accent color support
- Panel tint support
- Per-section visibility toggles
- Cleaner operator-focused layout
- Configurable always-visible or toggleable controls behavior

## 🧠 Design goals

This card is meant to feel like a professional control panel, not a stack of unrelated buttons.

Design goals include:

- keeping controls visually connected
- reducing clutter
- making stream switching easier to understand
- presenting diagnostics without overwhelming the main view
- making the card feel premium on both desktop and mobile

## 🚀 Installation

### Step 1 — Install the backend integration first

Install and configure [HA Hikvision Bridge](https://github.com/skstussy/ha-hikvision-bridge) first. Use a backend build that exposes `entry_id` and `channel` on the camera and sensor entities. Check those attributes in Home Assistant under Developer Tools → States. The card sends a single timed pulse for each lens action. The backend handles stopping the pulse, so the old `lens_stop_safeguard` option is ignored.

### Step 2 — Install the card

1. Copy `ha-hikvision-bridge-card.js` to the following location.

   ```text
   /config/www/ha-hikvision-bridge-card.js
   ```

2. Open **Settings → Dashboards → Resources**
3. Add a new resource:

   - **URL:** `/local/ha-hikvision-bridge-card.js`
   - **Type:** `JavaScript Module`

4. Refresh the browser

If the browser still shows an older card, hard refresh it and check that only one JavaScript resource registers the card. Run `node --test tests/compatibility.test.cjs tests/review_85_card.test.cjs tests/review_98_card.test.cjs tests/ui.test.cjs tests/review_113_card.test.cjs` from the card repository to check compatibility offline.

### Camera controls and status

- Existing YAML using `stream_profile` still selects the configured profile. An explicit `stream_channel` takes precedence, including `auto`.
- Holding a direction waits for each movement to finish. Releasing it cancels the next repeat. Grid audio follows the primary tile, and the card returns to single view when only one camera remains.

- The selected camera stays tied to its recorder. If it goes offline, choose another camera explicitly or wait for it to return. Automatic stream settings follow the selection.
- Return to center uses the speed and duration recorded for each axis and waits for pending PTZ requests. After a preset, an uncertain movement or incompatible settings on one axis, verify the live position and choose **Set Home** to reset the counters. PTZ duration is limited to 100–5,000 ms and return delay to 50–5,000 ms.
- After a camera revision changes, select the camera again to establish a fresh reference. Use the matching backend for revision checks. Return to center is an estimate based on timed movements.
- **Jump multiplier** scales the forward and backward seek buttons. With a 5-second jump and a 2× multiplier, each click moves 10 seconds. It defaults to 1× and leaves video playback speed unchanged.
- Missing space measurements display as unknown. A measured zero free space indicates a full disk.
- Alarm counts cover the selected camera and its recorder. Incomplete coverage means at least one signal is unavailable or the alarm stream is disconnected. Storage health can also be unknown.
- The audio panel shows clip duration, sample count, frames and sample rate. This action does not save a recording.

### Check alarms

Open **Alarms** on a full card. **Connected** describes the recorder event stream. Each camera alarm, disk alarm and physical input stays unknown until the bridge sees its own active or inactive report on this connection. The storage health reading comes from a separate recorder poll.

With Bridge 1.2.0b2, **Messages received** counts parsed notifications. **Events applied** counts recognized reports assigned to alarm states. Counters reset on reconnect. To verify live delivery, compare a recent event in the recorder log with the card's last event type, channel and time. No manual triggering is required.

### Verify Audio Sentinel

With a bridge that supports channel selection, open **Sentinel → Choose cameras**. Clear the selection and check the cameras you want. Choose **Start monitoring** or **Apply selection**. The listening count covers only selected channels. Use **All cameras, including new ones** to include future cameras automatically. Stop and restart monitoring to reuse the last selection. Individually started streams remain independent. Older bridges keep their existing all-camera switch.

With bridge 1.2.0b3, open **Sentinel → Enable for all cameras** to monitor the selected recorder. Each microphone shows its input level, peak marker and status. Select a microphone to view its camera. Confirmed sounds appear briefly on the matching live feed, including in mini and grid views. The speaker can stay muted. Monitoring is opt-in and continues when you close the dashboard.

For individual monitoring, open **More → Audio** on a live camera with recorder-wide monitoring off. Select **Start monitoring** only when you want the bridge to process camera audio. Confirm that **Receiving audio** appears, the sample count increases and the last audio time advances. If the input stays idle or waiting, check the selected profile for an audio track and review the Home Assistant logs. Stop monitoring before changing profiles.

Classification is a separate switch. Enable it to request analysis. **Waiting for analysis** means the selected runtime has yet to report a result. **Heuristic fallback** means the optional YAMNet model could not run and the built-in classifier was used. Previous results and sample totals may remain after stopping. The card treats a last audio timestamp more than 15 seconds away from the browser clock as stale. Keep both clocks synchronized.



## 🧠 Basic usage

With automatic discovery, the card pairs each camera with sensors from the same recorder. To limit discovery to one recorder, add `entry_id` to the card configuration using the value on a bridge camera. With `auto_discover: false`, set `camera_entity` on each item in `cameras` if recorders share a channel number. A channel number alone cannot identify a camera in that case.

A basic card configuration follows.

```yaml
type: custom:ha-hikvision-bridge-card
title: Front Yard PTZ
auto_discover: true
speed: 50

card_mode: full
layout: standard
theme: auto
controls_mode: always
accent_color: "#03a9f4"
panel_tint: 8
show_camera_info: true
show_stream_info: true
show_dvr_info: true
show_storage_info: true
show_position_info: true
```

## ⚙️ What the card can show

Depending on the entities and attributes available from the integration, the card can surface:

- current camera selection
- live stream state
- main or sub-stream choice
- stream mode selection
- RTSP or direct RTSP path preference
- playback state
- alarm stream status
- DVR or NVR identity details
- storage and disk summary
- alarm dashboard details

## 🧩 Recommended pairing

Best results come from using both repositories together:

- **integration repo** for setup, entity creation, backend logic, and services
- **card repo** for dashboard control and presentation

Together they form the complete experience.

## 📱 Layout and appearance

Existing YAML continues to work without adding settings. The visual editor updates the setting you change and preserves other options, including custom camera lists.

| Setting | Choices | Default |
| --- | --- | --- |
| `card_mode` | `full` shows the dashboard tools. `mini` keeps the camera overlay and idle cycling. | `full` |
| `layout` | `compact`, `standard` or `expanded` adjust spacing on the full card. | `standard` |
| `theme` | `auto` follows Home Assistant. Choose `light` or `dark` for a fixed appearance. | `auto` |
| `controls_mode` | `always` opens PTZ initially. `toggle` starts collapsed. | `always` |
| `show_controls` | Show the PTZ tools on full and mini cards. | `true` |

- **PTZ** groups pan, tilt, zoom, speed, home and lens controls. The counters estimate movement from commands. After an uncertain move, check the view before resetting the home reference.
- **Playback** appears when the recorder supports it. The panel uses the configured jump presets and multiplier.
- **Alarms** lists active events first and identifies incomplete coverage.
- **More** contains stream selectors, camera details, audio, storage and diagnostics. Expand **Diagnostics** for version information.
- Use Tab to move between controls and Escape to close a tool. Active playback remains accessible until you choose **Return to live**. The card respects reduced-motion preferences.

## 📌 Roadmap / backlog

### Audio controls
- Microphone controls
- Walkie-talkie UI

### PTZ control refinement
- Continue refining the single control element
- Improve mobile layout stability and overall polish
- Consider Lit-based interaction upgrades where useful

### Smart features
- Surface future auto-tracking features from the backend
- Improve event-driven UI feedback

## 📌 Notes

- Functionality depends on the backend integration exposing the expected entities and attributes
- Some stream modes depend on your Home Assistant environment and supporting components
- Direct WebRTC workflows may need a compatible WebRTC resource in the dashboard stack
- Exact behavior can vary based on DVR, camera model, stream setup, and firmware quirks

## 🙌 Final note

This card is meant to make the Hikvision PTZ integration feel complete inside Home Assistant.

If the backend makes the system work, this card makes it pleasant to use.
