# HA Hikvision Bridge Card 1.7.0b17

Install [Bridge 1.2.0b14](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b14) first and restart Home Assistant. Update this card in HACS, then hard-refresh Chrome with **Ctrl + Shift + R**. Keep your existing resource and YAML.

## Changes

- **Two-way audio** is available on supported single-camera live views in full and mini cards and from the selected camera in Sentinel. Open Home Assistant over HTTPS as an administrator. Hold the microphone until **Mic live** appears. Release to stop. You can choose tap-to-toggle or hide Talk in the editor.
- **Sentinel** highlights the transmitting channel. Speech alerts on that channel pause during Talk and for two seconds afterward, including nearby speech. Other sound labels and camera selections stay active.
- **Chrome** batches rapid audio updates so meter changes leave controls responsive. **System health** starts checking the live player even if Home Assistant created it before attaching the card to the dashboard.
- **Alarms** separates active alarms from unknown states. **Awaiting first report** means the recorder has yet to report motion for this camera on the current connection. Compare **Last motion** with **Stream connected**.

## What to test

Check Talk on a compatible camera, then release or change cameras and confirm the browser microphone stops. Verify speech alerts resume and the other microphones keep listening. After a restart, check that the first motion report updates **Motion Alarm** and that the day's count is retained.
