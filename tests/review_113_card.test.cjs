const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const name = "ha-hikvision-bridge-card.js";
const source = fs.readFileSync(require("node:path").join(__dirname, "..", name), "utf8");

function fixture() {
  const registry = new Map();
  const window = { clearTimeout, setTimeout() { return 1; }, requestAnimationFrame() {} };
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
  card.setConfig({ debug: { enabled: false } });
  for (const entry_id of ["A", "B"]) {
    const attributes = { entry_id, channel: "1", online: true, ptz_supported: true, stream_mode: "rtsp" };
    states["camera." + entry_id.toLowerCase() + "_camera_1"] = { attributes, state: "idle" };
  }
  card._hass = {
    states, async callService(domain, service, data) { calls.push({ service, ...data }); },
  };
  return { card, calls, states, Card, window };
}

// Offline acceptance checks for the post-polish review. No physical actions.
const flush = () => new Promise(resolve => setImmediate(resolve));
function markup(card, Card) {
  Card.prototype.render.call(card);
  return card.innerHTML.split("</style>").pop();
}

test("PTZ hold cannot queue several movements behind a slow first response", async () => {
  const {card,window} = fixture();
  const pending = [], ticks = [];
  window.setTimeout = fn => ticks.push(fn);
  window.clearTimeout = () => {};
  card._attachPtzReleaseListeners = () => {};
  card._hass.callService = () => new Promise(resolve => pending.push(resolve));
  card._handlePtzButtonDown({},1,0,{});
  for (let i=0; i<3; i++) ticks.shift()?.();
  card.stopMove();
  pending.forEach(done => done());
  await flush();
  assert.equal(pending.length,1,"Several pulses submitted before the first had completed");
});

test("Return home cannot be followed by a leftover refocus pulse", async () => {
  const {card,window,calls} = fixture();
  let finishDelay;
  window.setTimeout = fn => { finishDelay = fn; };
  const operation = card.handleRefocus();
  await flush();
  assert.equal(calls[0].service,"zoom");
  const returning = card.handleReturnHome();
  await flush();
  finishDelay();
  await Promise.all([operation,returning]);
  assert.equal(card.getPTZState().zoom,0,JSON.stringify(calls));
});

test("one physical alarm entity cannot stand in for two types and report all clear", () => {
  const {card,states} = fixture();
  for (const role of ["alarm_stream","disk_error","disk_full"]) {
    states["binary_sensor.nvr_" + role] = {state: role === "alarm_stream" ? "on" : "off",
      attributes:{entry_id:"A",bridge_role:role,alarm_inventory_available:true,alarm_input_ids:[]}};
  }
  // Existing entity ID kept after a rename. The backend key says video loss.
  for (const kind of ["video_loss","intrusion","line_crossing","tamper"]) {
    const suffix = kind === "video_loss" ? "motion" : kind;
    states["binary_sensor.a_camera_1_" + suffix + "_alarm"] = {state:"off",
      attributes:{entry_id:"A",channel:"1",alarm_key:kind+"_1"}};
  }
  const refs = card.refsForChannel(card.selectedCamera);
  const data = card._buildAlarmDashboardData(card.findGlobalEntities(),{},refs);
  assert.equal(data.partial,true,JSON.stringify([refs.motion,refs.videoLoss,data.countLabel]));
});

test("snapshot filename stays bound to the captured image when selection changes", async () => {
  const {card,states} = fixture();
  states["camera.a_camera_1"].attributes.friendly_name = "Driveway";
  states["camera.b_camera_1"].attributes.friendly_name = "Garden";
  card.selected = 0;
  let finish, name;
  card._captureSnapshotBlob = () => new Promise(resolve => { finish=resolve; });
  card._downloadBlob = (_,prefix) => { name=prefix; };
  const capture = card._takeSnapshot();
  card.selectCamera(1);
  finish({type:"image/png"});
  await capture;
  assert.ok(!name || name==="Driveway","Driveway image saved as "+name);
});

test("the focused grid tile owns audio on entry and after the motion override ends", () => {
  const {card} = fixture();
  card._gridMode = true;
  card._speakerEnabled = true;
  card.selected = 0;
  const [a,b] = card.cameras.map(cam => card._cameraKey(cam));
  const left = {}, right = {};
  card._gridVideoCards.set(a,left);
  card._gridVideoCards.set(b,right);
  card._findNestedMediaElement = x => x;
  const check = () => {
    card._renderGridView();
    card._updateGridAudioFocus();
    return [left.muted,right.muted];
  };
  const initial = check();
  card._gridFocusChannel = b;
  card._gridMotionFocusUntil = Date.now()-1;
  assert.deepEqual([initial,check()],[[false,true],[false,true]]);
});

test("grid has an exit after losing the second camera", () => {
  const {card,states,Card} = fixture();
  card.selected = 0;
  card._gridMode = true;
  for (const item of Object.values(states)) item.attributes.ptz_supported = false;
  states["camera.b_camera_1"].state="unavailable";
  const html=markup(card,Card);
  assert.ok(html.includes("hikvision-video-host") || html.includes("hik-overlay-grid-toggle"),
    "Single tile grid has no exit and no single-camera controls");
});

