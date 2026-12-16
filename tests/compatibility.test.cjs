// Run with node --test tests/compatibility.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { runInNewContext } = require("node:vm");

const source = readFileSync(resolve(__dirname, "../ha-hikvision-bridge-card.js"), "utf8");
function fixture() {
  const elements = new Map();
  const calls = [], players = [], timers = [];
  const window = {
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {},
    requestAnimationFrame() {},
    loadCardHelpers: async () => ({
      createCardElement(config) { players.push(config); return {}; },
    }),
  };
  runInNewContext(source, {
    HTMLElement: class {},
    customElements: { get: n => elements.get(n), define: (n, cls) => elements.set(n, cls) },
    window, console, clearTimeout, setTimeout: window.setTimeout,
    navigator:{mediaDevices:{getUserMedia:()=>calls.push("microphone")}},
  });
  const Card = elements.get("ha-hikvision-bridge-card");
  const card = new Card();
  const noop = () => {};
  const host = { appendChild(el) { el.parentNode = this; } };
  Object.assign(card, {
    querySelector: sel => sel === "#hikvision-video-host" ? host : null,
    querySelectorAll: () => [],
    render: noop, _pushTraceDebug: noop, _pushDebug: noop, _getDebugCameraSnapshot: noop,
    _cleanupVideoCard: noop, _observeMediaElement: noop, _syncMediaAudio: noop,
  });
  card.setConfig({ lens_stop_safeguard: true, stream_mode: "webrtc_direct" });
  const states = {};
  for (const entry_id of ["A", "B"]) {
    const id = entry_id.toLowerCase() + "_camera_1";
    const attrs = { channel: "1", entry_id, online: true, ptz_supported: true };
    states["camera." + id] = { attributes: { ...attrs, stream_mode: "webrtc_direct" }, state: "idle" };
    states["sensor." + id + "_info"] = { attributes: attrs, state: entry_id };
    states["binary_sensor." + id + "_motion_alarm"] = { attributes: attrs, state: entry_id === "B" ? "on" : "off" };
  }
  card._hass = {
    states,
    async callService(domain, service, data) {
      assert.equal(domain, "ha_hikvision_bridge");
      calls.push({ service, ...data });
    },
  };
  card.selected = 1;
  return { card, calls, players, states, timers, Card };
}

test("camera, sensors, grid, motion and local state distinguish repeated channel numbers", () => {
  const { card } = fixture();
  const [a, b] = card.cameras;
  card._hass.states = Object.fromEntries(Object.entries(card._hass.states).reverse());
  assert.equal(card.selectedCamera.entry_id, "B");
  assert.equal(card.refsForChannel(b).camera, "camera.b_camera_1");
  assert.equal(card.refsForChannel(b).info, "sensor.b_camera_1_info");
  assert.equal(card.refsForChannel(a).motion, "binary_sensor.a_camera_1_motion_alarm");
  assert.deepEqual([...card._getMotionActiveChannels()], [card._cameraKey(b)]);
  assert.equal(card._renderGridView().split('data-grid-focus="').length, 3);
  card.getPTZState(b).pan = 3;
  card.getPlaybackState(b).paused = true;
  assert.equal(card.getPTZState(a).pan, 0);
  assert.equal(card.getPlaybackState(a).paused, false);
});

test("manual cameras and recorder filters reject ambiguous or stale selections", () => {
  const { card, states } = fixture();
  card.config.auto_discover = false;
  card.config.cameras = [{ channel: "1" }];
  assert.equal(card.cameras.length, 0);
  card.config.entry_id = "B";
  assert.equal(card.selectedCamera.camera_entity, "camera.b_camera_1");
  const cam = card.selectedCamera;
  states[cam.camera_entity].attributes.entry_id = "A";
  assert.throws(() => card._channelTarget(cam), /recorder/);
  assert.equal(card.cameras.length, 0);
});

test("movement, lens, preset, return home and audio use the selected recorder", async () => {
  const { card, calls } = fixture();
  card.startMove(1, 0);
  await card.callLens("focus", 1);
  await card.handleReturnHome();
  // A preset invalidates relative history. Verify the return route first.
  await card.gotoPreset(1);
  await card.handleReturnHome();
  await card._callAudioSentinelService("audio_start_stream", { entry_id: "A", channel: "2" });
  assert.deepEqual(calls.map(c => c.service), ["ptz", "focus", "ptz_return_to_center", "goto_preset", "audio_start_stream"]);
  assert.ok(calls.every(c => c.channel === "1" && c.entry_id === "B"));
});

