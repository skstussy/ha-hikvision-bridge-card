# HA Hikvision Bridge Card 1.7.0b12

Update [Bridge 1.2.0b9](https://github.com/skstussy/ha-hikvision-bridge/releases/tag/1.2.0b9) first and restart Home Assistant. Update this card through HACS, hard-refresh the browser and check the loaded version in the editor. Keep your resource and YAML.

## What changed

- **Sentinel → Choose sounds** lets administrators search, select individual sounds, select all or restore the 30 defaults. Save applies the choice to the recorder without starting or stopping monitoring.
- Each microphone shows its Sentinel count when data is available. Select a microphone and open **30-day history** to see daily counts, label totals, confidence and event times. Select a recording to start ten seconds before the sound, if footage is available.
- Individual monitoring now has a named camera button above diagnostics. Microphones running independently are labelled **Individual session**. The speaker controls only audible playback.
- An FFmpeg warning no longer fills the monitoring panel. The card distinguishes current audio from an earlier warning and hides stale warnings on stopped streams.

## What to test

1. Save two sounds, reopen the picker, then try **Restore defaults → Save sounds**.
2. Open a day with a new detection. Check the recording's embedded clock against the event time. The matching bridge update handles the recorder clock conversion.
3. Start and stop one independent microphone. Check that Sentinel continues on the other selected channels.

History starts when the matching backend is installed. A dash means no observed data, and an asterisk indicates a partial day.
