const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require("node:path").resolve(__dirname, "../ha-hikvision-bridge-card.js"), "utf8");

function setup(options = {}, environment = {}) {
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
    ...environment,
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

test("video sizing edits only video_fit and preserves mini and custom YAML",()=>{
  const original={type:"custom:ha-hikvision-bridge-card",card_mode:"mini",stream_profile:"sub",other:"kept"};
  const {card,editor,events}=setup(original);
  assert.equal(card._videoFit(),"fit");
  editor.setConfig(original);
  assert.match(editor.innerHTML,/id="video_fit"[^>]*><option value="fit" selected/);
  editor.querySelector=id=>id==="#video_fit" ? {value:"stretch"} : null;
  editor._valueChanged("video_fit");
  assert.deepEqual(JSON.parse(JSON.stringify(events[0])),{...original,video_fit:"stretch"});
  card._setCameraFit("fill");
  card.setConfig(events[0]);
  assert.equal(card._videoFit(),"stretch");
  card.setConfig({video_fit:"constructor"});
  assert.equal(card._videoFit(),"fit");
});

test("one camera's display preference survives reload without leaking to a replacement or user",()=>{
  const saved=new Map();
  const window={setTimeout,clearTimeout,localStorage:{
    getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v),removeItem:k=>saved.delete(k)}};
  const {card,attrs}=setup({video_fit:"stretch"},{window});
  attrs.display_key="front";
  card._hass.user={id:"one"};
  card._setCameraFit("fill");
  card.setConfig({video_fit:"fit"});
  assert.equal(card._videoFit(),"fill");
  attrs.display_key="other";
  assert.equal(card._videoFit(),"fit");
  attrs.display_key="front";
  card._hass.user.id="two";
  assert.equal(card._videoFit(),"fit");
  card._hass.user.id="one";
  assert.equal(card._videoFit(),"fill");
  card._setCameraFit("default");
  assert.equal(saved.size,0);
});

test("configured profile is an initial preference, not a repeating override",()=>{
  const {card,calls,attrs,render}=setup({stream_channel:"sub"});
  attrs.stream_profile="main";
  render();
  attrs.stream_profile="sub";
  render();
  attrs.stream_profile="main";
  render();
  card.setConfig({stream_channel:"sub",show_title:false});
  render();
  assert.equal(calls.filter(c=>c.service==="set_stream_profile").length,1);
  attrs.identity_revision="new";
  render();
  assert.equal(calls.length,1,"a replacement must be explicitly selected");
  card.selected=0;
  render();
  assert.equal(calls.filter(c=>c.service==="set_stream_profile").length,2);
});

test("fullscreen HD uses only a unique matching live companion and never switches the shared profile",()=>{
  const {card,attrs,states,calls,render}=setup({fullscreen_hd:true,stream_channel:"main"});
  Object.assign(attrs,{identity_revision:"r1",stream_profile:"sub",main_stream_id:"101"});
  const a={entry_id:"A",source_channel:"1",bridge_role:"fullscreen_main",stream_id:"101",identity_revision:"r1"};
  states["camera.hd"]={state:"idle",attributes:a};
  card._isVideoFullscreen=()=>true;
  render();
  assert.equal(card._hdEntity,"camera.hd");
  assert.equal(card.cameras.length,1);
  assert.equal(card._unavailableCameras().length,0);
  for(const change of [{identity_revision:"r2"},{entry_id:"B"},{source_channel:"2"},{stream_id:"201"},{restored:true}]){
    states["camera.hd"].attributes={...a,...change};
    render();
    assert.equal(card._hdEntity,null);
  }
  states["camera.hd"].attributes=a;
  states["camera.clone"]=states["camera.hd"];
  render();
  assert.equal(card._hdEntity,null);
  delete states["camera.clone"];
  render();
  assert.ok(card._fallbackFromHD());
  assert.equal(card._hdEntity,null);
  assert.equal(calls.length,0);
});

test("quality comparison identifies minority settings without starting other players",()=>{
  const {card,states,attrs,render,calls}=setup();
  const profile={width:640,height:360,max_frame_rate:"2000",bitrate_mode:"VBR",constant_bitrate:512,video_codec:"H.265"};
  attrs.stream_settings={sub:profile};
  for (let i=2;i<=3;i++) states["camera.demo_"+i]={state:"idle",attributes:{...attrs,channel:String(i),
    stream_settings:{sub:{...profile,height:i===2?480:360}}}};
  card._videoAccessoryPanel="quality";
  const html=render();
  assert.equal(card._qualityRows("sub").filter(row=>row.different.some(Boolean)).length,1);
  assert.match(html,/640 × 480 · 4:3/);
  assert.match(html,/20 FPS/);
  assert.match(html,/512 kbps cap/);
  assert.equal(calls.length,0);
  assert.equal((html.match(/id="hikvision-video-host"/g)||[]).length,1);
  states["camera.demo_4"]={state:"idle",attributes:{...attrs,channel:"4",stream_settings:{}}};
  assert.equal(card._qualityRows("sub").filter(row=>row.different.some(Boolean)).length,1);
  states["camera.demo_4"].attributes.stream_settings={sub:{...profile,height:480}};
  assert.equal(card._qualityRows("sub").filter(row=>row.different.some(Boolean)).length,0,"tie");
  states["camera.demo_4"].attributes.entry_id="B";
  assert.equal(card._qualityRows("sub").filter(row=>row.different.some(Boolean)).length,1,"separate recorder");
});

test("stream mode separates recorder routing and browser evidence even with an old entity ID",()=>{
  const {card,attrs,states,render}=setup();
  states["camera.court_yard_2"]=states["camera.a_camera_1"];
  delete states["camera.a_camera_1"];
  Object.assign(attrs,{channel:"3",friendly_name:"Main Bedroom",stream_mode:"webrtc",
    stream_id:"302",stream_profile:"sub",stream_transport:"RTSP"});
  card._videoAccessoryPanel="stream_mode";
  const html=render();
  for(const part of ["CH 3 · Main Bedroom","camera.court_yard_2","302","ISAPI RTSP",
    "Requested mode",'data-stream-value="connection">Unconfirmed']) assert.ok(html.includes(part),part);
  attrs.stream_mode="snapshot";
  assert.doesNotMatch(render(),/data-stream-readings/);
});

test("stream details separate measured video from recorder settings",()=>{
  const {card,attrs,render}=setup();
  Object.assign(attrs,{stream_width:"640",stream_height:"480",stream_bitrate:"512",
    stream_bitrate_mode:"VBR",stream_max_frame_rate:"2000"});
  card._videoAccessoryPanel="stream_info";
  const view=render();
  for (const part of ["640 × 480 · 4:3","Bitrate cap","512 kbps","20 FPS",'data-stream-value="fps">—'])
    assert.ok(view.includes(part),part);
  Object.assign(attrs,{stream_bitrate_mode:"CBR",stream_max_frame_rate:"0",stream_height:"360"});
  assert.match(render(),/640 × 360 · 16:9/);
  assert.match(render(),/Max frame rate<\/b>\s*<span>Auto/);
  assert.doesNotMatch(render(),/Bitrate cap/);
});

test("video counter deltas ignore stale, reset and replaced sources",()=>{
  const {card}=setup();
  const first={source:"cam",id:"a",time:1000,bytes:1234,frames:17};
  const next={...first,time:2500,bytes:97234,frames:47};
  assert.equal(card._videoRates(next,first).fps,"20 FPS");
  assert.equal(card._videoRates(next,first).bitrate,"512 kbps");
  for (const change of [{source:"other"},{id:"b"},{time:1000},{time:12000},{bytes:4,frames:1}]) {
    const values=card._videoRates({...next,...change},first);
    assert.equal(values.fps,"—");
    assert.equal(values.bitrate,"—");
  }
});

test("WebRTC readings exclude audio and fall back to player counters",async()=>{
  const {card}=setup({},{performance:{now:()=>123}});
  const peer={getStats:async()=>[
    {kind:"audio",type:"inbound-rtp",bytesReceived:1},
    {kind:"video",type:"outbound-rtp",bytesReceived:2},
    {kind:"video",type:"inbound-rtp",bytesReceived:350,framesPerSecond:19.8}]};
  const video={getRootNode:()=>({host:{_peerConnection:peer}}),
    getVideoPlaybackQuality:()=>({totalVideoFrames:33,droppedVideoFrames:1})};
  const sample=await card._videoSample(video);
  assert.equal(sample.connection,"WebRTC");
  assert.equal(sample.bytes,350);
  assert.equal(card._videoRates(sample).fps,"19.8 FPS");
  peer.getStats=async()=>{throw new Error("not supported")};
  const fallback=await card._videoSample(video);
  assert.equal(fallback.connection,undefined);
  assert.equal(fallback.frames,32);
  assert.equal(fallback.bytes,undefined);
});

test("speaker discovery keeps recorders, platforms and camera revisions separate",()=>{
  const {card,attrs,states}=setup();
  attrs.identity_revision="r1";
  const speaker={entry_id:"A",channel:"1",identity_revision:"r1",bridge_role:"camera_speaker"};
  const entity=(changes={})=>({state:"idle",attributes:{...speaker,...changes}});
  Object.assign(states,{
    "media_player.correct":entity(), "media_player.stale":entity({identity_revision:"old"}),
    "media_player.other":entity({entry_id:"B"}), "media_player.restored":entity({restored:true}),
    "media_player.third_party":entity(), "media_player.tv":entity({bridge_role:"tv"})
  });
  card._hass.entities={"media_player.third_party":{platform:"other"}};
  assert.deepEqual([...card._speakerTargets()].map(r=>r.id),["media_player.correct"]);
  card.config.show_talkback=false;
  assert.equal(card._speakerTargets().length,0);
});

