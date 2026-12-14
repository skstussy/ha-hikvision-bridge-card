# HA Hikvision Bridge Card 1.7.0b7

Update [HA Hikvision Bridge to 1.2.0b4](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b4) in HACS and restart Home Assistant first. Then update the card and hard-refresh the dashboard. Keep the existing resource and YAML.

- Open **Sentinel → Choose cameras** on the full card. Clear the selection, check the microphones you want and choose **Start monitoring** or **Apply selection**.
- Select **All cameras, including new ones** to include future channels automatically. Otherwise your selected channel numbers are saved across restarts.
- Check the listening count, levels and peak markers. Excluded cameras retain individual controls. The speaker can remain muted.
- If skipped windows keep increasing, start with two cameras. Compare the change in analysed and skipped counts over a minute. The timing display separates model runtime, worker wait and resume delay.

Older backends retain their existing controls. The picker appears when the backend supplies channel selection data.
