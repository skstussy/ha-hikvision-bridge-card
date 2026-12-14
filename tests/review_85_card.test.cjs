const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require("node:path").join(__dirname, "..", "ha-hikvision-bridge-card.js"), "utf8");

function fixture() {
  const registry = new Map();
  const window = { clearTimeout, setTimeout, requestAnimationFrame() {} };
  vm.runInNewContext(source, {
    window, clearTimeout, setTimeout, console, requestAnimationFrame() {}, HTMLElement: class {},
    customElements: { get: n => registry.get(n), define: (n, c) => registry.set(n, c) },
  });
  const Card = registry.get("ha-hikvision-bridge-card");
  const card = new Card(), calls = [], states = {};
  const noop = () => {};
  Object.assign(card, {
    querySelector: () => null, querySelectorAll: () => [], render: noop,
    _queueRender: noop, _pushDebug: noop, _pushTraceDebug: noop,
  });
  card.setConfig({ debug: { enabled: true } });
  for (const entry_id of ["A", "B"]) {
    const attributes = { entry_id, channel: "1", online: true, ptz_supported: true, stream_mode: "rtsp" };
    states["camera." + entry_id.toLowerCase() + "_camera_1"] = { attributes, state: "idle" };
  }
  card._hass = {
    states, async callService(domain, service, data) { calls.push({ service, ...data }); },
  };
  return { card, calls, states, Card };
}

test("selected recorder stays selected when a preceding camera comes online", () => {
  const { card, states, calls } = fixture();
  states["camera.a_camera_1"].attributes.online = false;
  card.selectCamera(0);
  assert.equal(card.selectedCamera.camera_entity, "camera.b_camera_1");
  states["camera.a_camera_1"].attributes.online = true;
  card.gotoPreset(1);
  assert.equal(calls[0]?.entry_id, "B");
});

test("automatic stream configuration does not spill over to the returning recorder", () => {
  const { card, states, calls, Card } = fixture();
  states["camera.a_camera_1"].attributes.online = false;
  card.config.stream_mode = "snapshot";
  card.renderVideo = () => {};
  card.selectCamera(0);
  Card.prototype.render.call(card);
  assert.equal(calls[0]?.entity_id, "camera.b_camera_1");
  states["camera.a_camera_1"].attributes.online = true;
  Card.prototype.render.call(card);
  assert.deepEqual(calls.map(c => c.entity_id), ["camera.b_camera_1"]);
});

test("a rejected move cannot generate a compensating return-home request", async () => {
  const { card, calls } = fixture();
  const reject = Promise.reject(new Error("move refused"));
  reject.catch(() => {}); // The caller must also handle an unawaited service rejection.
  card._hass.callService = (domain, service, data) => {
    calls.push({ service, ...data });
    return service === "ptz" ? reject : Promise.resolve();
  };
  await Promise.resolve(card.startMove(1, 0)).catch(() => {});
  await card.handleReturnHome();
  assert.deepEqual(calls.map(c => c.service), ["ptz"]);
});

test("an unavailable motion signal is not a confirmed idle state", () => {
  const { card, states } = fixture();
  const id = "binary_sensor.a_camera_1_motion_alarm";
  states[id] = { attributes: { entry_id: "A", channel: "1" }, state: "unavailable" };
  const refs = card.refsForChannel("1");
  assert.equal(refs.motion, id);
  const data = card._buildAlarmDashboardData({}, {}, refs);
  assert.notEqual(data.cameraAlarmRows[0].value, "Idle");
});

test("the recorder disk error alarm is detected without an nvr token in the name", () => {
  const { card, states } = fixture();
  const id = "binary_sensor.garage_disk_error_alarm";
  states[id] = { attributes: { entry_id: "A", friendly_name: "Garage Disk Error Alarm" }, state: "on" };
  assert.equal(card.findGlobalEntities().diskError, id);
});