test("speaker tile distinguishes idle from failed announcements and allows retry",()=>{
  const {card,attrs,states}=setup();
  attrs.identity_revision="r1";
  const a={entry_id:"A",channel:"1",identity_revision:"r1",bridge_role:"camera_speaker"};
  states["media_player.gate"]={state:"idle",attributes:a};
  assert.match(card._renderSpeakers(),/>Idle</);
  a.announcement_error="Recorder rejected the speaker connection";
  const view=card._renderSpeakers();
  assert.match(view,/Last announcement failed/);
  assert.match(view,/Recorder rejected the speaker connection/);
  assert.doesNotMatch(view,/>Ready<|id="hc-sp-test-0"[^>]*disabled/);
});

test("announcements refuse stale selections and hide service errors",async()=>{
  const {card,attrs,states}=setup();
  attrs.identity_revision="r1";
  states["media_player.gate"]={state:"idle",attributes:{entry_id:"A",channel:"1",identity_revision:"r1",bridge_role:"camera_speaker"}};
  const d=card._speakerDraft();
  const ids=new Set([card._speakerTargets()[0].key]);
  let calls=0;
  card._hass.callService=async()=>{calls++;throw new Error("sensitive");};
  await card._sendSpeakerCommand(d,ids,"test");
  assert.doesNotMatch(d.notice,/sensitive/);
  assert.equal(d.busy,false);
  attrs.identity_revision="r2";
  await card._sendSpeakerCommand(d,ids,"test");
  assert.match(d.notice,/selection changed/);
  assert.equal(calls,1);
});

test("Talk mode is local to the card and resets to YAML when reconfigured",()=>{
  const {card,calls,events}=setup({talk_mode:"toggle"});
  assert.equal(card._getTalkMode(),"toggle");
  card._chooseTalkMode("hold");
  assert.equal(card._getTalkMode(),"hold");
  assert.equal(card.config.talk_mode,"toggle");
  card._talkHoldActive=true;
  card._chooseTalkMode("toggle");
  assert.equal(card._getTalkMode(),"hold");
  card._talkHoldActive=false;
  card.setConfig({talk_mode:"toggle"});
  assert.equal(card._getTalkMode(),"toggle");
  assert.deepEqual([calls,events],[[],[]]);
});

test("a hold only accepts release from the original pointer and capture surface",()=>{
  const window=new EventTarget(), surface=new EventTarget();
  const {card}=setup({}, {window});
  const pointer=(type,id)=>Object.assign(new Event(type),{pointerId:id});
  const ended=[];
  card._handleTalkButtonUp=ev=>{ended.push(ev.type);card._detachTalkReleaseListeners();};
  card._attachTalkReleaseListeners(surface,{pointerId:5});
  window.dispatchEvent(pointer("pointerup",3));
  window.dispatchEvent(pointer("pointercancel",3));
  surface.dispatchEvent(pointer("lostpointercapture",3));
  window.dispatchEvent(new Event("mouseup"));
  window.dispatchEvent(new Event("touchend"));
  assert.deepEqual(ended,[]);
  surface.dispatchEvent(pointer("lostpointercapture",5));
  window.dispatchEvent(pointer("pointerup",5));
  assert.deepEqual(ended,["lostpointercapture"]);
  card._attachTalkReleaseListeners(surface,{pointerId:7});
  window.dispatchEvent(pointer("pointercancel",7));
  assert.deepEqual(ended,["lostpointercapture","pointercancel"]);
});

test("legacy touch hold ignores a secondary finger and ends on its own cancellation",()=>{
  const window=new EventTarget();
  const {card}=setup({}, {window});
  const touch=(type,id)=>Object.assign(new Event(type),{changedTouches:[{identifier:id}]});
  let released=false;
  card._handleTalkButtonUp=()=>{released=true;card._detachTalkReleaseListeners();};
  card._attachTalkReleaseListeners(null,touch("touchstart",0));
  window.dispatchEvent(touch("touchend",2));
  assert.equal(released,false);
  window.dispatchEvent(touch("touchcancel",0));
  assert.equal(released,true);
});

test("a frozen live stream stops retrying after three attempts and ignores hidden or paused video",()=>{
  let now=1000, callback, retries=0;
  const document={hidden:true};
  const {card}=setup({}, {document,Date:class extends Date {static now(){return now;}},
    window:{clearTimeout(){},setTimeout(fn){callback=fn;}}});
  const host={isConnected:true,getClientRects:()=>[{}]};
  const video={readyState:4,paused:false,currentTime:5,getVideoPlaybackQuality:()=>({totalVideoFrames:12})};
  card._findNestedSelector=()=>video;
  card.isConnected=true;
  const mount=()=>{card._videoSignature="camera";card._watchLivePlayer(host,"camera");};
  card.render=()=>{if(!card._videoSignature){retries++;mount();}};
  mount();
  const tick=()=>{now+=5000;callback();};
  for(let i=0;i<10;i++)tick();
  document.hidden=false;
  video.paused=true;
  for(let i=0;i<10;i++)tick();
  assert.equal(retries,0);
  video.paused=false;
  for(let i=0;i<100;i++){video.currentTime++;tick();}
  assert.equal(retries,3);
  assert.equal(card._liveHealth.status,"Stalled");
  delete video.getVideoPlaybackQuality;
  for(let i=0;i<15;i++){video.currentTime++;tick();}
  assert.equal(card._liveHealth.status,"Playing");
  assert.equal(card._liveHealth.retries,0);
});

test("health checks flag stale polls, analysis skips and missing cameras without leaking recorder details",()=>{
  const {card,states}=setup();
  states["sensor.nvr"]={state:"online",attributes:{device_name:"private",dashboard_api:1,last_poll:1}};
  states["sensor.audio"]={state:"running",attributes:{sentinel_enabled:true,sentinel_status:"running",
    sentinel_listening:["1"],sentinel_total:2,sentinel_dropped:7,sentinel_diagnostics:{windows:100}}};
  states["camera.lost"]={state:"unavailable",attributes:{entry_id:"A",channel:"2"}};
  const rows=card._healthRows({}, {audioStreamStatus:"sensor.audio"}, {dvr:"sensor.nvr"});
  for(const label of ["Last successful poll","Analysis skipped","Cameras online","Sentinel"])
    assert.ok(rows.find(r=>r.label===label)?.warn,label);
  assert.doesNotMatch(JSON.stringify(rows),/private|camera\.lost/);
});

test("event groups keep cameras distinct and respect confidence and the ten second boundary",()=>{
  const {card}=setup();
  const sound={kind:"Sound",key:"A",time:50,confidence:0.64};
  const rows=[sound,{key:"B",time:49},{key:"A",time:40},{key:"A",time:39}];
  const groups=card._incidents(rows,{group:true,confidence:60});
  assert.equal(groups.length,3);
  assert.equal(groups[0].length,2);
  assert.equal(card._incidents(rows,{kind:"Sound",confidence:70}).length,0);
  assert.equal(card._incidents(rows,{group:false,key:"A"}).length,3);
});

test("an older history response cannot overwrite a different day or start playback",async()=>{
  const {card,calls}=setup();
  const resolvers=[];
  card._hass.callWS=msg=>new Promise(resolve=>resolvers.push(()=>resolve({day:msg.day,
    motion:{total:1,events:[{time:1000,playback:990}]}})));
  const first=card._loadActivity("2026-12-14");
  const second=card._loadActivity("2026-12-15");
  resolvers[1]();await second;
  resolvers[0]();await first;
  assert.equal(card._activity.day,"2026-12-15");
  assert.equal(card._activity.rows.length,1);
  await card._playEvent({...card._activity.rows[0],key:"wrong camera"});
  assert.equal(calls.length,0);
});

test("unrelated HA updates leave the card intact while the player receives fresh state", () => {
  const {card, states} = setup();
  let views = 0;
  const update = card._updateView.bind(card);
  card._updateView = (...args) => { views++; update(...args); };
  card.renderVideo = function() { this.playerState = this._hass; };
  card.hass = {...card._hass};
  const newer = {...card._hass, states:{...states, "sensor.other":{state:"123",attributes:{}}}};
  card.hass = newer;
  assert.equal(views,1);
  assert.equal(card.playerState,newer);
  card.hass = {...newer, states:{...newer.states, "binary_sensor.motion":{
    state:"on",attributes:{entry_id:"A",channel:"1",alarm_key:"motion_1"}
  }}};
  assert.equal(views,2);
  assert.match(card.innerHTML,/1 active/);
});

test("a restored camera cannot keep a cached live view, and recovery rebuilds it", () => {
  const {card, states} = setup();
  card.hass = {...card._hass};
  assert.match(card.innerHTML,/hikvision-video-host/);
  card.hass = {...card._hass, states:{"camera.a_camera_1":{state:"unavailable",attributes:{restored:true}}}};
  assert.doesNotMatch(card.innerHTML,/hikvision-video-host/);
  card.hass = {...card._hass, states};
  assert.match(card.innerHTML,/hikvision-video-host/);
});