test("an old failed live player cannot overwrite a newer successful player", async () => {
  const {card,window} = fixture();
  const host = {appendChild(child){this.child=child;},set innerHTML(value){this.child=null;this.html=value;}};
  const requests = [];
  card.querySelector = s => s==="#hikvision-video-host" ? host : null;
  card._observeMediaElement = card._syncMediaAudio = () => {};
  window.loadCardHelpers = async () => ({createCardElement: () => new Promise((ok,fail) => requests.push({ok,fail}))});
  const first=card.renderVideo("camera.a_camera_1","rtsp");
  await flush();
  const second=card.renderVideo("camera.a_camera_1","rtsp");
  await flush();
  const current = {};
  requests.at(-1).ok(current);
  if (requests.length>1) {
    await second;
    requests[0].fail(new Error("stale setup"));
  }
  await Promise.all([first,second]);
  assert.equal(host.child,current,host.html);
});

test("legacy stream_profile from YAML selects the same profile as the editor", () => {
  const {card,Card,calls} = fixture();
  card.setConfig({stream_profile:"sub"});
  markup(card,Card);
  assert.ok(calls.some(call => call.service==="set_stream_profile" && call.profile==="sub"),
    "configured profile resolved as "+card._getConfiguredStreamChannel());
});

test("timeline selection is unambiguous for a remote browser in another time zone", async t => {
  const prior = process.env.TZ;
  t.after(() => { if (prior == null) delete process.env.TZ; else process.env.TZ = prior; });
  process.env.TZ = "UTC";
  const {card,Card,states,calls} = fixture();
  const start = "2026-12-10T09:00:00Z", end = "2026-12-10T10:00:00Z";
  Object.assign(states["camera.a_camera_1"].attributes,{playback_active:true,
    playback_clip_start_time:start,playback_clip_end_time:end,playback_requested_time:start});
  let change;
  const timeline = {addEventListener(event,fn){if(event==="change") change=fn;}};
  card.querySelector = s => s==="#hc-timeline" ? timeline : null;
  markup(card,Card);
  const time = Date.parse(start)+60000;
  change({target:{value:String(time)}});
  await flush();
  const sent = calls.find(c=>c.service==="playback_seek").timestamp;
  // Model the coordinator's naive-time fallback for a Johannesburg HA installation.
  const interpreted = Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(sent) ? sent : sent+"+02:00");
  assert.equal(interpreted,time,sent+" interpreted as "+new Date(interpreted).toISOString());
});

test("uncommitted playback edit cannot relabel the displayed recording", () => {
  const {card,states,Card} = fixture();
  Object.assign(states["camera.a_camera_1"].attributes,{playback_active:true,playback_requested_time:"2026-12-10T09:00:00"});
  const state = card.getPlaybackState();
  state.pendingTime = state.currentTime = "2026-12-10T15:00:00";
  const badge = markup(card,Card).match(/class="hc-feed recorded">([^<]+)/)?.[1];
  assert.ok(badge?.includes("09:00:00"), "Feed badge while still playing 09:00: "+badge?.trim());
});

test("mini layout suppresses home and playback panels but keeps snapshots", () => {
  const {card,Card} = fixture();
  card.setConfig({card_mode:"mini"});
  const html = markup(card,Card);
  assert.ok(html.includes("hik-mini-snapshot") && !html.includes("hc-nav"));
});

test("disabled alarm dashboard cannot remain open after a configuration edit", () => {
  const {card,Card} = fixture();
  card._videoAccessoryPanel="alarm";
  card.setConfig({show_alarm_dashboard:false});
  const html = markup(card,Card);
  assert.ok(!html.includes("hik-alarm-terminal-body") && !html.includes("hik-overlay-alarm-toggle"));
});

test("ambiguous explicit alarms stay unresolved until one source remains", () => {
  const { card, states } = fixture();
  for (const suffix of ["motion_alarm", "duplicate"]) {
    states["binary_sensor.a_camera_1_" + suffix] = {
      state: "off", attributes: { entry_id: "A", channel: "1", alarm_key: "motion_1" }
    };
  }
  assert.ok(!card.refsForChannel(card.selectedCamera).motion);
  delete states["binary_sensor.a_camera_1_duplicate"];
  assert.equal(card.refsForChannel(card.selectedCamera).motion, "binary_sensor.a_camera_1_motion_alarm");
});

test("a settled hold repeats once and a released timer cannot submit again", async () => {
  const { card, calls, window } = fixture();
  const timers = [];
  window.setTimeout = (fn, delay) => timers.push({ fn, delay });
  card._attachPtzReleaseListeners = () => {};
  card._handlePtzButtonDown({}, 1, 0, {});
  await flush();
  assert.equal(calls.length, 1);
  const first = timers.shift();
  assert.ok(first.delay >= card.getPTZRepeatDelay());
  first.fn();
  await flush();
  assert.equal(calls.length, 2);
  card.stopMove();
  timers.shift().fn();
  assert.equal(calls.length, 2);
});

