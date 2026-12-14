# HA Hikvision Bridge Card 1.7.0b4

- Discovered camera labels drop the trailing Info sensor suffix. For example, Front Yard Info appears as Front Yard. Explicit YAML aliases and Home Assistant entity names stay the same.
- The editor now shows the loaded card version and a single **General → PTZ controls** setting. This replaces two options that could disagree. The mini toolbar stays visible when PTZ is enabled.
- Includes the 1.7.0b3 fix for player disconnections and dashboard scroll jumps during routine state updates.

## Upgrade

Install **1.7.0b4** for **HA Hikvision Bridge Card** in HACS with prereleases enabled. Hard-refresh the dashboard. Keep your existing backend, dashboard resource and YAML.

For a mini card with a missing PTZ button, edit that card and choose **General → PTZ controls → Show PTZ button and open pad**, then save. Choose **Show PTZ button only** for a collapsed pad. Explicitly hidden controls stay hidden until you choose a visible mode. The pad requires a live camera with PTZ support.