test("camera labels remove the Info sensor suffix in the picker, header, grid and mini card", () => {
  const {card, states, render} = setup();
  const sensor = states["sensor.a_camera_1_info"] = {state:"idle",
    attributes:{entry_id:"A",channel:"1",friendly_name:"Front Yard Info"}};
  states["camera.a_camera_2"] = {state:"idle",
    attributes:{entry_id:"A",channel:"2",online:true,friendly_name:"Camera 01 INFO  "}};
  assert.deepEqual(Array.from(card.cameras, c=>c.name),["Front Yard","Camera 01"]);
  const full = render();
  assert.match(full,/CH 01 · Front Yard"/);
  assert.match(full,/>Front Yard<\/strong>/);
  assert.doesNotMatch(full,/(Front Yard|Camera 01) info/i);
  assert.doesNotMatch(card._renderGridView(),/(Front Yard|Camera 01) info/i);
  card.setConfig({card_mode:"mini"});
  const mini = render();
  card._clearMiniCameraCycleTimer();
  assert.match(mini,/01 · Front Yard/);
  assert.doesNotMatch(mini,/(Front Yard|Camera 01) info/i);
  assert.equal(sensor.attributes.friendly_name,"Front Yard Info");
});

test("name cleanup keeps internal Info, longer words and explicit YAML aliases", () => {
  const {card, states} = setup({cameras:[{channel:"1",name:"Visitor Info"}]});
  assert.equal(card.selectedCamera.name,"Visitor Info");
  assert.equal(card._cameraLabel("Info Desk Info"),"Info Desk");
  assert.equal(card._cameraLabel("Info Desk"),"Info Desk");
  assert.equal(card._cameraLabel("CamInfo"),"CamInfo");
  assert.equal(card._cameraLabel("Court Yard Court Yard Info"),"Court Yard");
  states["camera.missing"]={state:"unavailable",attributes:{
    entry_id:"A",channel:"2",friendly_name:"Back Yard Info",restored:true}};
  assert.equal(card._unavailableCameras()[0].name,"Back Yard");
});

test("the full PTZ pad shares the video surface and leaves secondary settings below", () => {
  const {render}=setup();
  const html=render();
  const video=html.slice(html.indexOf('class="hik-video-block'),html.indexOf('class="hc-nav"'));
  assert.match(video,/id="hc-pan-up"/);
  assert.match(video,/aria-label="Zoom in"/);
  assert.match(video,/id="hik-center-overlay"/);
  const panel=html.slice(html.indexOf('aria-label="Camera controls"'));
  assert.doesNotMatch(panel,/data-pan=|data-service="zoom"/);
  assert.match(panel,/id="hik-speed"/);
  assert.match(panel,/Focus and iris/);
});

test("idle playback has a blank video area through time selection and state updates", () => {
  const {card,render,attrs} = setup();
  const mounts = [];
  card.renderVideo=(id,mode,recording)=>mounts.push(recording);
  render();
  card._playbackOverlayVisible=true;
  for(const stream_mode of ["snapshot","webrtc"]) {
    attrs.stream_mode=stream_mode;
    card._setRecentTime(15);
    const view=render();
    assert.match(view,/id="hc-playback-empty"/);
    assert.doesNotMatch(view,/id="hikvision-video-host"|class="hc-feed live"|id="hc-snapshot"|id="hik-speaker-toggle-overlay"/);
    assert.match(view,/No recording playing/);
    card.hass={...card._hass};
  }
  assert.deepEqual(mounts,[false]);
  attrs.playback_active=true;
  attrs.playback_requested_time="2026-12-10T08:00:00Z";
  assert.match(render(),/id="hikvision-video-host"/);
  attrs.playback_active=false;
  assert.match(render(),/id="hc-playback-empty"/);
  card._playbackOverlayVisible=false;
  assert.match(render(),/class="hc-feed live"/);
  assert.deepEqual(mounts,[false,true,false]);
});

test("a failed recording request leaves the live player disconnected",async()=>{
  const {card,render}=setup();
  card._playbackOverlayVisible=true;
  card._hass.callService=async()=>{throw Error("unavailable")};
  const pending=card._runPlayback(()=>card.startPlayback());
  assert.match(render(),/id="hc-playback-empty"/);
  await pending;
  const view=render();
  assert.match(view,/Playback request failed/);
  assert.doesNotMatch(view,/id="hikvision-video-host"|class="hc-feed live"/);
});

test("playback distinguishes recording selection from actual decoded video", () => {
  const {card,render}=setup();
  card._playbackOverlayVisible=true;
  assert.match(render(),/No recording playing/);
  const status=(state,video)=>card._recordingStatus(state,true,video);
  const video={readyState:4,videoWidth:800};
  assert.equal(status({}),"Loading recording…");
  assert.equal(status({requestBusy:true},video),"Seeking…");
  assert.equal(status({paused:true},video),"Paused");
  assert.equal(status({},video),"Playing recording");
  assert.equal(status({},{...video,readyState:1}),"Buffering…");
  assert.equal(status({},{...video,ended:true}),"Recording ended");
  assert.equal(status({},{...video,error:{}}),"Recording unavailable");
});

test("a decoded paused recording starts once per source, with manual retry for autoplay blocks", async () => {
  const {card}=setup();
  let attempts=0;
  const video={readyState:4,videoWidth:1920,paused:true,muted:false,currentSrc:"first",
    play(){ attempts++; return Promise.reject(new Error("autoplay blocked")); }};
  card._startRecordingMedia({},video);
  card._startRecordingMedia({},video);
  assert.equal(attempts,1);
  assert.equal(video.muted,true);
  card._startRecordingMedia({},video,true);
  assert.equal(attempts,2);
  video.currentSrc="next";
  card._startRecordingMedia({},video);
  assert.equal(attempts,3);
  await Promise.resolve();
});

test("recording recovery respects manual pause, incomplete seeks, errors and ended clips", () => {
  const {card}=setup();
  let plays=0;
  const video={readyState:4,videoWidth:1280,paused:true,play(){plays++;}};
  for(const state of [{paused:true},{requestBusy:true},{seekToken:{}}]) card._startRecordingMedia(state,video,true);
  for(const attrs of [{paused:false},{readyState:1},{ended:true},{seeking:true},{error:{}}])
    card._startRecordingMedia({},{...video,...attrs},true);
  assert.equal(plays,0);
});

test("Microphone tiles scope levels to one recorder and distinguish silence, stale and missing audio", () => {
  const {card,states,render}=setup();
  const sensor=(id,role,ch,state,attrs={}) => states["sensor."+id]={state,attributes:{
    entry_id:"A",channel:String(ch),bridge_role:"audio_"+role,...attrs}};
  sensor("one","native_stream_status",1,"running",{sentinel_enabled:true,sentinel_total:4,
    sentinel_listening:["1","2","3"],sentinel_missing:["4"],native_stream_last_audio:new Date().toISOString()});
  sensor("two","native_stream_status",2,"running",{native_stream_last_audio:new Date(Date.now()-60000).toISOString()});
  sensor("three","native_stream_status",3,"running",{native_stream_last_audio:new Date().toISOString()});
  sensor("level","level",1,"0");
  sensor("peak","peak",1,"32");
  sensor("other","level",1,"97",{entry_id:"B"});
  sensor("stale","level",2,"73");
  sensor("missing","level",3,"unavailable");
  card._videoAccessoryPanel="audio_console";
  const html=render();
  assert.match(html,/id="hc-audio"/);
  assert.equal(html.match(/class="hc-mic"/g).length,4);
  assert.match(html,/--level:0%/);
  assert.match(html,/left:32%/);
  assert.match(html,/No recent audio/);
  assert.match(html,/Level unavailable/);
  assert.doesNotMatch(html,/--level:(97|73)%/);
  assert.match(html,/Front &lt;door&gt;/);
});

test("Live captions use recent matching events only and never appear in playback", () => {
  const {card,states,render}=setup();
  const last={channel:"1",label:"bird_song",confidence:.862,timestamp:Date.now()/1000};
  states["sensor.stream"]={state:"running",attributes:{entry_id:"A",channel:"1",
    bridge_role:"audio_native_stream_status",sentinel_enabled:true,sentinel_last:last}};
  assert.match(render(),/class="hc-sound"[^]*Bird song<\/strong><span>86%/);
  card._playbackOverlayVisible=true;
  assert.doesNotMatch(render(),/class="hc-sound"/);
  card._playbackOverlayVisible=false;
  card.config.card_mode="mini";
  assert.match(render(),/class="hc-sound"/);
  last.timestamp-=30;
  for(const sound of card._sounds.values())sound.at-=30000;
  assert.doesNotMatch(render(),/class="hc-sound"/);
  Object.assign(last,{timestamp:Date.now()/1000,channel:"2"});
  assert.doesNotMatch(render(),/class="hc-sound"/);
  last.channel="1";
  card.config.show_audio_sentinel=false;
  assert.doesNotMatch(render(),/class="hc-sound"/);
});

test("Simultaneous sound events keep separate grid captions and clean up late subscriptions",async () => {
  const {card,states}=setup();
  states["camera.a_camera_2"]={state:"idle",attributes:{entry_id:"A",channel:"2",friendly_name:"Garden"}};
  let send,resolve,stops=0,subscriptions=0;
  const connection={subscribeEvents(callback,type) {
    assert.equal(type,"ha_hikvision_bridge_audio_detected");
    subscriptions++;
    send=(channel,label,entry_id="A")=>callback({time_fired:new Date().toISOString(),
      data:{entry_id,channel,label,confidence:.77,sentinel:true}});
    return new Promise(done=>resolve=done);
  }};
  card._listenForSounds(connection);
  card._listenForSounds(connection);
  send("1","unrelated","B");
  assert.doesNotMatch(card._renderGridView(),/unrelated/);
  send("1","birdsong");
  send("2","<untrusted>");
  const html=card._renderGridView();
  assert.equal(html.match(/class="hc-sound"/g).length,2);
  assert.match(html,/Birdsong/);
  assert.match(html,/&lt;untrusted&gt;/);
  card._listenForSounds(null);
  resolve(()=>stops++);
  await Promise.resolve();
  assert.equal(stops,1);
  assert.equal(subscriptions,1);
});

test("Speaker uses one output, mutes immediately and cancels metering", () => {
  const {card}=setup();
  const media={captureStream(){throw Error("existing graph must be reused")},muted:false,volume:1};
  const gain={gain:{value:0}};
  card._audioGraphElement=media;
  card._audioGraph={gain,context:{state:"running"},analyser:{fftSize:4,getByteTimeDomainData(a){a.fill(143);}}};
  card._volume=20;
  card._audioBoost=150;
  card._setSpeakerEnabled(true);
  assert.ok(Math.abs(gain.gain.value-.3)<1e-6);
  assert.equal(media.muted,true);
  assert.equal(media.volume,0);
  assert.ok(card._speakerMeterTimer && card._audioMeterLevel>0);
  card._setVolume(10);
  assert.ok(Math.abs(gain.gain.value-.15)<1e-6);
  assert.equal(media.muted,true);
  card._setSpeakerEnabled(false);
  assert.equal(gain.gain.value,0);
  assert.equal(card._speakerMeterTimer,null);
  assert.equal(card._audioMeterPeak,0);
});

test("Direct speaker fallback respects mute even after a delayed media sync", () => {
  const {card}=setup();
  const media={muted:true,paused:false};
  card._volume=10;
  card._findNestedMediaElement=()=>media;
  card._setSpeakerEnabled(true);
  assert.equal(media.volume,.1);
  assert.equal(media.muted,false);
  card._setSpeakerEnabled(false);
  card._routeSpeaker(media);
  assert.equal(media.muted,true);
  card._talkRequested=true;
  card._setSpeakerEnabled(true);
  assert.equal(media.muted,true);
});

test("Sentinel stop resolves all eight cameras in one scan and uses fresh identity data",async()=>{
  const {card,states,calls,render}=setup();
  for(let channel=2;channel<=8;channel++){
    states["camera.a_camera_"+channel]={state:"idle",attributes:{entry_id:"A",channel:String(channel)}};
  }
  render();
  let scans=0;
  card._hass.states=new Proxy(states,{ownKeys(obj){scans++;return Reflect.ownKeys(obj);}});
  await card._callAudioSentinelService("audio_sentinel",{enabled:false});
  assert.equal(scans,1);
  assert.deepEqual(calls,[{service:"audio_sentinel",entry_id:"A",enabled:false}]);
  states["camera.a_camera_1"].state="unavailable";
  await card._callAudioSentinelService("audio_sentinel",{enabled:false});
  assert.equal(calls.length,1);
});

test("Sentinel pending controls show the requested direction across state changes", async () => {
  const {card,render}=setup();
  render();
  const state={sentinel_enabled:true,sentinel_status:"running"};
  const stop=card._runAudioAction("audio_sentinel",{enabled:false});
  assert.match(card._renderRecorderAudio(state),/id="hc-sentinel-all"[^>]+disabled/);
  state.sentinel_enabled=false;
  state.sentinel_status="off";
  assert.match(card._renderRecorderAudio(state),/Stopping…/);
  await stop;
  const start=card._runAudioAction("audio_sentinel",{enabled:true});
  assert.match(card._renderRecorderAudio(state),/Starting…/);
  await start;
  assert.doesNotMatch(card._renderRecorderAudio(state),/Starting…/);
});

test("Recovered FFmpeg diagnostics remain distinct from live stream errors", () => {
  const {card,states,render}=setup();
  card._videoAccessoryPanel="audio_console";
  states["sensor.stream"]={state:"running", attributes:{
    entry_id:"A",channel:"1",bridge_role:"audio_native_stream_status",native_stream_warning_count:2,
    native_stream_last_warning:"Missing packets <test>",native_stream_last_warning_at:new Date().toISOString(),
    native_stream_last_audio:new Date().toISOString(),native_stream_dropped_chunks:3,
    sentinel_enabled:true,sentinel_diagnostics:{timing_samples:8,step_ms:660,windows:24,analysed:21,
      model_ms:300,executor_wait_ms:0,resume_ms:0}
  }};
  const html=render();
  assert.match(html,/Analysis interval <b>660 ms/);
  assert.match(html,/Missing packets &lt;test&gt;/);
  assert.match(html,/Dropped audio chunks/);
  assert.doesNotMatch(html,/Audio is arriving. Last warning/);
});

test("Sentinel selection scopes start and update commands to one recorder", async () => {
  const {card,states,calls,render}=setup();
  card._videoAccessoryPanel="audio_console";
  const status={entry_id:"A",channel:"1",bridge_role:"audio_native_stream_status",
    sentinel_enabled:true,sentinel_total:1,sentinel_listening:["2"],sentinel_missing:[],
    sentinel_available:["1","2"],sentinel_channels:["2"]};
  status.sentinel_diagnostics={windows:32,analysed:31,timing_samples:31,model_ms:17.2,executor_wait_ms:1.1,resume_ms:2.5};
  states["sensor.stream"]={state:"idle",attributes:status};
  const html=render();
  assert.match(html,/31 \/ 32/);
  assert.match(html,/17.2 ms/);
  assert.match(html,/id="hc-mic-edit"/);
  assert.match(html,/1 of 1 listening/);
  assert.match(html,/Excluded/);
  assert.match(html,/id="hik-sentinel-stream-toggle"/);
  await card._callAudioSentinelService("audio_sentinel",{enabled:true,channels:["2"]});
  await card._callAudioSentinelService("audio_sentinel",{enabled:true,channels:"all"});
  assert.deepEqual(calls,[
    {service:"audio_sentinel",entry_id:"A",enabled:true,channels:["2"]},
    {service:"audio_sentinel",entry_id:"A",enabled:true,channels:"all"}
  ]);
  status.sentinel_enabled=false;
  assert.match(render(),/Enable selected cameras/);
  assert.doesNotMatch(render(),/class="hc-processing/);
  delete status.sentinel_available;
  delete status.sentinel_channels;
  assert.doesNotMatch(render(),/id="hc-mic-edit"/);
});

test("Audio Sentinel targets only the selected recorder and discloses partial coverage", async () => {
  const {card,states,calls,render}=setup();
  card._videoAccessoryPanel="audio_console";
  assert.doesNotMatch(render(),/id="hc-sentinel-all"/);
  states["sensor.demo_audio"]={state:"running",attributes:{channel:"1",entry_id:"A",
    bridge_role:"audio_native_stream_status",sentinel_enabled:true,sentinel_total:8,
    sentinel_listening:["1","2","3","4","5","6","7"],sentinel_missing:["8"],
    sentinel_last:{label:"birdsong",channel:"3",confidence:0.94,timestamp:1700000000}}};
  const html=render();
  assert.match(html,/7 of 8 listening/);
  assert.match(html,/Waiting for channel 8/);
  assert.match(html,/CH 3 · birdsong · 94%/);
  assert.doesNotMatch(html,/id="hik-sentinel-stream-toggle"/);
  await card._callAudioSentinelService("audio_sentinel",{enabled:false});
  assert.deepEqual(calls,[{service:"audio_sentinel",entry_id:"A",enabled:false}]);
});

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
  assert.match(html, /1 active · Stream unavailable/);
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

test("one PTZ selector reflects legacy hidden controls and re-enables the mini button", () => {
  const original = {type:"custom:ha-hikvision-bridge-card",card_mode:"mini",
    show_controls:false,controls_mode:"toggle",stream_channel:"sub",custom_key:"kept"};
  const {card, editor, events, render} = setup(original);
  editor.setConfig(original);
  assert.match(editor.innerHTML,/value="hidden" selected/);
  assert.doesNotMatch(editor.innerHTML,/id="show_controls"/);
  const choice = {value:"toggle"};
  editor.querySelector = id => id === "#controls_mode" ? choice : null;
  editor._valueChanged("controls_mode");
  assert.deepEqual(JSON.parse(JSON.stringify(events[0])),{...original,show_controls:true});
  card.setConfig(events[0]);
  assert.match(render(),/hik-video-media-overlay has-ptz/);
  assert.match(render(),/id="hik-mini-ptz"[^>]+aria-expanded="false"/);
  choice.value="always";
  editor._valueChanged("controls_mode");
  card.setConfig(events[1]);
  assert.match(render(),/id="hik-mini-ptz"[^>]+aria-expanded="true"/);
  choice.value="hidden";
  editor._valueChanged("controls_mode");
  assert.deepEqual(JSON.parse(JSON.stringify(events[2])),{...original,controls_mode:"always"});
});

test("mini starts with visible PTZ and zoom without hover", () => {
  const {render} = setup({card_mode:"mini"});
  const html = render();
  assert.match(html,/id="hik-mini-ptz"[^>]+aria-expanded="true"/);
  assert.match(html,/aria-label="PTZ video overlay"\s*>/);
  assert.equal((html.match(/data-pan=/g)||[]).length,4);
  assert.equal((html.match(/data-service="zoom"/g)||[]).length,2);
});

test("mini toggle only changes visibility and persists through a refresh", () => {
  const {card,render,calls} = setup({card_mode:"mini",controls_mode:"toggle"});
  const pad = {hidden:true}, button = {setAttribute(key,value){this[key]=value;}};
  const block = {dataset:{},addEventListener(){}};
  card.querySelector = selector => ({"#hik-mini-ptz":button,".hik-video-ptz-overlay":pad,
    ".hik-video-block":block,".hik-video-block.is-mini":block})[selector] || null;
  assert.match(render(),/aria-label="PTZ video overlay" hidden/);
  button.onclick({stopPropagation(){}});
  assert.equal(pad.hidden,false);
  assert.match(render(),/id="hik-mini-ptz"[^>]+aria-expanded="true"/);
  button.onclick({stopPropagation(){}});
  assert.match(render(),/aria-label="PTZ video overlay" hidden/);
  assert.equal(calls.length,0);
});

test("explicitly hidden controls and playback both suppress mini PTZ", () => {
  const {card,render,attrs} = setup({card_mode:"mini",show_controls:false});
  assert.doesNotMatch(render(),/hik-mini-ptz|data-pan=|data-service="zoom"/);
  card.config.show_controls = true;
  attrs.playback_active = true;
  assert.doesNotMatch(render(),/hik-mini-ptz|data-pan=|data-service="zoom"/);
});

test("unsupported mini PTZ explains the limitation without movement buttons", () => {
  const {attrs,render} = setup({card_mode:"mini"});
  attrs.ptz_supported = false;
  attrs.ptz_unsupported_reason = "No <control>";
  const html = render();
  assert.match(html,/PTZ unavailable. No &lt;control&gt;/);
  assert.doesNotMatch(html,/data-pan=|data-service="zoom"/);
});

test("seven restored camera records appear only as disabled options", () => {
  const {card,states,render} = setup({entry_id:"A"});
  card._hass.entities = {};
  for (let n=2;n<=8;n++) {
    const id = "camera.placeholder_"+n;
    card._hass.entities[id]={platform:"ha_hikvision_bridge",config_entry_id:"A"};
    states[id]={state:"unavailable",attributes:{friendly_name:"Camera 01",restored:true}};
  }
  const html=render();
  assert.match(html,/1 of 8 available/);
  assert.equal((html.match(/disabled>\s*<span class="hc-number"/g)||[]).length,7);
  assert.equal((html.match(/data-cam=/g)||[]).length,1);
  assert.equal(card.cameras.length,1);
  assert.equal(card.selectedCamera.channel,"1");
});

test("picker honors entry scope, manual selection, visibility and escaping", () => {
  const {states,card,render}=setup({entry_id:"A"});
  for(const entry_id of ["A","B"]) states["camera.off"+entry_id]={
    state:"unavailable",attributes:{channel:2,entry_id,friendly_name:entry_id+" <offline>"}
  };
  assert.match(render(),/A &lt;offline&gt;/);
  assert.doesNotMatch(render(),/B &lt;offline&gt;/);
  card.config.auto_discover=false;
  card.config.cameras=[{camera_entity:"camera.a_camera_1"}];
  assert.doesNotMatch(render(),/hc-picker|offline&gt;/);
  card.config.auto_discover=true;
  card.config.show_camera_chips=false;
  assert.doesNotMatch(render(),/hc-picker|offline&gt;/);
});

test("numbered buttons disambiguate identical names and flag current motion", () => {
  const {attrs,states,render}=setup();
  states["camera.a_camera_2"]={state:"idle",attributes:{...attrs,channel:"2"}};
  states["binary_sensor.motion"]={state:"on",attributes:{channel:"2",entry_id:"A",alarm_key:"motion_2"}};
  const html=render();
  assert.match(html,/CH 01 · Front &lt;door&gt;, Selected/);
  assert.match(html,/CH 02 · Front &lt;door&gt;, Motion/);
});

test("manual grid selection overrides previous focus and targets the selected feed", () => {
  const {card,attrs,states}=setup();
  states["camera.a_camera_2"]={state:"idle",attributes:{...attrs,channel:"2"}};
  card._gridMode=true;
  card._gridFocusChannel=card._cameraKey(card.cameras[0]);
  card._gridManualFocusUntil=Date.now()+10000;
  card.render=()=>{};
  card.selectCamera(1);
  assert.equal(card._resolveGridFocusChannel(),card._cameraKey(card.cameras[1]));
});

test("recent time stages the exact instant until Play is pressed", async () => {
  const {card,attrs,calls,render}=setup();
  attrs.playback_requested_time="2026-01-01T12:00:00Z";
  card._playbackOverlayVisible=true;
  assert.match(render(),/15 min ago/);
  card._setRecentTime(15);
  const instant=card.getPlaybackState().quickInstant;
  assert.ok(Math.abs(Date.now()-Date.parse(instant)-900000)<5000);
  assert.equal(calls.length,0);
  await card.startPlayback();
  assert.equal(calls[0].timestamp,instant);
  assert.equal(calls[0].entity_id,"camera.a_camera_1");
});

function audioPanel(status="idle",extra={}) {
  const fixture=setup();
  const {states,card}=fixture;
  card._videoAccessoryPanel="audio_console";
  const attributes={channel:"1",entry_id:"A",bridge_role:"audio_native_stream_status",
    enabled:true,classifier_enabled:false,frames_ingested:0,sample_count:0,...extra};
  states["sensor.renamed_microphone"]={state:status,attributes};
  const state=()=>card._getAudioSentinelState(card.refsForChannel(card.selectedCamera));
  return {...fixture,state,attributes};
}

test("idle audio never gives a monitoring or all-clear indication",()=>{
  const {render,state}=audioPanel();
  assert.equal(state().inputStatus,"Idle");
  assert.doesNotMatch(render(),/>monitoring<|>no gunshot<|Receiving audio|Last result accepted/);
});

test("old sample totals cannot prove audio is reaching the current stream",()=>{
  const {state,attributes}=audioPanel("running",{frames_ingested:70,sample_count:90000,
    native_stream_started_at:new Date().toISOString(),native_stream_last_audio:new Date(Date.now()-2000).toISOString()});
  assert.equal(state().inputStatus,"Waiting for audio");
  attributes.native_stream_started_at=new Date(Date.now()-90000).toISOString();
  attributes.native_stream_last_audio=new Date(Date.now()-30000).toISOString();
  assert.equal(state().inputStatus,"No recent audio");
  attributes.native_stream_last_audio=new Date().toISOString();
  assert.equal(state().inputStatus,"Receiving audio");
});

test("levels-only start does not silently enable classification",async()=>{
  const {state,attributes,card,calls}=audioPanel();
  await card._toggleAudioStream(state(),"sub");
  attributes.classifier_enabled=true;
  await card._toggleAudioStream(state(),"main");
  assert.deepEqual(calls.map(c=>[c.profile,c.classifier,c.entry_id,c.channel]),[["sub",false,"A","1"],["main",true,"A","1"]]);
});

test("a running input with no samples can still be stopped",async()=>{
  const {state,card,calls}=audioPanel("running");
  await card._toggleAudioStream(state(),"active");
  assert.deepEqual(calls.map(c=>c.service),["audio_stop_stream"]);
});

test("fallback classifier is distinct from the model and does not leak runtime errors",()=>{
  const {state,attributes,render}=audioPanel("running",{classifier_enabled:true,
    native_stream_last_audio:new Date().toISOString(),classifier_runtime_status:"error",
    classifier_runtime_backend:"signal_heuristic",classifier_runtime_error:"sensitive-debug-text"});
  assert.equal(state().runtime,"Heuristic fallback");
  assert.match(render(),/YAMNet unavailable/);
  assert.doesNotMatch(render(),/sensitive-debug-text/);
  attributes.classifier_runtime_status="ready";
  attributes.classifier_runtime_backend="yamnet";
  assert.equal(state().runtime,"YAMNet");
});

test("a service failure gives feedback without showing private error details",async()=>{
  const {card,state,render}=audioPanel();
  card._hass.callService=async()=>{throw new Error("private-stream-address")};
  await card._toggleAudioStream(state(),"active");
  assert.match(render(),/Could not start monitoring/);
  assert.doesNotMatch(render(),/private-stream-address/);
});

test("stopped audio does not replay previous results as current",()=>{
  const {render,state}=audioPanel("stopped",{classifier_enabled:true,last_classifier_accepted:true,
    native_stream_last_audio:new Date().toISOString(),classifier_runtime_status:"ready"});
  assert.equal(state().receiving,false);
  assert.doesNotMatch(render(),/Last result accepted|Receiving audio/);
});

function alarmPanel(ports=["1","2","3","4"]) {
  const fixture=setup();
  const {card,states}=fixture;
  card._videoAccessoryPanel="alarm";
  const stream=states["binary_sensor.recorder_connection"]={state:"on",attributes:{
    entry_id:"A",bridge_role:"alarm_stream",alarm_inventory_available:true,alarm_input_ids:ports
  }};
  return {...fixture,stream};
}

test("an earlier detection does not imply a fresh motion report after reconnect",()=>{
  const {card,states,stream}=alarmPanel();
  const last="2026-12-16T04:44:23+00:00", since="2026-12-16T04:55:00+00:00";
  stream.attributes.stream_connected_at=since;
  const attrs={motion_days:[{count:9}],last_motion_at:last,motion_report_status:"awaiting_report"};
  states["sensor.today"]={state:"9",attributes:attrs};
  const data=()=>card._buildAlarmDashboardData({alarmStream:"binary_sensor.recorder_connection"}, {}, {motionToday:"sensor.today"});
  assert.equal(data().cameraAlarmRows[0].value,"Awaiting first report");
  assert.equal(data().cameraAlarmRows[1].value,card.formatDateTimeLocal(last).replace("T"," "));
  assert.equal(data().cameraAlarmRows[2].value,card.formatDateTimeLocal(since).replace("T"," "));
  assert.match(data().explanation,/motion start or stop/);
  assert.equal(data().activeCount,0);
  stream.state="off";
  assert.equal(data().cameraAlarmRows[0].value,"Unavailable");
  stream.state="on";
  attrs.restored=true;
  assert.equal(data().cameraAlarmRows[0].value,"No report");
});

test("heartbeat-only input reports connection health without claiming alarm coverage",()=>{
  const {render,stream}=alarmPanel();
  Object.assign(stream.attributes,{alarm_messages_received:12,alarm_heartbeats:12,
    alarm_last_heartbeat:"2026-12-15T12:01:04Z",alarm_events_applied:0,alarm_events_ignored:0,alarm_recent_messages:[]});
  const html=render();
  assert.match(html,/Last heartbeat/);
  assert.match(html,/Events ignored/);
  assert.match(html,/Only heartbeats received/);
  assert.match(html,/0 of 11 alarm states/);
  assert.doesNotMatch(html,/Channel not found|All clear/);
});

test("alarm history excludes heartbeat placeholders but keeps genuine camera reports",()=>{
  const {card}=alarmPanel();
  const html=card._renderAlarmMessages({alarm_messages_received:2,alarm_recent_messages:[
    {type:"videoloss",channel:"0",state:"inactive",result:"unknown_channel"},
    {type:"videoLoss",channel:"1",state:"inactive",result:"applied"}
  ]});
  assert.match(html,/1 of 1/);
  assert.match(html,/videoLoss · CH 1/);
  assert.doesNotMatch(html,/Channel not found|CH 0/);
});

test("last motion is selected per camera and never inflates alarm coverage",()=>{
  const {card,states,stream,render}=alarmPanel();
  const stamp="2026-12-15T12:00:02+00:00";
  stream.attributes.last_event_type="disk_full";
  stream.attributes.last_event_at="2026-12-15T12:01:01+00:00";
  const attrs={entry_id:"A",channel:"1",alarm_key:"motion_1",last_motion_at:stamp};
  states["binary_sensor.gate"]={state:"off",attributes:attrs};
  states["binary_sensor.other"]={state:"on",attributes:{...attrs,channel:"2",alarm_key:"motion_2",last_motion_at:"2024-01-01T00:00:00Z"}};
  const html=render();
  assert.match(html,/Last motion/);
  assert.ok(html.includes(card.formatDateTimeLocal(stamp).replace("T"," ")));
  assert.doesNotMatch(html,/2024-01/);
  assert.match(html,/1 of 11 alarm states/);
});

test("motion timeout is distinguishable from an explicit clear or missing stream",()=>{
  const {card,states}=alarmPanel();
  const sensor=states["binary_sensor.gate"]={state:"off",attributes:{cleared_by_timeout:true}};
  const row=()=>card._buildAlarmDashboardData({}, {}, {motion:"binary_sensor.gate"}).cameraAlarmRows[0];
  assert.equal(row().value,"Idle · 30 s timeout");
  assert.equal(row().level,"neutral");
  sensor.state="on";
  assert.equal(row().value,"Active");
  sensor.state="unavailable";
  assert.equal(row().value,"Unavailable");
  sensor.state="off";
  sensor.attributes.cleared_by_timeout=false;
  assert.equal(row().value,"Idle");
});

test("last motion avoids fabricated times from missing or restored attributes",()=>{
  const {card,states}=alarmPanel();
  const e=states["binary_sensor.gate"]={state:"on",attributes:{}};
  const history=()=>card._buildAlarmDashboardData({}, {}, {motion:"binary_sensor.gate"})
    .cameraAlarmRows.find(row=>row.name==="Last motion");
  assert.equal(history(),undefined);
  for(const stamp of [null,"","invalid"]){
    e.attributes.last_motion_at=stamp;
    assert.equal(history().value,"No report");
  }
  e.attributes={restored:true,last_motion_at:"2026-12-15T13:12:00Z"};
  assert.equal(history(),undefined);
});

// Independent streams, sound choices and event replay
function soundPanel() {
  const env=setup();
  const {card,states}=env;
  card._videoAccessoryPanel="audio_console";
  const a={entry_id:"A",channel:"1",bridge_role:"audio_native_stream_status",
    sentinel_enabled:true,sentinel_total:1,sentinel_listening:["2"],sentinel_missing:[],
    sentinel_available:["1","2"],sentinel_channels:["2"],sentinel_sounds:["speech"],
    sentinel_sound_options:["speech","dog_bark","cough"],sentinel_sound_defaults:["speech","dog_bark"],
    native_stream_error:"FFmpeg reported a stream error",native_stream_last_audio:new Date().toISOString()};
  states["sensor.stream"]={state:"running",attributes:a};
  states["sensor.sounds"]={state:"2",attributes:{entry_id:"A",channel:"1",bridge_role:"sentinel_today",
    sound_counts:{speech:2},sentinel_days:[{date:"2026-12-15",count:2,complete:false},
    {date:"2026-12-14",count:0,complete:true},{date:"2026-12-13",count:null,complete:false}]}};
  return env;
}

test("an independent microphone stop remains above FFmpeg warnings and targets one camera",async()=>{
  const {card,states,render,calls}=soundPanel();
  const html=render();
  assert.match(html,/Individual session/);
  assert.match(html,/Stop monitoring · Front/);
  assert.match(html,/Audio is arriving. Last warning/);
  assert.ok(html.indexOf("Stop monitoring ·")<html.indexOf("FFmpeg reported"));
  assert.doesNotMatch(html,/hik-audio-note fill[^<]*><ha-icon icon="mdi:alert"/);
  await card._toggleAudioStream(card._getAudioSentinelState({audioStreamStatus:"sensor.stream"}),"active");
  assert.equal(calls[0].service,"audio_stop_stream");
  assert.equal(String(calls[0].channel),"1");
  states["sensor.stream"].state="stopped";
  assert.doesNotMatch(render(),/FFmpeg reported/);
  states["sensor.stream"].state="error";
  states["sensor.stream"].attributes.native_stream_active=true;
  assert.match(render(),/Stop monitoring ·/);
  states["sensor.stream"].attributes.sentinel_channels=["1"];
  assert.doesNotMatch(render(),/id="hik-sentinel-stream-toggle"/);
});

test("sound preferences save without changing listening state or camera selection",async()=>{
  const {card,render,calls}=soundPanel();
  assert.match(render(),/Choose sounds · 1/);
  const draft=card._soundDraft={entry:"A",selected:new Set(["cough"]),defaults:new Set(["speech","dog_bark"]),
    available:["speech","dog_bark","cough"],search:"dog"};
  assert.match(render(),/Restore defaults/);
  assert.match(render(),/data-sound="dog_bark"/);
  await card._saveSounds(draft);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{service:"audio_sentinel",entry_id:"A",sounds:["cough"]}]);
  draft.selected=new Set(draft.defaults);
  card._soundDraft=draft;
  await card._saveSounds(draft);
  assert.equal(calls[1].sounds,"default");
  draft.entry="B";
  card._soundDraft=draft;
  await card._saveSounds(draft);
  assert.equal(calls.length,2);
});

