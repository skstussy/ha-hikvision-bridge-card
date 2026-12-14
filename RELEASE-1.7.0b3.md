# HA Hikvision Bridge Card 1.7.0b3

This card-only prerelease fixes a refresh loop that could interrupt video and scroll the dashboard back to the camera.

- Routine Home Assistant updates keep the player connected in full and mini views. Grid players stay connected while their tile arrangement stays the same.
- Unrelated state changes leave focused controls in place. Status updates preserve the dashboard scroll position while panels refresh.
- Switching cameras or changing playback modes can still start a new stream.

## Upgrade

In HACS, select **HA Hikvision Bridge Card** and install **1.7.0b3** with prereleases enabled. Hard-refresh the dashboard after the download. Keep your existing YAML and dashboard resource. This update requires no backend change or Home Assistant restart.

To check the fix, open **More → Audio**, scroll below the player and wait for several status updates. The page should stay in place. If needed, select **1.7.0b2** in HACS to roll back and hard-refresh again.
