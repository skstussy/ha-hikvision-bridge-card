const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const name = "ha-hikvision-bridge-card.js";
const source = fs.readFileSync(require("node:path").join(__dirname, "..", name), "utf8");

function fixture() {
  const registry = new Map();
  const window = { clearTimeout, setTimeout, requestAnimationFrame() {} };
  vm.runInNewContext(source, {
    window, CSS: { escape: s => s }, clearTimeout, setTimeout, console, requestAnimationFrame() {}, HTMLElement: class {},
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
  return { card, calls, states, Card, window };
}

test("a delayed failure on A cannot release a new PTZ hold on B", async () => {
  const { card } = fixture();
  let fail;
  const request = new Promise((_, reject) => { fail = reject; });
  request.catch(() => {});
  card._hass.callService = () => request;
  const a = card.startMove(1, 0);
  card.selectCamera(1);
  card._hass.callService = async () => {};
  card._attachPtzReleaseListeners = () => {};
  card._handlePtzButtonDown({}, 1, 0, {});
  assert.equal(card._ptzHoldActive, true);
  fail(Error("request on A failed"));
  await Promise.resolve(a).catch(() => {});
  await new Promise(resolve => setImmediate(resolve));
  const stillHeld = card._ptzHoldActive;
  card.stopMove();
  assert.equal(stillHeld, true);
});

test("a replacement on the same recorder channel cannot inherit a correction", async () => {
  const { card, states, calls } = fixture();
  const id = "sensor.a_camera_1_info";
  states[id] = { state: "Front", attributes: { channel: "1", entry_id: "A", serial_number: "FIRST" } };
  card.hass = card._hass;
  await card.startMove(1, 0);
  states[id] = { state: "Front", attributes: { channel: "1", entry_id: "A", serial_number: "SECOND" } };
  card.hass = card._hass;
  await card.handleReturnHome();
  assert.deepEqual(calls.map(call => call.service), ["ptz"]);
});

test("a successful absolute preset invalidates old relative movement", async () => {
  const { card, calls } = fixture();
  await card.startMove(1, 0);
  await card.gotoPreset(2);
  await card.handleReturnHome();
  assert.deepEqual(calls.map(call => call.service), ["ptz", "goto_preset"]);
});

test("zoom correction preserves the original lens duration", async () => {
  const { card, calls } = fixture();
  card.config.lens_duration = 1200;
  card.config.ptz_duration = 150;
  await card.callLens("zoom", 1);
  await card.handleReturnHome();
  const correction = calls.find(call => call.service === "ptz_return_to_center");
  assert.equal(correction?.duration, calls[0].duration);
});

test("a changed speed cannot silently rewrite the correction for earlier moves", async () => {
  const { card, calls } = fixture();
  card.config.speed = 15;
  await card.startMove(1, 0);
  card.config.speed = 95;
  await card.handleReturnHome();
  const correction = calls.find(call => call.service === "ptz_return_to_center");
  if (correction) assert.equal(correction.speed, calls[0].speed);
});

test("a superseded seek that returns successfully releases pending time", async () => {
  const { card } = fixture();
  let done;
  const old = "2026-01-01T10:00:00", actual = "2026-01-01T12:00:00";
  card._hass.callService = () => new Promise(resolve => { done = resolve; });
  const pending = card.startPlayback(old);
  const current = { playback_active: true, playback_requested_time: actual };
  card.syncPlaybackState(current);
  done(); // backend returns without error when a newer request wins
  await pending;
  assert.equal(card.syncPlaybackState(current).currentTime, actual);
});

test("missing free space does not become a full disk", () => {
  const { card } = fixture();
  const summary = card.summarizeStorage({ total_capacity_mb: 1000, used_capacity_mb: 0,
    free_capacity_mb: 0, storage_health: "ok", hdds: [{ id: "1", capacity_mb: 1000, status: "ok" }] });
  assert.notEqual(summary.hdds[0].used_space_mb, 1000);
});

test("unknown alarm input coverage prevents an all-clear banner", () => {
  const { card, states } = fixture();
  const refs = {};
  for (const kind of ["motion", "videoLoss", "intrusion", "lineCrossing", "tamper"]) {
    refs[kind] = "binary_sensor." + kind;
    states[refs[kind]] = { state: "off", attributes: { entry_id: "A", channel: "1" } };
  }
  for (const role of ["alarm_stream", "disk_error", "disk_full", "alarm_input"]) {
    states["binary_sensor.garage_" + role] = { state: role === "alarm_stream" ? "on" : "off",
      attributes: { entry_id: "A", bridge_role: role } };
  }
  // A second input still has its ordinary entity ID and registry entry,
  // but its integration attributes are absent while unavailable.
  const id = "binary_sensor.garage_alarm_input_2";
  card._hass.entities = { [id]: { config_entry_id: "A" } };
  states[id] = { state: "unavailable", attributes: {} };
  const global = card.findGlobalEntities();
  const data = card._buildAlarmDashboardData(global, {}, refs);
  assert.equal(data.partial, true, data.countLabel || "Incomplete coverage was not flagged");
});

test("debug events from an earlier recorder are ignored after a switch", async () => {
  const { card } = fixture();
  const callbacks = [];
  card._hass.connection = { async subscribeMessage(fn) { callbacks.push(fn); return () => {}; } };
  card._debugOverlayOpen = true;
  card._syncDebugRuntime();
  card.selectCamera(1);
  card._syncDebugRuntime();
  callbacks[0]({ entry_id: "A", message: "Old event", event: "old" });
  await Promise.resolve();
  assert.equal(card._debugEntries.some(entry => entry.message === "Old event"), false);
});

test("a late grid player cannot mount after grid teardown", async () => {
  const { card, window } = fixture();
  let resolve;
  const host = { appendChild(el) { el.parentNode = this; } };
  card.querySelector = selector => selector.startsWith("#hik-grid-host-") ? host : null;
  card._gridMode = true;
  window.loadCardHelpers = async () => ({
    createCardElement: () => new Promise(done => { resolve = done; }),
  });
  card._mountGridStreams();
  await new Promise(done => setImmediate(done));
  assert.equal(typeof resolve, "function");
  card._gridMode = false;
  card._cleanupGridVideoCards();
  resolve({ style: {}, remove() {} });
  await new Promise(done => setImmediate(done));
  assert.equal(card._gridVideoCards.size, 0);
});

test("explicitly disabled playback stays disabled with a disk present", () => {
  const { card } = fixture();
  assert.equal(card._resolvePlaybackCapability({ storage_present: true, playback_supported: false }).supported, false);
});

test("audio confidence ignores a video-only sensor", () => {
  const { card, states } = fixture();
  states["sensor.porch_video_classifier_confidence"] = {
    attributes: { channel: "1", entry_id: "A", friendly_name: "Porch Video Classifier Confidence" }, state: "0.97" };
  const data = card._getAudioSentinelState(card.refsForChannel("1"));
  assert.notEqual(data.confidence, 0.97);
});

test("an unavailable camera with stale attributes cannot receive automatic settings", () => {
  const { card, states, Card, calls } = fixture();
  card.config.stream_mode = "snapshot";
  card.renderVideo = () => {};
  card.selectCamera(0);
  states["camera.a_camera_1"].state = "unavailable";
  Card.prototype.render.call(card);
  assert.equal(calls.length, 0);
});

test("rejection of a return requires position confirmation before another attempt", async () => {
  const { card, calls } = fixture();
  await card.startMove(1, 0);
  card._hass.callService = async (_, service) => { calls.push({ service }); throw Error("return failed"); };
  await card.handleReturnHome().catch(() => {});
  await card.handleReturnHome().catch(() => {});
  assert.equal(calls.filter(c => c.service === "ptz_return_to_center").length, 1);
});

test("Rate has an observable effect on playback or the bound seek control", async () => {
  async function probe(rate) {
    const { card, states, calls } = fixture();
    const media = { playbackRate: 1 };
    card._findNestedMediaElement = () => media;
    const attrs = states["camera.a_camera_1"].attributes;
    Object.assign(attrs, { playback_active: true, playback_requested_time: "2026-01-01T10:00:00" });
    card.syncPlaybackState(attrs);
    card._setPlaybackRate(rate);
    const handlers = {};
    card._bindPlaybackSeekHold({ addEventListener(name, fn) { handlers[name] = fn; } }, 1);
    handlers.click({ preventDefault() {} });
    await new Promise(done => setImmediate(done));
    return [media.playbackRate, calls];
  }
  assert.notDeepEqual(await probe(2), await probe(20));
});

test("separate axes keep their own confirmed duration and camera revision", async () => {
  const { card, states, calls } = fixture();
  states["camera.a_camera_1"].attributes.identity_revision = "original";
  card.config.speed = 1;
  card.config.ptz_duration = 250;
  card.config.lens_duration = 700;
  await card.startMove(1, 0);
  card.config.speed = 15;
  await card.callLens("zoom", -1);
  await card.handleReturnHome();
  const corrections = calls.filter(c => c.service === "ptz_return_to_center");
  assert.deepEqual(corrections.map(c => [c.identity_revision, c.speed, c.duration, c.state.pan, c.state.zoom]),
    [["original", 1, 250, 1, 0], ["original", 15, 700, 0, -1]]);
});

test("mixed speed on one axis requires confirmation and Set Home restores tracking", async () => {
  const { card, calls } = fixture();
  await card.startMove(1, 0);
  card.config.speed = 80;
  await card.startMove(1, 0);
  await card.handleReturnHome();
  assert.equal(calls.length, 2);
  card.handleSetHome();
  await card.startMove(1, 0);
  await card.handleReturnHome();
  assert.equal(calls.at(-1).state.pan, 1);
});

test("a delayed preset blocks Return until a new home is set", async () => {
  const { card, calls } = fixture();
  await card.startMove(1, 0);
  let complete;
  card._hass.callService = (_, service) => {
    calls.push({ service });
    if (service === "goto_preset") return new Promise(resolve => { complete = resolve; });
  };
  const preset = card.gotoPreset(3);
  const home = card.handleReturnHome();
  complete();
  await Promise.all([home, preset]);
  assert.deepEqual(calls.map(c => c.service), ["ptz", "goto_preset"]);
  assert.equal(card.getPTZState().pan, 0);
});

test("a replacement revision discards saved camera state even after explicit selection", async () => {
  const { card, states, calls } = fixture();
  const camera = states["camera.a_camera_1"].attributes;
  camera.identity_revision = "first";
  await card.startMove(1, 0);
  card.getPlaybackState().paused = true;
  camera.identity_revision = "second";
  assert.equal(card.selectedCamera, null);
  card.selectCamera(0);
  assert.equal(card.getPTZState().pan, 0);
  assert.equal(card.getPlaybackState().paused, false);
  await card.handleReturnHome();
  assert.equal(calls.length, 1);
});

test("a missing inventory member marks coverage incomplete and aliases count once", () => {
  const { card, states } = fixture();
  function recorder(id, state, attrs) {
    states["binary_sensor." + id] = { state, attributes: { entry_id: "A", ...attrs } };
  }
  recorder("events", "on", { bridge_role: "alarm_stream", alarm_inventory_available: true, alarm_input_ids: ["1", "2"] });
  recorder("renamed_input", "on", { bridge_role: "alarm_input", input_id: "1" });
  recorder("garage_alarm_input_1", "on", {});
  const refs = card.findGlobalEntities();
  assert.equal(refs.alarmInputs.length, 1);
  assert.equal(refs.inputsIncomplete, true);
  assert.equal(card._buildAlarmDashboardData(refs).activeCount, 1);
});

test("manual cameras with uncertain identity receive no automatic stream preferences", () => {
  const { card, states, calls, Card } = fixture();
  card.config.auto_discover = false;
  card.config.cameras = [{ camera_entity: "camera.a_camera_1" }];
  card.config.stream_mode = "snapshot";
  states["camera.a_camera_1"].attributes.identity_uncertain = true;
  Card.prototype.render.call(card);
  assert.equal(calls.length, 0);
});

test("unknown storage usage stays unknown in the overlay and a real zero is preserved", () => {
  const { card } = fixture();
  card._videoAccessoryPanel = "storage";
  const info = { hdds: [{ capacity_mb: 1000, status: "ok" }] };
  const partial = card.summarizeStorage(info);
  assert.equal(partial.usedRaw, null);
  assert.match(card.renderStorageSystemOverlay({}, {}, info, partial), /Usage unknown/);
  info.hdds[0].free_space_mb = 0;
  const full = card.summarizeStorage(info);
  assert.equal(full.usedRaw, 1000);
  assert.equal(full.freeRaw, 0);
  assert.match(card.renderStorageSystemOverlay({}, {}, info, full), /100% used/);
});

test("a confirmation arriving after seek completion overrides the local timestamp", async () => {
  const { card } = fixture();
  await card.startPlayback("2026-01-01T10:00:00");
  const state = card.syncPlaybackState({ playback_active: true, playback_requested_time: "2026-01-01T12:00:00" });
  assert.equal(state.pendingTime, "");
  assert.equal(state.currentTime, "2026-01-01T12:00:00");
});