test("Sentinel calendar keeps sound labels, confidence and ten-second replay separate from motion",async()=>{
  const {card,render,calls,states}=soundPanel();
  card._soundHistoryOpen="A";
  const html=render();
  assert.match(html,/Sentinel detections today · 2/);
  assert.match(html,/0 detections/);
  assert.match(html,/No data/);
  assert.match(html,/Sound history/);
  card._hass.callWS=async m=>{
    assert.equal(m.type,"ha_hikvision_bridge/sentinel_history");
    assert.equal(m.entity_id,"camera.a_camera_1");
    return {day:m.day,total:2,offset:m.offset,retained:1,
      events:[{time:1797253200,playback:1797253200,label:"speech <tag>",confidence:0.713}]};
  };
  await card._loadMotionDay(card.selectedCamera,"2026-12-15",0,true);
  const detail=render();
  assert.match(detail,/speech &lt;tag&gt; · 71%/);
  assert.match(detail,/latest 1 detections/);
  assert.doesNotMatch(detail,/>Older</);
  assert.ok(!card._motionPage);
  await card._playMotion(card.selectedCamera,card._soundPage,0);
  assert.equal(calls.at(-1).timestamp,new Date(1797253190000).toISOString());
  states["sensor.sounds"].attributes.restored=true;
  assert.equal(card._soundSummary("sensor.sounds"),null);
});