test("unknown disk health stays unknown with no live observations", () => {
  const { card } = fixture();
  const info = { storage_health: "unknown", disk_count: 0, healthy_disks: 0, failed_disks: 0,
    hdds: [], storage_present: false, playback_supported: false, storage_info_supported: false };
  assert.equal(card.summarizeStorage(info).health.toLowerCase(), "unknown");
});

test("an audio label is not taken from the video classifier", () => {
  const { card, states } = fixture();
  for (const kind of ["video", "audio"]) {
    const id = "sensor.porch_" + kind + "_classifier_label";
    states[id] = { attributes: { channel: "1", entry_id: "A",
      friendly_name: "Porch " + kind + " classifier label" }, state: kind === "video" ? "person" : "ambient" };
  }
  const refs = card.refsForChannel("1");
  assert.equal(card._getAudioSentinelState(refs).label, "ambient");
});

test("a failed seek and Stop do not mask another client's confirmed playback time", async () => {
  const { card } = fixture();
  card._hass.callService = async (_, service) => {
    if (service === "playback_seek") throw Error("no connection");
  };
  await assert.rejects(card.startPlayback("2026-01-01T10:00:00"));
  await card.stopPlayback();
  const state = card.syncPlaybackState({ playback_active: true, playback_requested_time: "2026-01-01T13:00:00" });
  assert.equal(state.currentTime, "2026-01-01T13:00:00");
});

function debugFixture() {
  const { card } = fixture();
  const subscriptions = [];
  card._hass.connection = {
    async subscribeMessage(callback, message) {
      const record = { callback, message, active: true };
      subscriptions.push(record);
      return () => { record.active = false; };
    },
  };
  card._debugOverlayOpen = true;
  card._syncDebugRuntime();
  return { card, subscriptions };
}

test("debug events follow the Home Assistant websocket callback contract", () => {
  const { card, subscriptions } = debugFixture();
  subscriptions[0].callback({ id: "dbg-42", event: "audio_enabled", category: "audio",
    message: "Audio enabled", entry_id: "A", camera_id: "1", source: "backend" });
  assert.equal(card._debugEntries.at(-1)?.message, "Audio enabled");
});

test("closing the debug panel releases the asynchronous subscription", async () => {
  const { card, subscriptions } = debugFixture();
  await Promise.resolve();
  card._debugOverlayOpen = false;
  card._syncDebugRuntime();
  await Promise.resolve();
  assert.equal(subscriptions.filter(s => s.active).length, 0);
});

test("explicit false playback support overrides storage metadata", () => {
  const { card } = fixture();
  assert.equal(card._resolvePlaybackCapability({ storage_present: true, playback_supported: false }).supported, false);
});

test("inactive motion is displayed as idle when the sensor explicitly reports off", () => {
  const { card, states } = fixture();
  states["binary_sensor.motion"] = { state: "off" };
  const data = card._buildAlarmDashboardData({}, {}, { motion: "binary_sensor.motion" });
  assert.equal(data.cameraAlarmRows[0].value, "Idle");
});

test("an observed active camera alarm cannot yield a zero alarm count", () => {
  const { card, states } = fixture();
  states["binary_sensor.motion"] = { state: "on" };
  const data = card._buildAlarmDashboardData({}, {}, { motion: "binary_sensor.motion" });
  assert.equal(data.activeCameraEvents.length, 1);
  assert.ok(data.activeCount >= 1, "Active alarms shows " + data.activeCount);
});

test("the clip summary is requested and returned to the panel", async () => {
  const { card } = fixture();
  const summary = { samples: 16000, frames: 10, seconds: 1, sample_rate: 16000 };
  let requested;
  card._hass.callService = async (...args) => {
    requested = args[5];
    return { response: summary };
  };
  const result = await card._callAudioSentinelService("audio_capture_clip");
  assert.ok(requested && result, "No response requested or returned for the summary-only service");
});

