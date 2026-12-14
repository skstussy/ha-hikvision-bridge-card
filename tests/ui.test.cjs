const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require("node:path").resolve(__dirname, "../ha-hikvision-bridge-card.js"), "utf8");

function setup(options = {}) {
  const elements = new Map(), events = [], calls = [];
  const noop = () => {};
  vm.runInNewContext(source, {
    window: { clearTimeout, setTimeout, requestAnimationFrame: noop }, console,
    CSS: { escape: String }, clearTimeout, setTimeout, requestAnimationFrame: noop,
    HTMLElement: class {
      querySelector() { return null; }
      querySelectorAll() { return []; }
      dispatchEvent(event) { events.push(event.detail.config); }
    },
    CustomEvent: class { constructor(type, data) { this.detail = data.detail; } },
    customElements: { get: n => elements.get(n), define: (n, cls) => elements.set(n, cls) },
  });
  const card = new (elements.get("ha-hikvision-bridge-card"))();
  const editor = new (elements.get("ha-hikvision-bridge-card-editor"))();
  const attrs = { channel:"1", entry_id:"A", friendly_name:"Front <door>", online:true,
    stream_mode:"rtsp", ptz_supported:true, playback_supported:true };
  const states = { "camera.a_camera_1": { attributes:attrs, state:"idle" } };
  card.setConfig(options);
  card._hass = { states, async callService(domain, service, data) { calls.push({ service, ...data }); } };
  Object.assign(card, { _queueRender:noop, _pushDebug:noop, _pushTraceDebug:noop });
  const render = () => { card.render(); return card.innerHTML.split("</style>").pop(); };
  return { card, editor, render, attrs, events, calls, states };
}

test("full defaults to standard and inherits the dashboard, with escaped camera labels", () => {
  const {card,render} = setup();
  const html = render();
  assert.match(card.innerHTML, /data-theme="auto" data-layout="standard"/);
  assert.match(html, /Front &lt;door&gt;/);
  assert.ok(html.indexOf("hikvision-video-host") < html.indexOf('class="hc-nav"'));
  assert.match(html, /id="hc-pan-up"/);
  assert.doesNotMatch(html, /Card version|Integration version/);
});

test("mini keeps its camera overlay and avoids full-card controls", () => {
  const {render} = setup({card_mode:"mini",layout:"expanded"});
  const html = render();
  assert.match(html, /hik-mini-snapshot/);
  assert.match(html, /hik-video-ptz-overlay/);
  assert.doesNotMatch(html, /hc-nav|hc-controls|hc-header/);
});

test("toggle and visibility settings still govern the controls", () => {
  const {card,render} = setup({controls_mode:"toggle", show_title:false, show_playback_panel:false,
    show_alarm_dashboard:false, show_status_pills:false, layout:"compact", theme:"light"});
  assert.doesNotMatch(render(), /hc-pan-up|hc-header|hik-overlay-alarm-toggle|hik-overlay-playback-toggle/);
  assert.match(card.innerHTML, /data-theme="light" data-layout="compact"/);
  card._controlsVisible = true;
  assert.match(render(), /hc-pan-up/);
  card.config.show_controls = false;
  assert.doesNotMatch(render(), /hc-pan-up|id="hc-controls"/);
});

test("More respects hidden tools and keeps both stream selectors", () => {
  const {card,render} = setup({show_storage_info:false,show_camera_info:false,show_audio_controls:false,show_audio_sentinel:false});
  card._videoAccessoryPanel = "more";
  const html = render();
  assert.doesNotMatch(html, /hik-overlay-(storage|audio-console|camera-info)-toggle/);
  assert.match(html, /Card version/);
  assert.match(html, /streamMode-overlay/);
  assert.match(html, /streamProfile-overlay/);
});

test("timeline requires active playback with ordered bounds, jump uses the multiplier", () => {
  const {card,render,attrs} = setup({playback_presets:[5,60]});
  card._playbackOverlayVisible = true;
  card._playbackRate = 2;
  attrs.playback_clip_start_time = "2026-12-12T10:00:00";
  attrs.playback_clip_end_time = "2026-12-12T10:30:00";
  assert.doesNotMatch(render(), /hc-timeline/);
  attrs.playback_active = true;
  assert.match(render(), /id="hc-timeline"/);
  assert.match(render(), /−10s/);
  assert.match(render(), /\+10s/);
  attrs.playback_clip_end_time = "2026-12-12T09:59:00";
  assert.doesNotMatch(render(), /hc-timeline/);
});

test("failed playback clears busy state and presents a recoverable error", async () => {
  const {card,render} = setup();
  card._playbackOverlayVisible = true;
  let reject;
  const result = card._runPlayback(() => new Promise((_, fail) => { reject = fail; }));
  assert.match(render(), /Searching/);
  reject(new Error("private detail"));
  await result;
  assert.match(render(), /Playback request failed/);
  assert.doesNotMatch(render(), /Searching|private detail/);
});

test("unknown PTZ position disables return and keeps a separate confirmation", () => {
  const {card,render} = setup();
  render();
  card._positionUnknown.add(card._selectedKey);
  const html = render();
  assert.match(html, /hik-confirm-home/);
  assert.match(html, /id="hik-return-home"[^>]*disabled/);
  assert.match(html, /id="hik-set-home"[^>]*disabled/);
});

test("alarms report active events before details and disclose missing coverage", () => {
  const {card,render,states,attrs} = setup();
  states["binary_sensor.a_camera_1_motion_alarm"] = { state:"on", attributes:attrs };
  card._videoAccessoryPanel = "alarm";
  const html = render();
  assert.match(html, /partial coverage/);
  assert.match(html, /role="status">\s*Motion<\/div>/);
  assert.doesNotMatch(html, /All clear/);
});

test("audio monitoring and speaker visibility can be set independently", () => {
  const {card,render} = setup({show_audio_controls:false});
  card._videoAccessoryPanel = "audio_console";
  assert.match(render(), /hik-sentinel-capture-clip/);
  assert.doesNotMatch(render(), /id="hik-volume"/);
  card.config.show_audio_controls = true;
  card.config.show_audio_sentinel = false;
  assert.match(render(), /id="hik-volume"/);
  assert.doesNotMatch(render(), /hik-sentinel-capture-clip/);
});

test("changing layout in the editor preserves aliases, manual cameras and nested YAML", () => {
  const {editor,events} = setup();
  const original = { type:"custom:ha-hikvision-bridge-card", card_mode:"mini", stream_profile:"sub",
    cameras:[{camera_entity:"camera.a_camera_1", presets:[1,2]}], accent_color:"var(--primary-color)",
    debug:{enabled:false,categories:["video"]},ptz_steps:{tilt:7}, custom_key:"kept" };
  editor.setConfig(original);
  editor.querySelector = sel => ({"#layout":{value:"expanded"},"#max_pan_steps":{value:"8"}})[sel];
  editor._valueChanged("layout");
  editor._valueChanged("max_pan_steps");
  const plain = JSON.parse(JSON.stringify(events));
  assert.deepEqual(plain[0], {...original,layout:"expanded"});
  assert.deepEqual(plain[1], {...plain[0],ptz_steps:{tilt:7,pan:8}});
});