test("legacy safeguard cannot send a delayed zero-duration command", async () => {
  const { card, calls, timers } = fixture();
  await card.executeLensPulse("iris", -1, { duration: 0 });
  await card.executeLensPulse("focus", 0);
  await card.executeLensPulse("zoom", 1, { duration: 8000 });
  assert.deepEqual(calls.map(c => c.duration), [1, 5000]);
  assert.equal(timers.length, 0);
});

test("refocus cannot apply the second pulse to a different recorder", async () => {
  const { card, calls, timers } = fixture();
  const pending = card.handleRefocus();
  await new Promise(resolve => setImmediate(resolve));
  card.selected = 0;
  timers.shift()();
  await pending;
  assert.deepEqual(calls.map(c => c.entry_id), ["B"]);
});

test("playback detection and seek need only public attributes", async () => {
  const { card, states, calls } = fixture();
  const attrs = states["camera.b_camera_1"].attributes;
  Object.assign(attrs, { playback_active: true, playback_requested_time: "2026-01-01T13:05:01" });
  assert.equal(card.formatPlaybackIndicatorState(attrs).running, true);
  await card.seekPlayback(1);
  assert.deepEqual(calls, [{ service: "playback_seek", entity_id: "camera.b_camera_1", timestamp: "2026-01-01T13:05:02" }]);
  card.selected = 0;
  await card.seekPlayback(1);
  assert.equal(calls.length, 1);
  assert.equal(card.getPlaybackState().lastSeekAt > 0, true);
});

test("live, snapshot and successive recordings use the Home Assistant camera player", async () => {
  const { card, players } = fixture();
  const id = "camera.b_camera_1";
  await card.renderVideo(id, "webrtc_direct");
  await card.renderVideo(id, "snapshot");
  await card.renderVideo(id, "snapshot", true, false, "time1");
  await card.renderVideo(id, "snapshot", true, false, "time2");
  assert.deepEqual(players.map(c => c.camera_view), ["live", "auto", "live", "live"]);
  assert.ok(players.every(c => c.type === "picture-entity" && c.entity === id && !("url" in c)));
  assert.doesNotMatch(source, /playback_uri|rtsp_direct_url|webrtc_url/);
});

test("voice encoding matches G.711 silence, signed half scale and saturation", () => {
  const encode = runInNewContext(source.slice(source.indexOf("function hikEncodeVoice"),source.indexOf("class HikvisionPTZCard")) + "\nhikEncodeVoice", {btoa});
  const samples = [-1,-0.5,0,0.5,1];
  assert.deepEqual([...Buffer.from(encode(samples,"g.711ulaw"),"base64")],[0,15,255,143,128]);
  assert.deepEqual([...Buffer.from(encode(samples,"g.711alaw"),"base64")],[42,58,213,165,170]);
});

test("talkback requires an administrator, a known codec and a current live camera", () => {
  const {card,states} = fixture();
  card.isConnected=true;
  card._hass.callWS=async()=>{};
  const a = states["camera.b_camera_1"].attributes;
  Object.assign(a,{talkback_supported:true,identity_revision:"revision",talkback_codec:"g.711alaw"});
  card.selected=1;
  assert.equal(card._supportsTalkback(),false);
  card._hass.user={is_admin:true};
  assert.equal(card._supportsTalkback(),true);
  for (const change of [{talkback_codec:"unknown"},{identity_revision:null},{playback_active:true},{identity_uncertain:true}]) {
    states["camera.b_camera_1"].attributes={...a,...change};
    assert.equal(card._supportsTalkback(),false);
    states["camera.b_camera_1"].attributes=a;
  }
  card.config.show_talkback=false;
  assert.equal(card._supportsTalkback(),false);
});

test("unsupported talkback never requests a microphone or signs a socket", async () => {
  const { card, calls } = fixture();
  card.isConnected = true;
  card._hass.user = {is_admin:true};
  card._hass.callWS = msg => calls.push(msg);
  assert.equal(card._supportsTalkback(), false);
  await card._setTalkActive(true);
  assert.equal(card._talkRequested, false);
  assert.equal(calls.length, 0);
  assert.doesNotMatch(source, /auth\/sign_path|new WebSocket/);
});

test("full card renders a camera without any stream URL", () => {
  const { card, Card } = fixture();
  card.renderVideo = () => {};
  card.querySelector = () => null;
  Card.prototype.render.call(card);
  assert.match(card.innerHTML, /hikvision-video-host/);
  assert.doesNotMatch(card.innerHTML, /id="hik-mini-talk-toggle"|id="talk-btn"/);
});