test("changing camera during refocus cancels the delayed zoom", async () => {
  const { card, calls, window } = fixture();
  let wake;
  window.setTimeout = fn => { wake = fn; return 1; };
  const pending = card.handleRefocus();
  await flush();
  card.selectCamera(1);
  wake();
  await pending;
  assert.equal(calls.length, 1);
});

test("switching from an existing player to grid preserves primary audio for late media", async () => {
  const { card, Card, window } = fixture();
  card._videoCard = { remove() {} };
  card._speakerEnabled = card._gridMode = true;
  markup(card, Card);
  const hosts = new Map();
  for (const cam of card.cameras) {
    hosts.set("#hik-grid-host-" + card._cameraKey(cam), { appendChild(child) { child.parentNode = this; } });
  }
  card.querySelector = selector => hosts.get(selector) || null;
  window.loadCardHelpers = async () => ({ createCardElement: () => ({ style: {}, remove() {} }) });
  card._findNestedMediaElement = player => player.media;
  await card._mountGridStreams();
  try {
    const [first, second] = [...card._gridVideoCards.values()];
    first.media = { muted: true };
    second.media = { muted: false };
    await new Promise(resolve => setTimeout(resolve, 310));
    assert.deepEqual([first.media.muted, second.media.muted], [false, true]);
  } finally {
    card._cleanupGridVideoCards();
  }
});

test("a UTC recording keeps the same instant on resume and across a repeated local hour", async t => {
  const prior = process.env.TZ;
  t.after(() => { if (prior == null) delete process.env.TZ; else process.env.TZ = prior; });
  process.env.TZ = "America/New_York";
  const { card, calls, states } = fixture();
  const confirmed = "2026-11-01T06:15:00Z";
  const attrs = states["camera.a_camera_1"].attributes;
  Object.assign(attrs, { playback_active: true, playback_requested_time: confirmed });
  card.syncPlaybackState(attrs);
  await card.resumePlayback();
  card.syncPlaybackState(attrs);
  await card.seekPlayback(1);
  assert.deepEqual(calls.map(x => Date.parse(x.timestamp)), [Date.parse(confirmed), Date.parse(confirmed) + 1000]);
});

test("a manual local time is sent with an explicit time zone", async () => {
  const { card, calls } = fixture();
  const local = "2026-05-11T13:26:01";
  card.getPlaybackState().pendingTime = card.getPlaybackState().currentTime = local;
  await card.startPlayback();
  assert.equal(calls[0].timestamp, new Date(local).toISOString());
});

test("a failed snapshot conversion never switches the fallback entity", async () => {
  const { card, states } = fixture();
  let finish, resolvedFor;
  states["camera.a_camera_1"].attributes.entity_picture = "/a";
  card._resolveSnapshotEntityPictureUrl = () => { resolvedFor = card.selectedCamera.camera_entity; return ""; };
  card._captureSnapshotBlob = () => new Promise(resolve => { finish = resolve; });
  const capture = card._takeSnapshot();
  card.selectCamera(1);
  finish(null);
  await capture;
  assert.equal(resolvedFor, "camera.a_camera_1");
});

test("a replaced host disposes its late player and leaves the new one attached", async () => {
  const { card, window } = fixture();
  const host = () => ({ appendChild(player) { this.player = player; } });
  let current = host(), disposed = false;
  const requests = [];
  card.querySelector = selector => selector === "#hikvision-video-host" ? current : null;
  card._observeMediaElement = card._syncMediaAudio = () => {};
  window.loadCardHelpers = async () => ({ createCardElement: () => new Promise(done => requests.push(done)) });
  const old = card.renderVideo("camera.a_camera_1", "rtsp");
  await flush();
  current = host();
  const fresh = card.renderVideo("camera.a_camera_1", "rtsp");
  await flush();
  const expected = {};
  requests[1](expected);
  await fresh;
  requests[0]({ remove() { disposed = true; } });
  await old;
  assert.ok(disposed);
  assert.equal(current.player, expected);
});

test("explicit auto takes precedence over a legacy substream preference", () => {
  const { card, Card, calls } = fixture();
  card.setConfig({ stream_channel: "auto", stream_profile: "sub" });
  markup(card, Card);
  assert.equal(card._getConfiguredStreamChannel(), "auto");
  assert.ok(!calls.some(call => call.service === "set_stream_profile"));
});

test("invalid disk totals and impossible individual readings do not show zero usage", () => {
  const { card } = fixture();
  const disk = free => ({ capacity_mb: 1000, free_space_mb: free, used_space_mb: 0 });
  for (const attrs of [
    { hdds: [disk(1001), disk(1000)] },
    { total_capacity_mb: 1000, free_capacity_mb: 1001, used_capacity_mb: 0 }
  ]) {
    const summary = card.summarizeStorage(attrs);
    assert.equal(summary.usedRaw, null);
    assert.equal(summary.freeRaw, null);
  }
  assert.equal(card.summarizeStorage({ hdds: [disk(1000)] }).usedRaw, 0);
});