function motionPanel() {
  const setup = alarmPanel();
  const {states}=setup;
  states["sensor.gate_total"]={state:"5",attributes:{entry_id:"A",channel:"1",bridge_role:"motion_today",
    sample_days:3,typical_by_now:2,more_than_usual:true,
    motion_days:[{date:"2026-12-15",count:5,complete:true},{date:"2026-12-14",count:0,complete:true},
      {date:"2026-12-13",count:null,complete:false},{date:"2026-12-12",count:1,complete:false}]}};
  return setup;
}

test("motion calendar distinguishes zeros, missing data and incomplete days",()=>{
  const {render,states}=motionPanel();
  const html=render();
  assert.match(html,/More motion than usual/);
  assert.match(html,/0 detections/);
  assert.match(html,/No data/);
  assert.match(html,/1 detection · Partial/);
  assert.match(html,/data-motion-date="2026-12-15"/);
  states["sensor.gate_total"].attributes.restored=true;
  assert.doesNotMatch(render(),/hc-motion-days/);
});

test("motion history discards late results and refuses cross-camera replay", async()=>{
  const {card,states,render,calls}=motionPanel();
  render();
  const cam=card.selectedCamera;
  let resolve;
  card._hass.callWS=()=>new Promise(r=>{resolve=r;});
  const first=card._loadMotionDay(cam,"2026-12-15");
  const old=card._motionPage;
  card._hass.callWS=async m=>({day:m.day,total:1,offset:0,events:[{time:1797253200,playback:1797253195}]});
  await card._loadMotionDay(cam,"2026-12-12");
  resolve({day:"2026-12-15",total:5,offset:0,events:[{time:1797253200,playback:1797253200}]});
  await first;
  assert.equal(card._motionPage.day,"2026-12-12");
  await card._playMotion(cam,old,0);
  states[cam.camera_entity].attributes.identity_uncertain=true;
  await card._playMotion(cam,card._motionPage,0);
  assert.equal(calls.length,0);
});

