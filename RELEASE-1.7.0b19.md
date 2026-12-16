# HA Hikvision Bridge Card 1.7.0b19

Update [Bridge 1.2.0b16](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b16) first and restart Home Assistant. The bridge includes the recorder channel fix for test chimes, announcements and live Talk.

Update the card in HACS and press **Ctrl + Shift + R** in Chrome. Keep your existing dashboard resource and YAML.

- **Idle** indicates that no announcement is playing. A failed attempt now shows **Last announcement failed** with a reason and allows a retry.
- Talk distinguishes an unverified speaker route, an occupied speaker, a refused connection and a rejected audio stream.

Open **More → Camera speakers**, lower the volume on one camera and press **Test**. Once you hear the chime at that camera, try **Sentinel → Talk** and confirm that ending the call stops the microphone.
