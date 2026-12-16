# HA Hikvision Bridge Card 1.7.0b18

Install [Bridge 1.2.0b15](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b15) first and restart Home Assistant. Update the card in HACS and hard-refresh Chrome with **Ctrl + Shift + R**. Keep your existing resource and YAML.

## Camera speakers

Open **More → Camera speakers** or use the shortcut in Sentinel. Select the speakers, choose a text-to-speech engine and enter a message. The provider receives the message. Saved messages and speaker groups stay in this browser. For shared groups and automations, see the [speaker guide](https://github.com/skstussy/ha-hikvision-bridge/blob/1.2.0b15/docs/entities.md#camera-speakers).

Start with a low volume and use **Test** on one camera. This plays a short sound at the camera. Check the output before sending announcements to multiple speakers.

## Talk and responsiveness

- Choose **Hold** or **Tap** in Sentinel. Tap lets you start and end a conversation without holding the mouse button. Your YAML preference applies again after reload.
- Talk stays active through ordinary dashboard focus changes. Connection failures remain visible until you dismiss them or retry.
- The card batches rapid status updates while Talk is active. Leaving the browser, switching cameras or losing access still stops the microphone.

The browser tests used simulated audio. Verify both the chime and live Talk at the camera.