test("motion list handles errors, recording controls and the NVR event offset",async()=>{
  const {card,render,calls}=motionPanel();
  render();
  const cam=card.selectedCamera;
  card._hass.callWS=async()=>{throw Error("private payload");};
  await card._loadMotionDay(cam,"2026-12-12");
  assert.match(render(),/History unavailable/);
  assert.doesNotMatch(render(),/private payload/);
  card._hass.callWS=async m=>({day:m.day,total:1,offset:m.offset,events:[{time:1797253200,playback:1797253195}]});
  await card._loadMotionDay(cam,"2026-12-12");
  card.config.show_playback_panel=false;
  assert.match(render(),/Recording playback unavailable/);
  await card._playMotion(cam,card._motionPage,0);
  assert.equal(calls.length,0);
  card.config.show_playback_panel=true;
  await card._playMotion(cam,card._motionPage,0);
  assert.equal(calls.at(-1).timestamp,new Date(1797253185000).toISOString());
  assert.equal(calls.at(-1).entity_id,cam.camera_entity);
});

function zeroSetup(options={}) {
  const result=setup({grid_source:"channel_zero",...options});
  const {states,card}=result;
  states["camera.a_camera_3"]={state:"idle",attributes:{entry_id:"A",channel:"3",online:true}};
  states["camera.zero"]={state:"idle",attributes:{entry_id:"A",bridge_role:"channel_zero",stream_id:"001"}};
  card._hass.entities={"camera.zero":{platform:"ha_hikvision_bridge",config_entry_id:"A"}};
  return result;
}