test("editor-accepted timings fit the backend service schemas", async () => {
  const { card, calls } = fixture();
  card.config.ptz_duration = 5500;
  card.config.return_step_delay = 25;
  card.startMove(1, 0);
  await card.handleReturnHome();
  assert.ok(calls.every(c => c.duration <= 5000 && (c.step_delay == null || c.step_delay >= 50)),
    JSON.stringify(calls.map(c => [c.service, c.duration, c.step_delay])));
});

test("a late debug subscription is released after the panel closes", async () => {
  const { card } = fixture();
  let registered, closed = 0;
  card._hass.connection = { subscribeMessage: () => new Promise(done => { registered = done; }) };
  card._debugOverlayOpen = true;
  card._syncDebugRuntime();
  card._debugOverlayOpen = false;
  card._syncDebugRuntime();
  registered(() => { closed++; });
  await new Promise(done => setImmediate(done));
  assert.equal(closed, 1);
});

test("a delayed rejection cannot clear a newer seek to the same second", async () => {
  const { card } = fixture();
  const time = "2026-01-01T10:00:00";
  let rejectFirst;
  card._hass.callService = () => new Promise((_, fail) => { rejectFirst = fail; });
  const first = card.startPlayback(time);
  card._hass.callService = async () => {};
  await card.startPlayback(time);
  rejectFirst(Error("superseded"));
  await assert.rejects(first);
  assert.equal(card.getPlaybackState().pendingTime, time);
});

test("loss of the PTZ target prevents a queued return on the next recorder", async () => {
  const { card, states, calls } = fixture();
  let finish;
  card._hass.callService = (_, service) => {
    calls.push(service);
    if (service === "ptz") return new Promise(done => { finish = done; });
  };
  const cam = card.selectedCamera;
  const move = card.startMove(1, 0);
  const home = card.handleReturnHome();
  states[cam.camera_entity].attributes.online = false;
  finish();
  await Promise.all([move, home]);
  assert.equal(card.selectedCamera, null);
  card.selectCamera(0);
  assert.equal(card.selectedCamera.camera_entity, "camera.b_camera_1");
  assert.equal(card.getPTZState().pan, 0);
  assert.deepEqual(calls, ["ptz"]);
});

test("clip statistics appear in the audio panel and stay with the selected camera", async () => {
  const { card } = fixture();
  card._hass.callService = async () => ({
    response: { seconds: 1, samples: 16000, frames: 10, sample_rate: 16000 },
  });
  card._videoAccessoryPanel = "audio_console";
  await card._requestClipSummary();
  const panel = () => card._renderAudioConsoleOverlay(card.refsForChannel("1"));
  assert.match(panel(), /16000 samples/);
  card.selectCamera(1);
  assert.doesNotMatch(panel(), /16000 samples/);
});

test("a rejected clip summary shows permission guidance", async () => {
  const { card } = fixture();
  card._hass.callService = async () => { throw Error("internal detail"); };
  card._videoAccessoryPanel = "audio_console";
  await card._requestClipSummary();
  const panel = card._renderAudioConsoleOverlay(card.refsForChannel("1"));
  assert.match(panel, /administrator access/);
  assert.doesNotMatch(panel, /internal detail/);
});

test("renamed alarm entities and the last event are scoped to the selected recorder", () => {
  const { card, states } = fixture();
  for (const entry_id of ["B", "A"]) {
    states["binary_sensor.renamed_" + entry_id.toLowerCase()] = { state: "on",
      attributes: { entry_id, bridge_role: "alarm_stream", last_event_type: "motion", last_event_channel: "17" } };
  }
  const refs = card.findGlobalEntities();
  assert.equal(refs.alarmStream, "binary_sensor.renamed_a");
  const data = card._buildAlarmDashboardData(refs, {}, {});
  assert.equal(data.partial, true);
  assert.match(JSON.stringify(data), /17/);
});