test("Channel Zero is opt-in and does not inflate camera counts or enter control discovery",()=>{
  const {card,states}=zeroSetup({grid_source:"individual"});
  assert.equal(card.cameras.length,2);
  assert.equal(card._unavailableCameras().length,0);
  assert.doesNotMatch(card._renderGridView(),/hik-channel-zero/);
  card.config.grid_source="channel_zero";
  assert.match(card._renderGridView(),/hik-channel-zero/);
  assert.deepEqual([...card._zeroPlan.positions],["1","2","3","4"]);
  states["camera.zero"].attributes.restored=true;
  assert.doesNotMatch(card._renderGridView(),/hik-channel-zero/);
});

test("Channel Zero rejects ambiguous, cross-recorder and playback sources",()=>{
  const {card,states,attrs}=zeroSetup();
  const plan=()=>card._channelZeroPlan(card.cameras);
  attrs.playback_active=true;
  assert.match(plan().reason,/playback/);
  attrs.playback_active=false;
  states["camera.zero2"]=states["camera.zero"];
  assert.match(plan().reason,/unavailable/);
  delete states["camera.zero2"];
  states["camera.a_camera_3"].attributes.entry_id="B";
  assert.match(plan().reason,/one recorder/);
  states["camera.a_camera_3"].attributes.entry_id="A";
  card._hass.entities["camera.zero"].config_entry_id="B";
  assert.match(plan().reason,/unavailable/);
});

test("custom tile layout preserves blank slots and rejects duplicate and malformed mappings",()=>{
  const {card}=zeroSetup({channel_zero_layout:"3,0/0,1"});
  const html=card._renderGridView();
  assert.ok(html.indexOf("Open channel 3")<html.indexOf("Open channel 1"));
  assert.equal(html.match(/data-zero-camera=/g).length,2);
  for (const layout of ["1,3/1,0","1,3/2","1,<img>","0,0","99"]) {
    card.config.channel_zero_layout=layout;
    assert.match(card._renderGridView(),/Check Channel Zero layout/);
  }
});

test("connected stream with four unreported inputs shows all eleven unknown states",()=>{
  const {render}=alarmPanel();
  const html=render();
  assert.match(html,/Stream connected. 0 of 11/);
  assert.match(html,/0 of 4 reported/);
  assert.match(html,/Alarm input 4/);
  assert.match(html,/None yet/);
  assert.doesNotMatch(html,/All clear|Disconnected/);
});

test("quiet stream distinguishes unreported states from unsupported messages",()=>{
  const {render,stream}=alarmPanel();
  Object.assign(stream.attributes,{alarm_messages_received:28,alarm_events_applied:0,alarm_recent_messages:[
    {type:"KeepAlive",state:null,channel:null,received:"2026-12-15T12:00:01Z",result:"unsupported_type"}
  ]});
  const html=render();
  assert.match(html,/Awaiting alarm reports/);
  assert.match(html,/Recent messages · 1 of 28/);
  assert.match(html,/KeepAlive/);
  assert.match(html,/Unrecognized type/);
  assert.doesNotMatch(html,/Incomplete coverage|All clear|Stream disconnected/);
  stream.state="off";
  assert.doesNotMatch(render(),/KeepAlive|Recent messages|Awaiting alarm reports/);
});

test("old bridges show counters and no fabricated alarm history",()=>{
  const {render,stream}=alarmPanel();
  Object.assign(stream.attributes,{alarm_messages_received:28,alarm_events_applied:0});
  assert.match(render(),/provides counters only/);
  stream.attributes.alarm_recent_messages=[];
  assert.match(render(),/Waiting for the recorder to send/);
});

test("message history escapes fields, labels inputs and caps the display",()=>{
  const {render,stream}=alarmPanel();
  Object.assign(stream.attributes,{alarm_messages_received:51,alarm_events_applied:1,alarm_recent_messages:[
    {type:"IO",state:"active",channel:"3",result:"applied"},
    {type:"<img>",state:"<svg>",channel:"<script>",result:"__proto__"},
    ...Array.from({length:49},(_,i)=>({type:"notice"+i,result:"unknown_channel"}))
  ]});
  const html=render();
  assert.match(html,/IO · Input 3/);
  assert.match(html,/hc-applied">Applied/);
  assert.match(html,/&lt;img&gt;/);
  assert.match(html,/Channel not found/);
  assert.match(html,/50 of 51/);
  assert.doesNotMatch(html,/<img>|<svg>|<script>|notice48/);
});

test("temporary entity loss keeps the selection, explains recovery and never redirects controls",()=>{
  const {card,render,states,calls}=setup();
  const original=states["camera.a_camera_1"];
  render();
  states["camera.a_camera_1"]={state:"unavailable",attributes:{}};
  assert.match(render(),/Cameras temporarily unavailable/);
  states["camera.a_camera_2"]={state:"idle",attributes:{entry_id:"A",channel:"2",online:true}};
  assert.match(render(),/Selected camera unavailable/);
  assert.equal(card.selectedCamera,null);
  states["camera.a_camera_1"]=original;
  render();
  assert.equal(card.selectedCamera.channel,"1");
  assert.equal(calls.length,0);
});

test("disconnect is distinct from a quiet connection and hides stale event details",()=>{
  const {render,stream}=alarmPanel();
  stream.state="off";
  stream.attributes.last_event_type="stale-event";
  assert.match(render(),/event stream disconnected/);
  assert.doesNotMatch(render(),/stale-event|Waiting for the first/i);
  stream.state="unavailable";
  assert.match(render(),/stream status unavailable/);
});

test("live alarms remain prominent despite partial coverage",()=>{
  const {render,stream,states}=alarmPanel();
  Object.assign(stream.attributes,{last_event_type:"motion",alarm_messages_received:6,alarm_events_applied:1});
  states["binary_sensor.patio"]={state:"on",attributes:{entry_id:"A",channel:"1",alarm_key:"motion_1"}};
  const html=render();
  assert.match(html,/1 active · 10 alarm states unknown/);
  assert.doesNotMatch(html,/partial coverage/);
  assert.match(html,/Some only report when their state changes/);
  assert.match(html,/1 of 11/);
  assert.match(html,/Messages received/);
  assert.match(html,/Events applied/);
});

test("all clear requires explicit inventory and fresh off reports",()=>{
  const {render,stream,states}=alarmPanel([]);
  for (const type of ["motion","video_loss","intrusion","line_crossing","tamper"]) {
    states["binary_sensor."+type]={state:"off",attributes:{entry_id:"A",channel:"1",alarm_key:type+"_1"}};
  }
  for (const role of ["disk_error","disk_full"]) {
    states["binary_sensor."+role]={state:"off",attributes:{entry_id:"A",bridge_role:role}};
  }
  assert.match(render(),/All clear/);
  assert.match(render(),/None configured/);
  states["binary_sensor.motion"].attributes.restored=true;
  assert.doesNotMatch(render(),/All clear/);
  states["binary_sensor.motion"].attributes.restored=false;
  delete stream.attributes.alarm_inventory_available;
  assert.doesNotMatch(render(),/All clear/);
});

// Stable release checks for playback, recorder connectivity and Sentinel cleanup.
function recordingFixture() {
  const context = setup();
  const {card,attrs} = context;
  Object.assign(attrs, {playback_active:true, playback_requested_time:"2026-08-01T12:00:00Z",
    playback_clip_start_time:"2026-08-01T12:00:00Z", playback_clip_end_time:"2026-08-01T12:05:00Z"});
  const state = card.syncPlaybackState(attrs);
  state.preset = 5;
  const video = {currentTime:30, readyState:4, seekable:{length:1,start:()=>0}};
  card._findNestedSelector = () => video;
  card.render = () => {};
  return {...context,video,state};
}

test("a forward jump uses the playhead even with an unsubmitted time edit", async () => {
  const {card,state,calls} = recordingFixture();
  state.currentTime = state.pendingTime = "2026-08-01T12:03:00";
  await card.seekPlayback(1);
  assert.equal(calls[0].timestamp,"2026-08-01T12:00:35.000Z");
});

test("pause never captures a missing, failed or undecoded frame",()=>{
  const {card}=setup();
  for(const video of [null,{videoWidth:64,videoHeight:36,readyState:1},
    {videoWidth:64,videoHeight:36,readyState:4,error:{}}]){
    card._findNestedSelector=()=>video;
    assert.equal(card._freezeRecording({}),null);
  }
});

test("resume restores the media position captured before detaching the player", async () => {
  const {card,video,calls} = recordingFixture();
  card.pausePlayback();
  video.currentTime = 0;
  await card.resumePlayback();
  assert.equal(calls[0].timestamp,"2026-08-01T12:00:30.000Z");
});

test("a paused backward jump remains local until resume", async () => {
  const {card,calls} = recordingFixture();
  card.pausePlayback();
  await card.seekPlayback(-1);
  assert.equal(calls.length,0);
  await card.resumePlayback();
  assert.equal(calls[0].timestamp,"2026-08-01T12:00:25.000Z");
});

test("buffering and a sliding seekable range retain the original media origin", async () => {
  const {card,video,state,attrs,calls} = recordingFixture();
  video.currentTime = 120;
  video.seekable.start = () => 120;
  card._recordingPosition(state,attrs,video);
  video.currentTime = 150.25;
  video.readyState = 2;
  video.seekable.start = () => 135;
  await card.seekPlayback(1);
  assert.equal(calls[0].timestamp,"2026-08-01T12:00:35.000Z");
});

test("pause near a recording boundary respects the end and original time offset", async () => {
  const {card,video,attrs,calls} = recordingFixture();
  attrs.playback_requested_time = "2026-08-01T14:00:00+02:00";
  card.syncPlaybackState(attrs);
  video.currentTime = 301;
  card.pausePlayback();
  await card.resumePlayback();
  assert.equal(calls[0].timestamp,"2026-08-01T12:04:59.000Z");
});

test("a new recording from another client clears the old pause position", () => {
  const {card,attrs,state} = recordingFixture();
  card.pausePlayback();
  attrs.playback_requested_time = "2026-08-01T12:02:00Z";
  card.syncPlaybackState(attrs);
  assert.equal(state.pausedAt,null);
  assert.equal(state.paused,false);
});

test("grid tiles distinguish recording playback visually and for a screen reader", () => {
  const {card,attrs} = setup();
  attrs.playback_active = true;
  const grid = card._renderGridView();
  assert.match(grid,/aria-label="[^"]*Recording playback/);
  assert.match(grid,/class="hc-grid-recorded">Playback/);
  attrs.playback_active = false;
  assert.doesNotMatch(card._renderGridView(),/Recording playback|hc-grid-recorded/);
});

test("unknown connectivity is distinct from an outage and cannot authorize movement", () => {
  const {card,attrs,states,render} = setup();
  attrs.online = null;
  states["binary_sensor.a_camera_1_online"] = {state:"unknown",attributes:{entry_id:"A",channel:"1"}};
  const view = render();
  assert.match(view,/Connectivity unknown/);
  assert.doesNotMatch(view,/Camera offline/);
  assert.match(card._renderGridView(),/Connectivity unknown/);
  assert.equal(card.canPtz(),false);
  assert.equal(card._connectivity({online:true},{state:"off"}),false);
  assert.equal(card._connectivity({online:false},{state:"on"}),false);
  assert.equal(card._connectivity({online:true},{state:"unavailable"}),true);
});

test("a failed Sentinel stop offers a stop retry instead of starting monitoring", () => {
  const {card} = setup();
  const view = card._renderRecorderAudio({sentinel_enabled:false,sentinel_status:"cleanup_failed"});
  assert.match(view,/Microphone shutdown incomplete/);
  assert.match(view,/id="hc-sentinel-all" data-enabled="true"/);
  assert.match(view,/Retry stop/);
});

function debugSetup() {
  const state = setup({debug:{enabled:true}});
  const {card,render} = state;
  delete card._pushDebug;
  card._debugOverlayOpen = true;
  render();
  card._debugEntries = [];
  return state;
}

test("debug summary distinguishes missing events, unmatched filters and unknown connectivity", () => {
  const {card,attrs,states,render} = debugSetup();
  states["binary_sensor.a_camera_1_online"]={state:"unavailable",attributes:{entry_id:"A",channel:"1",bridge_role:"online"}};
  delete attrs.online;
  const view=render().split('aria-label="Debug dashboard"').pop();
  assert.match(view,/Waiting for events/);
  assert.match(view,/Connectivity unknown/);
  assert.match(view,/Front &lt;door&gt;/);
  assert.match(view,/Card only/);
  assert.doesNotMatch(view,/Overlay false|data-debug-select=/);
  card._debugSearchQuery="nothing";
  assert.match(render(),/No matching events/);
  card._debugOverlayOpen=false;
  assert.doesNotMatch(render(),/class="hd-panel"/);
});

test("debug events merge chronologically, retaining recorder scope, warning level and trace", () => {
  const {card,render}=debugSetup();
  card._pushDebug("video","info","recent","Video ready");
  const event={id:"dbg-1",ts:"2001-01-01T10:00:00Z",level:"warning",category:"ptz",
    event:"older",context:{trace_id:"trace-1"},message:"Check recorder"};
  card._syncBackendDebugEntries([event]);
  card._syncBackendDebugEntries([event]);
  const entries=card._getFilteredDebugEntries();
  assert.equal(entries.length,2);
  assert.equal(entries[0].event,"recent");
  assert.equal(entries[1].camera,"");
  assert.equal(entries[1].level,"warn");
  assert.equal(card._getLatestTraceIdForCategory("ptz"),"trace-1");
  card._debugFilters={categories:["ptz"],levels:["warn"]};
  assert.equal(card._getFilteredDebugEntries().length,1);
  assert.match(render(),/data-debug-select="backend:dbg-1"/);
});

test("debug event output escapes markup and redacts credentials in messages and exports", () => {
  const {card,render}=debugSetup();
  const entry=card._pushDebug("video","error","video_error",
    '<img src=x> https://admin:private@camera/stream?token=private Authorization: Bearer private',
    {access_token:"private",path:"rtsp://admin:private@camera/"});
  card._debugSelectedKey=card._debugRowKey(entry);
  const view=render();
  assert.match(view,/&lt;img src=x&gt;/);
  assert.doesNotMatch(view,/private|<img src=x>/);
  assert.doesNotMatch(card.formatDebugEntryText(entry),/private/);
});

test("repeated audio probes log only state changes while debug is active", () => {
  const {card}=debugSetup();
  for (const hasMedia of [true,true,false,false,true]) card._pushAudioDebug("media_sync_probe",{hasMedia});
  assert.equal(card._debugEntries.length,3);
  card._debugOverlayOpen=false;
  card._pushAudioDebug("media_sync_probe",{hasMedia:false});
  assert.equal(card._debugEntries.length,3);
});

test("debug records a single loss and recovery when cameras temporarily disappear", () => {
  const {card,states,render}=debugSetup();
  const camera=states["camera.a_camera_1"];
  states["camera.a_camera_1"]={state:"unavailable",attributes:{}};
  render();
  render();
  states["camera.a_camera_1"]=camera;
  const view=render();
  assert.match(view,/Available cameras changed from 1 to 0/);
  assert.match(view,/Available cameras changed from 0 to 1/);
  const changes=card._debugEntries.filter(e=>e.event==="camera_count_changed");
  assert.equal(changes.length,2);
  assert.ok(changes.every(e=>!e.camera));
});

test("historical classifier results do not look active after their deadline", () => {
  const {card,states} = setup();
  states["sensor.tap"] = {state:"running",attributes:{
    native_stream_last_audio:new Date().toISOString(),classifier_enabled:true,
    last_classifier_accepted:true,classifier_current:false}};
  assert.equal(card._getAudioSentinelState({audioStreamStatus:"sensor.tap"}).classifierAccepted,false);
});
