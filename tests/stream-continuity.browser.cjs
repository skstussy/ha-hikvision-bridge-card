// Optional offline browser test. With Playwright and Chromium installed, run
// node tests/stream-continuity.browser.cjs. Set BROWSER_CHANNEL=chrome for Chrome.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

async function main() {
  const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || undefined});
  try {
    const page = await browser.newPage({offline:true, viewport:{width:417, height:520}});
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.setContent(`<style>
      body { margin:0 } main { width:375px; height:500px; overflow:auto }
      ha-card,ha-hikvision-bridge-card { display:block; overflow:hidden }
      ha-icon { display:inline-block; width:22px; height:22px }
    </style><main><ha-hikvision-bridge-card></ha-hikvision-bridge-card></main>`);
    await page.addScriptTag({path:path.resolve(__dirname,"../ha-hikvision-bridge-card.js")});
    await page.evaluate(() => {
      // A newly connected custom card can render its slot asynchronously.
      customElements.define("ha-card", class extends HTMLElement {
        connectedCallback() {
          const shadow = this.attachShadow({mode:"open"});
          queueMicrotask(() => shadow.append(document.createElement("slot")));
        }
      });
      window.stats = {connected:0, removed:0};
      customElements.define("test-player", class extends HTMLElement {
        connectedCallback() { stats.connected++; }
        disconnectedCallback() { stats.removed++; }
      });
      window.loadCardHelpers = async () => ({
        createCardElement(config) {
          const player = document.createElement("test-player");
          player.dataset.camera = config.entity;
          return player;
        }
      });
      window.card = document.querySelector("ha-hikvision-bridge-card");
      window.scroller = document.querySelector("main");
      window.states = {};
      const entities = {};
      for (let n=1; n<=8; n++) {
        const id = "camera.demo_camera_"+n;
        entities[id] = {platform:"ha_hikvision_bridge",config_entry_id:"demo"};
        states[id] = {state:"streaming",attributes:{entry_id:"demo",channel:String(n),
          friendly_name:"Camera "+n,online:true,ptz_supported:true,playback_supported:true,stream_mode:"webrtc"}};
      }
      states["sensor.audio"] = {state:"idle",attributes:{entry_id:"demo",channel:"1",
        bridge_role:"audio_native_stream_status",frames_ingested:0,sample_count:0}};
      window.update = () => { card.hass = {states:{...states},entities,callService:async()=>{}}; };
      card.setConfig({controls_mode:"toggle"});
      update();
    });
    await page.waitForSelector("test-player",{state:"attached"});
    const check = await page.evaluate(async () => {
      const player = card.querySelector("test-player");
      card._videoAccessoryPanel = "audio_console";
      card.render();
      await new Promise(requestAnimationFrame);
      const profile = card.querySelector("#hik-sentinel-profile");
      profile.focus();
      scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 60;
      const top = scroller.scrollTop;
      const positions = new Set();
      for (let i=1; i<=20; i++) {
        states["sensor.unrelated"] = {state:String(i),attributes:{}};
        update();
        await new Promise(requestAnimationFrame);
        positions.add(scroller.scrollTop);
      }
      const retained = document.activeElement === profile && profile.isConnected;
      for (let i=1; i<=10; i++) {
        states["sensor.audio"].attributes.frames_ingested = 615 + i;
        update();
        await new Promise(requestAnimationFrame);
        positions.add(scroller.scrollTop);
      }
      // Allow the bounded trailing audio refresh to flush the last sample.
      await new Promise(resolve=>setTimeout(resolve,200));
      return {top, positions:[...positions], retained, same:player === card.querySelector("test-player"),
        frames:card.querySelector(".hik-audio-console-overlay").innerText.includes("625"), ...stats};
    });
    console.log("Full card", check);
    assert.ok(check.top > 0);
    assert.deepEqual(check.positions,[check.top]);
    assert.ok(check.retained && check.same && check.frames);
    assert.equal(check.removed,0);
    assert.equal(check.connected,1);

    await page.evaluate(()=>{
      const player=card.querySelector("test-player");
      window.fitPlayer=player;
      const rtc=document.createElement("ha-web-rtc-player");
      const media=document.createElement("video");
      player.attachShadow({mode:"open"}).append(rtc);
      rtc.attachShadow({mode:"open"}).append(media);
      Object.defineProperties(media,{readyState:{value:4},videoWidth:{value:640},
        videoHeight:{value:480},paused:{value:false}});
      let time=0;
      rtc._peerConnection={getStats:async()=>[{kind:"video",type:"inbound-rtp",timestamp:time+=1500,
        framesPerSecond:19,bytesReceived:time*50}]};
      player.setConfig=config=>{media.style.objectFit=config.fit_mode;};
      player.setConfig(card._videoCardConfig);
      card._videoAccessoryPanel="stream_info";
      card.render();
    });
    await page.waitForFunction(()=>card.querySelector('[data-stream-value="bitrate"]')?.textContent==="400 kbps");
    assert.equal(await page.innerText('[data-stream-value="fps"]'),"19 FPS");
    assert.equal(await page.innerText('[data-stream-value="connection"]'),"WebRTC");
    assert.equal(await page.innerText('[data-stream-value="resolution"]'),"640 × 480 · 4:3");
    for(const [fit,expected] of [["fit","contain"],["fill","cover"],["stretch","fill"],["fit","contain"]]){
      await page.selectOption("#hc-video-fit",fit);
      assert.equal(await page.locator("test-player video").evaluate(v=>getComputedStyle(v).objectFit),expected);
      assert.ok(await page.evaluate(()=>fitPlayer===card.querySelector("test-player") && stats.removed===0));
    }
    await page.click("#hc-quality-toggle");
    await page.click("#hik-stream-info-overlay-close");
    await page.waitForFunction(()=>card.querySelector("[data-quality-overlay]")?.textContent.includes("WebRTC"));
    await page.evaluate(()=>{card._videoAccessoryPanel="stream_mode";card.render();});
    await page.waitForFunction(()=>card.querySelector('[data-stream-value="connection"]')?.textContent==="WebRTC");
    await page.evaluate(()=>{
      card._qualityOverride=false;
      card.render();
    });
    assert.equal(await page.innerText('[data-stream-value="connection"]'),"WebRTC");
    await page.click("#hik-stream-mode-overlay-close");
    assert.equal(await page.evaluate(()=>card._streamReadings),null);
    console.log("Fit, Fill and Stretch kept one player. WebRTC readings stopped when all diagnostics closed");

    await page.click("#hc-zoom-open");
    const zoomHost=page.locator("#hikvision-video-host");
    await zoomHost.scrollIntoViewIfNeeded();
    const boxZoom=await zoomHost.boundingBox();
    const midX=boxZoom.x+boxZoom.width/2, midY=boxZoom.y+boxZoom.height/2;
    await page.mouse.move(midX,midY);
    await page.mouse.wheel(0,-100);
    await page.waitForFunction(()=>card._zoom?.scale>1);
    await page.mouse.down();
    await page.mouse.move(midX+10,midY+10);
    await page.mouse.up();
    assert.ok(await page.evaluate(()=>card._zoom.x>0 && card._zoom.y>0 && fitPlayer.isConnected));
    await page.click("#hc-zoom-reset");
    assert.equal(await page.evaluate(()=>card._zoom.scale),1);
    const pinch=await zoomHost.evaluate(host=>{
      const {x,y,width,height}=host.getBoundingClientRect();
      const pointer=(pointerId,offset)=>({pointerId,clientX:x+width/2+offset,clientY:y+height/2,button:0,preventDefault(){}});
      host.setPointerCapture=()=>{};
      try {
        host.onpointerdown(pointer(1,-30));
        host.onpointerdown(pointer(2,30));
        host.onpointermove(pointer(1,-60));
        host.onpointermove(pointer(2,60));
        host.onpointerup(pointer(1,-60));
        host.onpointercancel(pointer(2,60));
        return [card._zoom.scale,card._zoom.points.size];
      } finally { delete host.setPointerCapture; }
    });
    assert.deepEqual(pinch,[2,0]);
    await page.click("#hc-zoom-in");
    await page.click("#hc-zoom-close");
    assert.ok(await page.evaluate(()=>!card._zoom && !card.querySelector(".hc-zooming") && fitPlayer.isConnected));
    await page.click("#hc-more");
    await page.click("#hc-quality-open");
    assert.equal(await page.locator(".hc-compare-row").count(),8);
    await page.click("#hc-quality-main");
    assert.equal(await page.locator("test-player").count(),1);
    assert.equal(await page.evaluate(()=>stats.removed),0);
    await page.click("#hc-quality-back");
    await page.click("#hc-more");
    console.log("Wheel zoom, pan, reset and eight-camera quality comparison retained one live player");

    await page.click("#hik-overlay-cycle-next");
    await page.waitForSelector('test-player[data-camera="camera.demo_camera_2"]',{state:"attached"});
    assert.equal(await page.evaluate(()=>stats.removed),1);
    // Simulate an HA update while the grid switch is physically held down.
    const toggle=page.locator("#hik-overlay-grid-toggle");
    await toggle.scrollIntoViewIfNeeded();
    const bounds=await toggle.boundingBox();
    await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
    await page.mouse.down();
    await page.evaluate(()=>{
      states["camera.demo_camera_2"].attributes.friendly_name="Updated";
      update();
    });
    await page.mouse.up();
    await page.waitForFunction(()=>card.querySelectorAll("test-player").length === 8);
    assert.equal(await toggle.getAttribute("aria-pressed"),"true");
    for(const width of [320,375,517,800,1280]){
      await page.setViewportSize({width,height:1200});
      const visible=await page.evaluate(w=>{
        scroller.style.width=w+"px";
        const view=card.querySelector("#hik-grid-view");
        const frame=view.getBoundingClientRect();
        return [...view.querySelectorAll("[data-grid-focus]")].filter(tile=>{
          const box=tile.getBoundingClientRect();
          return box.width>0 && box.height>0 && box.left>=frame.left && box.right<=frame.right &&
            box.top>=frame.top && box.bottom<=frame.bottom && tile.querySelector("test-player");
        }).length;
      },width);
      assert.equal(visible,8,"All eight tiles fit the grid at "+width);
    }
    const grid = await page.evaluate(async () => {
      const removed = stats.removed;
      states["camera.demo_camera_5"].attributes.friendly_name = "Renamed";
      for (let i=0;i<5;i++) update();
      await new Promise(requestAnimationFrame);
      return {removed:stats.removed-removed,players:card.querySelectorAll("test-player").length,
        renamed:card.querySelector("#hik-grid-view").innerText.includes("Renamed")};
    });
    assert.deepEqual(grid,{removed:0,players:8,renamed:true});
    console.log("Camera switch and grid", grid);

    await page.locator("[data-grid-focus]").nth(7).click();
    assert.equal(await page.evaluate(()=>card.selectedCamera.channel),"8");
    await page.click("#hik-overlay-grid-toggle");
    await page.waitForSelector('#hikvision-video-host test-player[data-camera="camera.demo_camera_8"]',{state:"attached"});
    console.log("Grid survives a mid-click update, fits all feeds, and returns to the selected camera");
    await page.click("#hik-overlay-cycle-next");
    await page.waitForSelector('#hikvision-video-host test-player[data-camera="camera.demo_camera_1"]',{state:"attached"});
    // Use a browser-generated local video track, without camera hardware or a network.
    await page.evaluate(()=>{
      states["camera.demo_zero"]={state:"idle",attributes:{entry_id:"demo",bridge_role:"channel_zero",stream_id:"001"}};
      const base=window.loadCardHelpers;
      window.originalHelpers=base;
      window.loadCardHelpers=async()=>({
        async createCardElement(config) {
          const player=(await base()).createCardElement(config);
          if(config.entity==="camera.demo_zero"){
            const video=document.createElement("video");
            const canvas=document.createElement("canvas");
            canvas.width=640;
            canvas.height=360;
            const ctx=canvas.getContext("2d");
            video.srcObject=canvas.captureStream(5);
            video.autoplay=true;
            video.muted=true;
            video.style.width="100%";
            player.attachShadow({mode:"open"}).appendChild(video);
            ctx.fillRect(0,0,640,360);
            window.zeroVideo=video;
          }
          return player;
        }
      });
      card.setConfig({grid_source:"channel_zero",channel_zero_layout:"1,2,3/4,5,6/7,8,0"});
      update();
    });
    await toggle.click();
    await page.waitForFunction(()=>window.zeroVideo?.readyState>=2 && !zeroVideo.paused,null,{timeout:5000});
    assert.equal(await page.locator("test-player").count(),1);
    assert.equal(await page.locator("[data-zero-camera]").count(),8);
    const stable=await page.evaluate(()=>{
      const first=card.querySelector("test-player");
      states["camera.demo_camera_5"].attributes.friendly_name="New yard";
      update();
      return {same:first===card.querySelector("test-player"),count:card.cameras.length,muted:zeroVideo.muted};
    });
    assert.deepEqual(stable,{same:true,count:8,muted:true});
    for (const w of [320,517,1000]) {
      assert.ok(await page.evaluate(width=>{
        scroller.style.width=width+"px";
        const frame=card.querySelector(".hc-zero-frame").getBoundingClientRect();
        return frame.width>0 && frame.height>0 && [...card.querySelectorAll("[data-zero-camera]")].every(el=>{
          const b=el.getBoundingClientRect();
          return b.width>0 && b.height>0 && b.left>=frame.left-1 && b.right<=frame.right+1 && b.bottom<=frame.bottom+1;
        });
      },w));
    }
    await page.getByRole("button",{name:/Open channel 2 ·/}).click({timeout:3000});
    await page.waitForSelector('#hikvision-video-host test-player[data-camera="camera.demo_camera_2"]',{state:"attached",timeout:3000});
    await toggle.click();
    await page.waitForSelector('#hik-channel-zero test-player',{state:"attached",timeout:3000});
    await page.locator("[data-grid-switch]").click();
    await page.waitForFunction(()=>card.querySelectorAll("#hik-grid-view test-player").length===8,null,{timeout:3500});
    await page.locator("[data-grid-switch]").click();
    await page.waitForSelector('#hik-channel-zero test-player',{state:"attached",timeout:3000});
    await page.waitForFunction(()=>window.zeroVideo?.readyState>=2 && !zeroVideo.paused,null,{timeout:5000});
    await page.waitForFunction(()=>card._zeroPlayer?.media===window.zeroVideo,null,{timeout:3000});
    await page.evaluate(()=>{zeroVideo.dispatchEvent(new Event("error"));});
    await page.waitForFunction(()=>card.querySelectorAll("#hik-grid-view test-player").length===8,null,{timeout:3500});
    assert.match(await page.locator(".hc-grid-title").innerText(),/Channel Zero video unavailable/);
    await page.locator("[data-grid-switch]").click();
    await page.waitForSelector('#hik-channel-zero test-player',{state:"attached",timeout:3000});
    await page.evaluate(()=>{states["camera.demo_zero"].state="unavailable"; update();});
    await page.waitForFunction(()=>card.querySelectorAll("#hik-grid-view test-player").length===8,null,{timeout:3500});
    await toggle.click();
    await page.evaluate(()=>{
      window.loadCardHelpers=window.originalHelpers;
      delete states["camera.demo_zero"];
      card.setConfig({controls_mode:"toggle"});
      update();
    });
    await page.click("#hik-overlay-cycle-prev");
    await page.waitForSelector('#hikvision-video-host test-player[data-camera="camera.demo_camera_1"]',{state:"attached",timeout:3500});
    console.log("Channel Zero single player, tile selection, manual and automatic fallbacks passed");
    await page.click("#hik-overlay-playback-toggle");
    await page.click("#hc-ago-15");
    await page.evaluate(()=>{ for (let i=0;i<5;i++) update(); });
    assert.equal(await page.locator("test-player, .hc-feed, .hc-media").count(),0);
    assert.equal(await page.locator("#hc-playback-empty").count(),1);
    await page.click("#hik-playback-stop-overlay");
    await page.waitForSelector("#hikvision-video-host test-player",{state:"attached"});
    console.log("Idle playback disconnects video until Return to live");
    await page.evaluate(()=>{
      Object.assign(states["sensor.audio"].attributes,{sentinel_enabled:true,sentinel_total:8,
        sentinel_listening:["1"],sentinel_missing:["2","3","4","5","6","7","8"],
        native_stream_last_audio:new Date().toISOString(),
        sentinel_last:{channel:"1",label:"birdsong",confidence:.86,timestamp:Date.now()/1000}});
      states["sensor.audio"].state="running";
      states["sensor.level"]={state:"0",attributes:{entry_id:"demo",channel:"1",bridge_role:"audio_level"}};
      window.livePlayer=card.querySelector("test-player");
      update();
    });
    await page.click("#hc-audio");
    assert.equal(await page.locator(".hc-mic").count(),8);
    assert.match(await page.locator(".hc-sound").innerText(),/Birdsong/);
    const checkLiveBadge=async withSound=>{
      const issues=await page.evaluate(withSound=>{
        const previous=scroller.style.width;
        const failures=[];
        for(const width of [280,340,780,1536]){
          scroller.style.width=width+"px";
          const rect=selector=>card.querySelector(selector)?.getBoundingClientRect();
          const host=rect("#hikvision-video-host");
          const badge=rect(".hc-feed.live");
          const sound=rect(".hc-sound");
          const clear=box=>box.width>0 && box.left>=host.left+host.width/2-1 &&
            box.right<=host.right && box.top>=host.top && box.bottom<=rect(".hc-media").top;
          if(!clear(badge) || Math.abs(host.right-badge.right-10)>1 || !!sound!==withSound ||
            (sound && (!clear(sound) || (sound.right>badge.left && sound.top<badge.bottom)))) failures.push(width);
        }
        scroller.style.width=previous;
        return failures;
      },withSound);
      assert.deepEqual(issues,[], "Live badge must clear the camera clock, toolbar and Sentinel caption");
    };
    await checkLiveBadge(true);
    await page.evaluate(()=>{
      states["sensor.level"].state="47";
      states["sensor.audio"].attributes.sentinel_last.timestamp=Date.now()/1000-7.7;
      for(const event of card._sounds.values()) event.at-=7700;
      update();
    });
    await page.waitForFunction(()=>card.querySelector("#hc-mic-0").innerText.includes("47%"));
    await page.waitForSelector(".hc-sound",{state:"detached"});
    await checkLiveBadge(false);
    console.log("Live badge stays at upper right with and without a Sentinel caption");
    await page.evaluate(()=>{
      window.commands=[];
      window.refreshAudio=(level="63")=>{
        const a=states["sensor.audio"].attributes;
        a.frames_ingested++;
        a.native_stream_last_audio=new Date().toISOString();
        a.sentinel_dropped=7;
        a.sentinel_diagnostics={timing_samples:1,windows:a.frames_ingested,analysed:20,model_ms:42};
        states["sensor.level"].state=level;
        card.hass={...card._hass,states:{...states},callService:async(_,service,data)=>commands.push({service,data})};
      };
      window.stopControl=card.querySelector("#hc-sentinel-all");
      window.nextFrameCount=states["sensor.audio"].attributes.frames_ingested+30;
      window.speakerControl=card.querySelector("#hik-speaker-toggle");
      window.micControl=card.querySelector("#hc-mic-0");
      for (let i=0;i<30;i++) refreshAudio();
    });
    await page.waitForFunction(()=>card.querySelector("#hc-mic-0").innerText.includes("63%"));
    await page.waitForFunction(()=>card.innerText.includes("20 / "+nextFrameCount));
    assert.deepEqual(await page.evaluate(()=>[stopControl.isConnected, speakerControl.isConnected,
      micControl.isConnected, card.querySelector(".hik-audio-terminal-grid").innerText.includes(String(nextFrameCount))]),
      [true,true,true,true]);
    // Spaced updates must reach the DOM. A synchronous burst alone only
    // exercises the throttle and misses churn within the individual readouts.
    await page.evaluate(()=>{
      window.originalMeter=micControl.querySelector(".hc-meter");
      window.originalReadout=micControl.querySelector(".hc-mic-readout strong").firstChild;
      window.detachedReadings=0;
      window.readerObserver=new MutationObserver(records=>{
        for (const r of records) detachedReadings+=r.removedNodes.length;
      });
      readerObserver.observe(micControl,{subtree:true,childList:true});
    });
    for (const level of ["14","48","65","81","20","63"]) {
      await page.evaluate(level=>refreshAudio(level),level);
      await page.waitForFunction(level=>micControl.textContent.includes(level+"%"),level);
    }
    assert.ok(await page.evaluate(()=>{
      readerObserver.disconnect();
      return originalMeter.isConnected && originalReadout.isConnected && originalReadout.data==="63%" &&
        originalMeter.style.getPropertyValue("--level")==="63%" && detachedReadings===0;
    }));
    console.log("Spaced microphone updates preserve live meter and text nodes");
    for (const id of ["#hc-sentinel-all","#hik-speaker-toggle","#hik-speaker-toggle-overlay"]) {
      await page.hover(id);
      await page.mouse.down();
      await page.evaluate(()=>{ refreshAudio(); refreshAudio("29"); });
      await page.waitForTimeout(180);
      await page.mouse.up();
      if (id==="#hc-sentinel-all") {
        await page.waitForFunction(()=>commands.length===1);
        assert.deepEqual(await page.evaluate(()=>commands),[{service:"audio_sentinel",data:{entry_id:"demo",enabled:false}}]);
      } else {
        assert.equal(await page.evaluate(()=>card._speakerEnabled),id==="#hik-speaker-toggle");
      }
    }
    assert.ok(await page.evaluate(()=>livePlayer.isConnected && commands.length===1));
    await page.waitForFunction(()=>card.querySelector("#hc-mic-0").innerText.includes("29%"));
    console.log("Rapid meter updates preserve controls and clicks across pointer down/up");
    // A generated stream exercises Chrome's real captureStream and Web Audio
    // path without accessing the microphone, recorder or OS volume controls.
    await page.evaluate(async()=>{
      window.toneContext=new AudioContext();
      const tone=toneContext.createOscillator();
      const output=toneContext.createMediaStreamDestination();
      tone.connect(output);
      tone.start();
      window.testMedia=document.createElement("video");
      testMedia.hidden=true;
      testMedia.muted=true;
      testMedia.srcObject=output.stream;
      livePlayer.append(testMedia);
      await testMedia.play();
      card._setVolume(25);
    });
    await page.click("#hik-speaker-toggle");
    await page.waitForFunction(()=>card._audioMeterLevel>0 && card._audioGraphElement===testMedia);
    assert.ok(await page.evaluate(()=>testMedia.muted && card._audioGraph.gain.gain.value>0));
    await page.click("#hik-speaker-toggle-overlay");
    await page.evaluate(()=>refreshAudio());
    await page.waitForFunction(()=>card._sampleAnalyserPeak(card._audioGraph.analyser)===0);
    assert.ok(await page.evaluate(()=>testMedia.muted && card._audioGraph.gain.gain.value===0 &&
      card._speakerMeterTimer==null && card._audioMeterLevel===0));
    await page.evaluate(async()=>{
      card._teardownAudioGraph();
      testMedia.srcObject=null;
      testMedia.remove();
      await toneContext.close();
    });
    console.log("Chrome routed a synthetic stream through one speaker path and muted the output");
    await page.evaluate(()=>{
      Object.assign(states["sensor.audio"].attributes,{
        sentinel_sound_options:["speech","birdsong","cough"],sentinel_sound_defaults:["speech","birdsong"],
        sentinel_sounds:["speech"],sentinel_profile:{},native_stream_error:"FFmpeg reported a stream error",sentinel_channels:["2"]
      });
      states["sensor.sound_count"]={state:"2",attributes:{entry_id:"demo",channel:"1",bridge_role:"sentinel_today",
        sound_counts:{speech:2},sentinel_days:[{date:"2026-12-15",count:2,complete:false}]}};
      update();
    });
    await page.waitForSelector("#hc-sound-edit");
    assert.match(await page.locator("#hik-sentinel-stream-toggle").innerText(),/Stop monitoring/i);
    await page.click("#hc-sound-edit");
    await page.fill("#hc-sound-search","cough");
    assert.equal(await page.locator(".hc-sound-list label:visible").count(),1);
    await page.check('[data-sound="cough"]');
    await page.evaluate(()=>update());
    assert.ok(await page.isChecked('[data-sound="cough"]'));
    await page.click("#hc-sound-clear");
    assert.ok(await page.isDisabled("#hc-sound-apply"));
    await page.click("#hc-sound-default");
    assert.ok(await page.isChecked('[data-sound="birdsong"]'));
    await page.click("#hc-sound-cancel");
    await page.evaluate(()=>{window.profileCalls=[];card._hass.callService=async(d,s,p)=>profileCalls.push(p);});
    await page.click("#hc-profile-edit");
    assert.ok(await page.locator(".hc-sounds").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"Sound settings overflow");
    await page.check('[data-sound="cough"]');
    await page.fill('[data-threshold="cough"]',"82");
    await page.click("#hc-thresholds + details summary");
    await page.check('[data-copy-profile="0"]');
    await page.click("#hc-sound-apply");
    const profile={sounds:["cough","speech"],thresholds:{cough:0.82}};
    assert.deepEqual(await page.evaluate(()=>profileCalls),[{entry_id:"demo",sound_profiles:{"1":profile,"2":profile}}]);
    console.log("Sound thresholds copy to only the chosen camera without toggling monitoring");
    await page.click("#hc-sound-history");
    await page.waitForSelector('[data-history="sound"] [data-motion-date]');
    assert.ok(await page.evaluate(()=>{
      const history=card.querySelector(".hc-sound-history");
      return history.scrollWidth<=history.clientWidth+1;
    }));
    await page.click("#hc-sound-history");
    assert.ok(await page.evaluate(()=>livePlayer.isConnected && livePlayer===card.querySelector("test-player")));
    await page.click("#hc-mic-7");
    assert.equal(await page.evaluate(()=>card.selectedCamera.channel),"8");
    await page.click("#hc-audio");
    await page.click("#hik-overlay-cycle-next");
    await page.waitForSelector('#hikvision-video-host test-player[data-camera="camera.demo_camera_1"]',{state:"attached"});
    console.log("Sentinel shortcut, channel selection, meter update, caption expiry and player continuity passed");
    await page.evaluate(()=>{
      Object.assign(states["sensor.audio"].attributes,{sentinel_channels:"all",
        sentinel_available:["1","2","3","4","5","6","7","8"]});
      update();
      window.selections=[];
      card._hass.callService=async(d,s,payload)=>selections.push(payload);
    });
    await page.click("#hc-audio");
    await page.click("#hc-mic-edit");
    await page.click("#hc-mic-clear");
    assert.ok(await page.locator("#hc-mic-apply").isDisabled());
    await page.click("#hc-mic-choice-0");
    await page.click("#hc-mic-choice-7");
    await page.evaluate(()=>card.render());
    assert.equal(await page.locator(".hc-mic-choice input:checked").count(),2);
    await page.click("#hc-mic-apply");
    assert.deepEqual(await page.evaluate(()=>selections),[{entry_id:"demo",enabled:true,channels:["1","8"]}]);
    await page.click("#hc-mic-edit");
    await page.click("#hc-mic-clear");
    await page.click("#hc-mic-cancel");
    assert.equal(await page.evaluate(()=>selections.length),1);
    await page.click("#hc-audio");
    console.log("Sentinel picker saves selected channels, blocks empty lists and cancels without changes");
    await page.evaluate(() => {
      window.alarmPlayer=card.querySelector("test-player");
      states["binary_sensor.demo_events"]={state:"on",attributes:{entry_id:"demo",
        bridge_role:"alarm_stream",alarm_inventory_available:true,alarm_input_ids:["1","2","3","4"],
        alarm_messages_received:28,alarm_events_applied:0,alarm_recent_messages:Array.from({length:28},(_,i)=>({
          type:"Notice"+i,channel:"1",received:"2026-12-15T16:20:00Z",result:"unsupported_type"
        }))}};
      card._videoAccessoryPanel="alarm";
      update();
    });
    await page.click(".hc-alarm-log summary");
    await page.waitForFunction(()=>card._getPanelOpenState("alarm-messages", false));
    const alarmCheck=await page.evaluate(async()=>{
      card.querySelector(".hc-message-list").scrollTop=70;
      const stream=states["binary_sensor.demo_events"].attributes;
      stream.alarm_messages_received++;
      stream.alarm_recent_messages.unshift({type:"VMD",state:"active",channel:"2",result:"applied"});
      stream.alarm_events_applied++;
      update();
      await new Promise(requestAnimationFrame);
      const list=card.querySelector(".hc-message-list");
      return {open:card.querySelector(".hc-alarm-log").open,rows:list.children.length,offset:list.scrollTop,
        fits:list.scrollWidth<=list.clientWidth,player:!!alarmPlayer && alarmPlayer===card.querySelector("test-player")};
    });
    assert.deepEqual(alarmCheck,{open:true,rows:29,offset:70,fits:true,player:true});
    await page.click(".hc-alarm-log summary");
    console.log("Alarm message list fits, retains scroll and leaves the stream attached");
    await page.evaluate(async () => {
      card.setConfig({debug:{enabled:true},controls_mode:"toggle"});
      card._videoAccessoryPanel="";
      card._debugOverlayOpen=true;
      update();
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      window.debugPlayer=card.querySelector("test-player");
      card._debugEntries=[];
      for (let i=0; i<83; i++) card._pushDebug("video","info","frame_"+i,"Frame received");
      card._pushDebug("ptz","warn","ptz_retry","Retrying movement",{trace_id:"example",token:"secret"});
      card.render();
    });
    const panel=page.locator(".hd-panel");
    assert.match(await panel.innerText(), /29 received · 1 applied/);
    assert.equal(await panel.locator(".hd-item").count(),80);
    const exportsCheck=await page.evaluate(()=>{
      const exported={};
      try {
        card.copyDebugText=text=>{exported.copy=text;};
        card.downloadDebugText=text=>{exported.download=text;};
        for(const action of ["copy-all","download-all","copy-last-ptz-trace"]) {
          card.querySelector('[data-debug-global-action="'+action+'"]').click();
          if(action==="copy-all") exported.all=exported.copy;
        }
      } finally {
        delete card.copyDebugText;
        delete card.downloadDebugText;
      }
      return {same:exported.all===exported.download,older:exported.all.includes("Event: frame_0"),
        trace:exported.copy.includes("Trace: example") && !exported.copy.includes("frame_"),
        private:exported.all.includes("secret")};
    });
    assert.deepEqual(exportsCheck,{same:true,older:true,trace:true,private:false});
    await panel.locator("[data-debug-global-action=categories]").click();
    for (const width of [320,375,520,800,1200]) {
      await page.evaluate(w=>{scroller.style.width=w+"px";},width);
      assert.ok(await panel.evaluate(el=>[el,...el.querySelectorAll(".hd-tools,.hd-feed,.hd-stats,button")].every(
        node=>node.scrollWidth<=node.clientWidth+1)), "Debug controls must fit at "+width);
    }
    await page.evaluate(()=>{scroller.style.width="375px";});
    await panel.locator('[data-debug-value="ptz"]').click();
    assert.equal(await panel.locator(".hd-item").count(),1);
    await panel.locator(".hd-event").click();
    assert.doesNotMatch(await panel.locator("pre").innerText(),/secret/);
    await panel.locator("#hc-debug-search").fill("missing");
    assert.ok(await page.evaluate(()=>document.activeElement.id==="hc-debug-search"));
    assert.match(await panel.innerText(),/No matching events/);
    await panel.locator("[data-debug-global-action=reset]").click();
    await panel.locator("[data-debug-global-action=categories]").click();
    await panel.locator("[data-debug-global-action=more]").click();
    assert.equal(await panel.locator(".hd-item").count(),84);
    const anchored=await page.evaluate(()=>{
      const feed=()=>card.querySelector(".hd-feed");
      const offset=()=>card.querySelector('[data-key="frontend:4"]').getBoundingClientRect().top-feed().getBoundingClientRect().top;
      feed().scrollTop=feed().scrollHeight;
      const before=offset();
      card._pushDebug("audio","info","audio_start","Monitoring started");
      card.render();
      return Math.abs(offset()-before)<2;
    });
    assert.ok(anchored,"An incoming event must not move the reader away from older events");
    await panel.locator("[data-debug-follow-toggle]").click();
    assert.equal(await panel.locator(".hd-feed").evaluate(el=>el.scrollTop),0);
    assert.match(await panel.locator(".hd-event").first().innerText(),/audio_start/);
    await panel.locator(".hd-feed").evaluate(el=>{el.scrollTop=200;});
    await page.waitForSelector('[data-debug-follow-toggle][aria-pressed=false]',{timeout:2500});
    await panel.locator("[data-debug-global-action=clear]").click();
    assert.match(await panel.innerText(),/Waiting for events/);
    assert.ok(await page.evaluate(()=>!!debugPlayer && debugPlayer===card.querySelector("test-player")));
    await panel.locator("[data-debug-global-action=close]").click();
    assert.equal(await panel.count(),0);
    console.log("Debug layout, filters, focus, event details, pagination, scroll anchoring and stream continuity passed");
    const mini = await page.evaluate(async () => {
      card.setConfig({card_mode:"mini",controls_mode:"toggle"});
      update();
      await new Promise(requestAnimationFrame);
      const removed = stats.removed;
      card.querySelector("#hik-mini-ptz").click();
      for (let i=0;i<10;i++) {
        states["camera.demo_camera_3"].attributes.friendly_name = "Channel "+i;
        update();
      }
      const panel = card.querySelector(".hik-video-ptz-overlay");
      const open = !panel.hidden;
      panel.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));
      return {removed:stats.removed-removed,open,closed:panel.hidden};
    });
    assert.deepEqual(mini,{removed:0,open:true,closed:true});
    console.log("Mini card",mini);
    for (const width of [240,320,375,517,800]) {
      await page.setViewportSize({width,height:1000});
      const count = await page.evaluate(w => {
        scroller.style.width = w+"px";
        scroller.style.height = "auto";
        states["camera.demo_camera_8"].attributes.friendly_name="VeryLongCameraNameWithoutSpaces";
        update();
        const frame = card.getBoundingClientRect();
        return [...card.querySelectorAll(".hik-mini-camera-pill")].filter(button=>{
          const box = button.getBoundingClientRect();
          const text = button.querySelector(".hik-mini-camera-pill-label");
          return box.width && box.left>=frame.left && box.right<=frame.right && box.bottom<=frame.bottom &&
            text.scrollWidth<=text.clientWidth && text.scrollHeight<=text.clientHeight;
        }).length;
      },width);
      assert.equal(count,8);
    }
    await page.click('.hik-mini-camera-pill[data-cam="7"]');
    assert.equal(await page.evaluate(()=>card.selectedCamera.channel),"8");
    console.log("All eight mini buttons fit and the last channel can be selected");
    await page.setViewportSize({width:340,height:850});
    await page.evaluate(() => {
      scroller.style.width="340px";
      card.setConfig({card_mode:"full",show_alarm_dashboard:true,show_playback_panel:true});
      card._videoAccessoryPanel="alarm";
      const ch=card.selectedCamera.channel;
      window.motionCamera=card.selectedCamera.camera_entity;
      states["binary_sensor.porch_motion"]={state:"on",attributes:{entry_id:"demo",channel:ch,alarm_key:"motion_"+ch}};
      states["sensor.porch_motion"]={state:"6",attributes:{entry_id:"demo",channel:ch,
        bridge_role:"motion_today",more_than_usual:true,typical_by_now:2,sample_days:3,
        motion_days:Array.from({length:30},(_,i)=>({date:new Date(Date.UTC(2026,11,15-i)).toISOString().slice(0,10),
        count:i===0?6:i===1?1:0,complete:i>1}))}};
      states["sensor.first_motion"]={state:"1",attributes:{
        ...states["sensor.porch_motion"].attributes,channel:"1",more_than_usual:false}};
      window.seekCalls=[];
      card.hass={...card._hass,states:{...states},callService:async(domain,action,data)=>seekCalls.push({action,data}),
        callWS:async msg=>({day:msg.day,total:1,offset:0,events:[{time:1797253338,playback:1797253200}]})};
      card.render();
    });
    assert.ok(await page.locator("ha-icon.hc-motion-icon").count()>0, "active motion badge required");
    await page.click('[data-motion-camera="0"]');
    await page.waitForFunction(()=>card.selectedCamera.channel==="1");
    await page.click('[data-motion-camera="7"]');
    await page.waitForFunction(()=>card.selectedCamera.camera_entity===motionCamera);
    await page.click('[data-motion-date="2026-12-14"]');
    await page.waitForSelector('[data-motion-play="0"]');
    assert.ok(await page.evaluate(()=>{
      const panel=card.querySelector("section.hc-motion");
      return panel.scrollWidth<=panel.clientWidth+1 && panel.querySelectorAll("[data-motion-date]").length===30 &&
        panel.textContent.includes("More motion than usual");
    }));
    await page.click('[data-motion-play="0"]');
    assert.deepEqual(await page.evaluate(()=>seekCalls.filter(s=>s.action==="playback_seek")),
      [{action:"playback_seek",data:{entity_id:await page.evaluate(()=>motionCamera),timestamp:new Date(1797253190000).toISOString()}}]);
    console.log("Motion calendar fits at 340px and playback seeks 10 seconds before the selected event");
    await page.evaluate(()=>{
      Object.assign(states[motionCamera].attributes,{playback_active:true,
        playback_requested_time:seekCalls.find(s=>s.action==="playback_seek").data.timestamp});
      card.hass={...card._hass,states:{...states}};
    });
    await page.waitForSelector("#hikvision-video-host test-player",{state:"attached"});
    await page.evaluate(()=>{
      // Simulate a nested HA player with decoded frames and blocked autoplay.
      const player=card.querySelector("#hikvision-video-host test-player");
      const video=document.createElement("video");
      let paused=true;
      window.starts=0;
      Object.defineProperties(video,{
        videoWidth:{value:1280},readyState:{value:4},paused:{get:()=>paused},
        play:{value:()=>{ if (++window.starts===1) return Promise.reject(new Error("blocked"));
          paused=false; return Promise.resolve(); }}
      });
      player.attachShadow({mode:"open"}).append(video);
    });
    await page.waitForSelector("#hc-start-recording-video",{state:"visible"});
    assert.equal(await page.locator("#hik-playback-pause-overlay").isVisible(),false);
    await page.click("#hc-start-recording-video");
    await page.waitForFunction(()=>card.querySelector("[data-playback-status]")?.textContent==="Playing recording");
    assert.equal(await page.evaluate(()=>starts),2);
    assert.equal(await page.locator("#hik-playback-pause-overlay").isVisible(),true);
    assert.equal(await page.evaluate(()=>seekCalls.filter(s=>s.action==="playback_seek").length),1);
    console.log("A blocked recording starts on user gesture without a second recorder seek");
    await page.evaluate(async()=>{
      const player=card.querySelector("#hikvision-video-host test-player");
      const source=document.createElement("canvas");
      source.width=320;
      source.height=180;
      const context=source.getContext("2d");
      const video=document.createElement("video");
      video.muted=true;
      video.srcObject=source.captureStream(10);
      // Simulate HA's nested player with its own inset and fitting rules.
      player.style.position="relative";
      video.style.cssText="position:absolute;left:4%;top:3%;width:92%;height:90%;object-fit:contain;object-position:45% 60%";
      player.shadowRoot.replaceChildren(video);
      context.fillStyle="#20bf40";
      context.fillRect(0,0,source.width,source.height);
      await video.play();
      window.testRecording=video;
    });
    await page.waitForFunction(()=>testRecording.readyState>=2 && testRecording.videoWidth===320);
    // Compare a captured frame against a reference HA player that remains
    // connected only in this test. Its viewport cap binds only in fullscreen.
    await page.setViewportSize({width:1536,height:864});
    await page.evaluate(()=>{
      scroller.style.width="780px";
      const root=testRecording.getRootNode();
      const nested=document.createElement("ha-web-rtc-player");
      nested.style.display="block";
      root.append(nested);
      window.insetStyle=testRecording.style.cssText;
      nested.attachShadow({mode:"open"}).append(testRecording);
      testRecording.style.cssText="display:block;width:100%;object-fit:contain;max-height:var(--video-max-height,calc(100vh - 97px))";
    });
    const compareFrame=async (capture,fullscreen)=>{
      const bounds=await page.evaluate(capture=>{
        const host=card.querySelector("#hikvision-video-host");
        if(capture) {
          host.querySelector("canvas")?.remove();
          host.append(card._freezeRecording(host));
        }
        const rect=el=>{
          const {left,top,width,height}=el.getBoundingClientRect();
          return [left,top,width,height];
        };
        return {video:rect(testRecording),frame:rect(host.querySelector("canvas")),height:host.clientHeight};
      },capture);
      assert.equal(bounds.video[3]<bounds.height-1,fullscreen);
      bounds.frame.forEach((n,i)=>assert.ok(Math.abs(n-bounds.video[i])<1,
        `Fullscreen=${fullscreen} expected ${bounds.video}, got ${bounds.frame}`));
    };
    await compareFrame(true,false);
    await page.click("#hik-overlay-fullscreen");
    await page.waitForFunction(()=>document.fullscreenElement===card);
    await compareFrame(false,true);
    await compareFrame(true,true);
    await page.evaluate(()=>document.exitFullscreen());
    await compareFrame(false,false);
    await page.evaluate(()=>{
      card.querySelector("#hikvision-video-host canvas").remove();
      const nested=testRecording.getRootNode().host;
      nested.replaceWith(testRecording);
      testRecording.style.cssText=insetStyle;
    });
    console.log("Paused recording tracks the HA player when entering and leaving fullscreen");
    const checkRecordingLayout = async (width, paused) => {
      await page.setViewportSize({width,height:1000});
      const result=await page.evaluate(({width,paused})=>{
        scroller.style.width=width+"px";
        const host=card.querySelector("#hikvision-video-host").getBoundingClientRect();
        const media=paused ? card.querySelector("#hikvision-video-host canvas") : testRecording;
        const box=media.getBoundingClientRect();
        const style=getComputedStyle(media);
        const badge=card.querySelector(".hc-feed.recorded").getBoundingClientRect();
        const controls=card.querySelector(".hc-media").getBoundingClientRect();
        return {
          box:[box.left-host.left,box.top-host.top,box.width,box.height],
          fit:style.objectFit,position:style.objectPosition,
          clear:badge.left>=host.left+host.width/2-1 && badge.right<=host.right &&
            badge.top>=host.top && badge.bottom<=controls.top && badge.width>0
        };
      },{width,paused});
      assert.ok(result.clear,`Recording badge must clear the clock and toolbar at ${width}px`);
      return result;
    };
    const sizes=[280,340,780,1536];
    const playing=new Map();
    for(const width of sizes) playing.set(width,await checkRecordingLayout(width,false));
    await page.click("#hik-playback-pause-overlay");
    await page.waitForSelector("#hikvision-video-host canvas");
    assert.ok(await page.evaluate(()=>{
      window.still=card.querySelector("#hikvision-video-host canvas");
      const [r,g,b]=still.getContext("2d").getImageData(100,60,1,1).data;
      testRecording.srcObject.getTracks().forEach(track=>track.stop());
      card.hass={...card._hass,states:{...states}};
      return r<65 && g>150 && b<95 && !testRecording.isConnected && still.isConnected &&
        card.querySelector("[data-playback-status]").textContent==="Paused";
    }));
    for(const width of sizes.slice().reverse()){
      const paused=await checkRecordingLayout(width,true);
      const before=playing.get(width);
      assert.equal(paused.fit,before.fit);
      assert.equal(paused.position,before.position);
      paused.box.forEach((n,i)=>assert.ok(Math.abs(n-before.box[i])<1,
        `Paused frame at ${width}px changed from ${before.box} to ${paused.box}`));
    }
    console.log("Recording badges clear the clock and paused frames preserve the player layout at", sizes);
    await page.click("#hik-playback-resume-overlay");
    await page.waitForFunction(()=>seekCalls.filter(s=>s.action==="playback_seek").length===2);
    await page.evaluate(()=>{
      states[motionCamera].attributes.playback_requested_time=seekCalls.at(-1).data.timestamp;
      card.hass={...card._hass,states:{...states}};
    });
    await page.waitForSelector("#hikvision-video-host test-player",{state:"attached"});
    assert.ok(await page.evaluate(()=>!still.isConnected && !card.querySelector("#hikvision-video-host canvas")));
    console.log("Pause keeps the decoded frame across updates and resume replaces it with the recording");
    await page.setViewportSize({width:340,height:850});
    await page.evaluate(()=>scroller.style.width="340px");
    await page.evaluate(()=>{
      window.dashboardCalls=[];
      card._hass.callWS=async msg=>{
        dashboardCalls.push(msg);
        if (msg.type.endsWith("/diagnostics")) return {clock_seconds:1.4,search:"Clips found"};
        return {day:msg.day,start:1797240000,end:1797326400,windows:[[1797250000,1797260000]],
          motion:{total:1,events:[{time:1797253210,playback:1797253200}]},
          sentinel:{total:1,events:[{time:1797253211,playback:1797253211,label:"dog_bark",confidence:0.83}]}};
      };
    });
    await page.click("#hc-more");
    await page.click("#hc-health");
    await page.click("#hc-run-check");
    await page.waitForFunction(()=>card.querySelector(".hc-health").innerText.includes("Clips found"));
    assert.ok(await page.locator(".hc-health").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"Health overflow");
    assert.match(await page.locator(".hc-health").innerText(),/1\.4 s/);
    await page.click("#hc-health-close");
    await page.click("#hc-events");
    await page.waitForSelector("[data-open-event]");
    assert.ok(await page.locator('[aria-label="Event centre"]').evaluate(el=>el.scrollWidth<=el.clientWidth+1),"Events overflow");
    await page.selectOption('[data-filter="kind"]',"Sound");
    assert.match(await page.locator(".hc-activity").innerText(),/dog bark 83%/);
    await page.locator("[data-save-event]").first().click();
    await page.selectOption('[data-filter="kind"]',"Saved");
    assert.equal(await page.locator("[data-open-event]").count(),1);
    assert.ok(await page.evaluate(()=>dashboardCalls.every(m=>!m.recordings)));
    await page.click("#hc-event-back");
    await page.click("#hc-more");
    await page.click("#hc-load-strip");
    await page.waitForSelector("[data-marker]");
    assert.equal(await page.locator("[data-marker]").count(),2);
    assert.ok(await page.locator(".hc-play").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"Recording timeline overflow");
    await page.selectOption("#hc-event-lead","5");
    await page.click("[data-marker].audio");
    await page.waitForFunction(()=>seekCalls.at(-1)?.data?.timestamp===new Date(1797253206000).toISOString());
    console.log("Health, diagnostics, event grouping, bookmarks and marker playback passed");
    await page.evaluate(()=>{
      const a=states["camera.demo_camera_1"].attributes;
      Object.assign(a,{identity_revision:"rev",stream_profile:"sub",main_stream_id:"101",playback_active:false,stream_mode:"webrtc"});
      states["camera.full_hd"]={state:"idle",attributes:{entry_id:"demo",identity_revision:"rev",source_channel:"1",
        stream_id:"101",bridge_role:"fullscreen_main",card_visible:false}};
      window.hdCalls=[];
      window.loadCardHelpers=async()=>({createCardElement(config){
        const player=document.createElement("test-player");
        player.dataset.camera=config.entity;
        return player;
      }});
      card.setConfig({fullscreen_hd:true,show_quality_overlay:true});
      card._gridMode=false;
      card._videoAccessoryPanel="";
      card._playbackOverlayVisible=false;
      card.hass={...card._hass,states:{...states},callService:(...args)=>hdCalls.push(args)};
      card.selected=0;
      card.render();
    });
    await page.waitForSelector('test-player[data-camera="camera.demo_camera_1"]',{state:"attached"});
    await page.click("#hik-overlay-fullscreen");
    await page.waitForSelector('test-player[data-camera="camera.full_hd"]',{state:"attached"});
    assert.equal(await page.locator("[data-quality-overlay]").count(),1);
    await page.evaluate(()=>document.exitFullscreen());
    await page.waitForSelector('test-player[data-camera="camera.demo_camera_1"]',{state:"attached"});
    assert.equal(await page.evaluate(()=>hdCalls.filter(c=>c[1]==="set_stream_profile").length),0);
    console.log("Fullscreen uses the isolated HD camera and restores the normal viewer without a profile service call");
    const voice = await browser.newPage({offline:true});
    voice.on("pageerror",e=>errors.push(e.message));
    voice.setDefaultTimeout(5000);
    await voice.route("https://intercom.invalid/**",r=>r.fulfill({contentType:"text/html",
      body:"<style>ha-card,ha-hikvision-bridge-card{display:block}</style>"}));
    await voice.goto("https://intercom.invalid/");
    await voice.addScriptTag({path:path.resolve(__dirname,"../ha-hikvision-bridge-card.js")});
    const initial = await voice.evaluate(async ()=>{
      window.loadCardHelpers = async()=>({createCardElement:()=>document.createElement("div")});
      window.messages = [];
      window.sources = [];
      Object.defineProperty(navigator.mediaDevices,"getUserMedia",{value:async()=>{
        if (window.denyMic) throw new DOMException("private device detail", "NotAllowedError");
        const ctx = new AudioContext();
        const dest = ctx.createMediaStreamDestination();
        const osc = ctx.createOscillator();
        osc.connect(dest);
        osc.start();
        sources.push({ctx,stream:dest.stream});
        if (window.delayAccess) await new Promise(resolve=>window.grant=resolve);
        return dest.stream;
      }});
      window.c = document.createElement("ha-hikvision-bridge-card");
      c.setConfig({});
      window.a = {channel:"1",entry_id:"demo",identity_revision:"rev",online:true,stream_mode:"webrtc"};
      window.h = {states:{"camera.demo_camera_1":{state:"streaming",attributes:a}},
        entities:{"camera.demo_camera_1":{platform:"ha_hikvision_bridge",config_entry_id:"demo"}},
        user:{is_admin:true},callWS:async m=>{messages.push(m);return {codec:"g.711ulaw"}}};
      c.hass=h;
      await new Promise(resolve=>setTimeout(resolve,20));
      document.body.append(c);
      await c._setTalkActive(true);
      return [!!c.querySelector("#hc-talk"),sources.length];
    });
    assert.deepEqual(initial,[false,0]);
    await voice.waitForFunction(()=>c._liveCheck!=null);
    await voice.evaluate(()=>{
      Object.assign(a,{talkback_supported:true,talkback_codec:"g.711ulaw"});
      c.hass=h;
    });
    await voice.hover("#hc-talk");
    await voice.mouse.down();
    await voice.waitForFunction(()=>messages.some(m=>m.action==="audio")||c._voiceError);
    assert.equal(await voice.evaluate(()=>c._voiceError?.reason),undefined);
    assert.equal(await voice.evaluate(()=>atob(messages.find(m=>m.action==="audio").audio).length),1024);
    await voice.mouse.up();
    await voice.waitForFunction(()=>messages.at(-1)?.action==="stop"&&!c._talkRequested);
    assert.equal(await voice.evaluate(()=>sources[0].stream.getTracks()[0].readyState),"ended");
    await voice.evaluate(()=>{window.delayAccess=true;});
    await voice.hover("#hc-talk");
    await voice.mouse.down();
    await voice.waitForFunction(()=>window.grant);
    await voice.mouse.up();
    await voice.evaluate(()=>grant());
    await voice.waitForFunction(()=>sources[1].stream.getTracks()[0].readyState==="ended");
    assert.equal(await voice.evaluate(()=>messages.filter(m=>m.action==="start").length),1);
    await voice.waitForFunction(()=>c.querySelector("#hc-dismiss-voice")?.innerText.includes("Released before Mic live"));
    await voice.evaluate(()=>{
      window.delayAccess=false;
      c.setConfig({card_mode:"mini",talk_mode:"toggle"});
      c.hass=h;
    });
    await voice.click("#hik-mini-talk-toggle");
    await voice.waitForFunction(()=>c._talkActive);
    await voice.evaluate(()=>window.dispatchEvent(new Event("blur")));
    await voice.waitForFunction(()=>!c._talkRequested&&sources[2].stream.getTracks()[0].readyState==="ended");
    await voice.evaluate(()=>{ h.connection={connected:true}; c.hass=h; });
    await voice.click("#hik-mini-talk-toggle");
    await voice.waitForFunction(()=>c._talkActive);
    await voice.evaluate(()=>{ h.connection.connected=false; });
    await voice.waitForFunction(()=>!c._talkRequested&&sources[3].stream.getTracks()[0].readyState==="ended");
    await voice.evaluate(()=>{ h.connection.connected=true; c.hass=h; });
    await voice.click("#hik-mini-talk-toggle");
    await voice.waitForFunction(()=>c._talkActive);
    await voice.evaluate(()=>{
      h.states["camera.demo_camera_2"]={state:"streaming",attributes:{...a,channel:"2",identity_revision:"rev2"}};
      c.selected=1;
      c.hass=h;
    });
    await voice.waitForFunction(()=>!c._talkRequested&&sources[4].stream.getTracks()[0].readyState==="ended");
    assert.ok(await voice.evaluate(()=>messages.every(m=>m.entity_id==="camera.demo_camera_1")));
    const burst = await voice.evaluate(async()=>{
      c.setConfig({card_mode:"full"});
      c._videoAccessoryPanel="audio_console";
      c.hass=h;
      const render=c.render.bind(c);
      const seen=[];
      c.render=(fromHass)=>{if(fromHass) seen.push(c._hass.sequence);render(fromHass);};
      for (let i=1;i<=80;i++) c.hass={...h,sequence:i};
      await new Promise(resolve=>setTimeout(resolve,300));
      return seen;
    });
    assert.ok(burst.length<=2 && burst.at(-1)===80,"Sentinel must coalesce updates and render the latest state");
    await voice.evaluate(()=>{
      h.states["sensor.status_2"]={state:"running",attributes:{
        bridge_role:"audio_native_stream_status",entry_id:"demo",channel:"2",
        sentinel_enabled:true,sentinel_channels:["2"],sentinel_total:1,sentinel_listening:["2"]}};
      c.hass=h;
    });
    await voice.waitForFunction(()=>c.innerText.includes("Sentinel skips speech"));
    // The dashboard may replace a focused control on the first connecting render.
    // Its blur must never be interpreted as leaving the browser.
    await voice.focus("#hc-mode-hold");
    await voice.hover("#hc-sentinel-talk");
    await voice.mouse.down();
    await voice.waitForFunction(()=>messages.some(m=>m.action==="audio"&&m.entity_id==="camera.demo_camera_2"));
    const duringTalk = await voice.evaluate(async()=>{
      const button = c.querySelector("#hc-sentinel-talk");
      button.dispatchEvent(new PointerEvent("lostpointercapture",{pointerId:901,bubbles:true}));
      window.dispatchEvent(new PointerEvent("pointercancel",{pointerId:901}));
      window.dispatchEvent(new KeyboardEvent("keyup",{key:" "}));
      const original = c.render;
      const sequences = [];
      c.render = function(fromHass) {
        if(fromHass) sequences.push(this._hass.sequence);
        return original.call(this,fromHass);
      };
      for (let i=1;i<=80;i++) c.hass={...h,sequence:i};
      await new Promise(resolve=>setTimeout(resolve,320));
      c.render = original;
      return {sequences,active:c._talkActive,locked:c.querySelector("#hc-mode-toggle").disabled};
    });
    assert.ok(duringTalk.active && duringTalk.locked);
    assert.ok(duringTalk.sequences.length<=2 && duringTalk.sequences.at(-1)===80);
    console.log("Held Talk survived focus changes and unrelated releases, renders for 80 updates:",duringTalk.sequences.length);
    await voice.evaluate(()=>{h.states["sensor.status_2"].attributes.talkback_channel="2";c.hass=h;});
    await voice.waitForFunction(()=>c.querySelector("#hc-mic-1").innerText.includes("Talk live"));
    assert.match(await voice.locator("#hc-sentinel-talk").innerText(),/Release to stop/i);
    await voice.mouse.up();
    await voice.waitForFunction(()=>!c._talkRequested&&sources[5].stream.getTracks()[0].readyState==="ended");
    assert.ok(await voice.evaluate(()=>messages.every(m=>m.type==="ha_hikvision_bridge/talk")));
    assert.match(await voice.locator(".hc-sentinel").innerText(),/1 of 1 listening/i);
    await voice.click("#hc-mode-toggle");
    await voice.waitForFunction(()=>c.querySelector("#hc-sentinel-talk").innerText.includes("Start talk"));
    assert.equal(await voice.evaluate(()=>c.config.talk_mode),"hold");
    assert.equal(await voice.evaluate(()=>sources.length),6);
    await voice.evaluate(()=>{window.denyMic=true;});
    await voice.click("#hc-sentinel-talk");
    await voice.waitForSelector(".hc-talk-error");
    await voice.evaluate(()=>{c.render();c.hass=h;});
    assert.match(await voice.innerText(".hc-talk-error"),/permission denied/i);
    assert.doesNotMatch(await voice.innerText("body"),/private device detail/);
    await voice.click("#hc-talk-dismiss");
    await voice.waitForSelector(".hc-talk-error",{state:"detached"});
    await voice.evaluate(()=>{window.denyMic=false;});
    await voice.click("#hc-sentinel-talk");
    await voice.waitForFunction(()=>c._talkActive && c.querySelector("#hc-sentinel-talk").innerText.includes("End talk"));
    await voice.click("#hc-sentinel-talk");
    await voice.waitForFunction(()=>!c._voice && sources.at(-1).stream.getTracks()[0].readyState==="ended");
    await voice.click("#hc-mode-hold");
    await voice.waitForFunction(()=>c.querySelector("#hc-sentinel-talk").innerText.includes("Hold to talk"));
    await voice.focus("#hc-sentinel-talk");
    await voice.keyboard.down("Space");
    await voice.waitForFunction(()=>c._talkActive);
    await voice.evaluate(()=>window.dispatchEvent(new KeyboardEvent("keyup",{key:"Enter"})));
    assert.ok(await voice.evaluate(()=>c._talkActive));
    await voice.keyboard.up("Space");
    await voice.waitForFunction(()=>!c._voice && sources.at(-1).stream.getTracks()[0].readyState==="ended");
    await voice.hover("#hc-sentinel-talk");
    await voice.mouse.down();
    await voice.waitForFunction(()=>c._talkActive);
    const revoked=await voice.evaluate(()=>{
      c.hass=h;
      c.hass={...h,user:{is_admin:false}};
      return [!!c._voice,sources.at(-1).stream.getTracks()[0].readyState];
    });
    assert.deepEqual(revoked,[false,"ended"]);
    await voice.mouse.up();
    await voice.evaluate(()=>{c.hass=h;});
    await voice.waitForSelector("#hc-sentinel-talk");
    await voice.evaluate(()=>{
      window.savedWS=h.callWS;
      h.callWS=async()=>{throw {code:"unavailable",message:"private recorder detail"};};
      c.hass=h;
    });
    await voice.hover("#hc-sentinel-talk");
    await voice.mouse.down();
    await voice.waitForFunction(()=>c.querySelector(".hc-talk-error")?.innerText.includes("camera speaker"));
    await voice.mouse.up();
    await voice.evaluate(()=>{h.callWS=savedWS;c.hass=h;c.render();});
    assert.match(await voice.innerText(".hc-talk-error"),/camera speaker/);
    assert.doesNotMatch(await voice.innerText("body"),/private recorder detail/);
    assert.equal(await voice.evaluate(()=>sources.at(-1).stream.getTracks()[0].readyState),"ended");
    await voice.hover("#hc-sentinel-talk");
    await voice.mouse.down();
    await voice.waitForFunction(()=>c._talkActive && !c.querySelector(".hc-talk-error"));
    await voice.evaluate(()=>window.dispatchEvent(new Event("blur")));
    await voice.waitForFunction(()=>!c._voice && sources.at(-1).stream.getTracks()[0].readyState==="ended");
    await voice.mouse.up();
    assert.equal(await voice.evaluate(()=>h.states["sensor.status_2"].attributes.sentinel_enabled),true);
    console.log("Recorder rejection released the microphone, retry cleared the message and window blur stopped Hold");
    for (const width of [320,760]) {
      await voice.setViewportSize({width,height:680});
      assert.ok(await voice.evaluate(()=>{
        const box = c.querySelector(".hc-intercom").getBoundingClientRect();
        return [...c.querySelectorAll(".hc-intercom button")].every(button=>{
          const b=button.getBoundingClientRect();
          return b.left>=box.left && b.right<=Math.min(innerWidth,box.right) && b.height>=44;
        });
      }),"Talk controls fit at "+width);
    }
    console.log("Sentinel mode switch, permission feedback, tap, keyboard release, immediate revocation and narrow layout passed");
    await voice.evaluate(async()=>{for (const s of sources) await s.ctx.close();});
    await voice.evaluate(()=>{
      window.actions=[];
      h.callService=async (...args)=>actions.push(args);
      for(const n of [1,2]) {
        const a=h.states["camera.demo_camera_"+n].attributes;
        h.states["media_player.speaker_"+n]={state:"idle",attributes:{bridge_role:"camera_speaker",
          entry_id:"demo",channel:String(n),speaker_key:"serial"+n,identity_revision:a.identity_revision,volume_level:0.5}};
      }
      h.states["tts.demo"]={state:"unknown",attributes:{friendly_name:"Demo voice"}};
      c.hass=h;
    });
    await voice.click("#hc-more");
    await voice.click("#hc-sp-open");
    assert.equal(await voice.locator(".hc-output").count(),2);
    await voice.click("#hc-sp-all");
    await voice.fill("#hc-sp-name","Outside");
    await voice.click("#hc-sp-save-group");
    await voice.click("#hc-sp-none");
    await voice.click("#hc-sp-use-group-0");
    await voice.fill("#hc-sp-message","Welcome <home>");
    await voice.click("#hc-sp-save");
    await voice.fill("#hc-sp-message","");
    await voice.click("#hc-sp-use-message-0");
    assert.equal(await voice.inputValue("#hc-sp-message"),"Welcome <home>");
    assert.equal(await voice.evaluate(()=>actions.length),0);
    await voice.click("#hc-sp-speak");
    await voice.click("#hc-sp-test-1");
    await voice.focus("#hc-sp-volume-0");
    await voice.keyboard.press("ArrowRight");
    await voice.click("#hc-sp-stop");
    assert.deepEqual(await voice.evaluate(()=>actions),[
      ["tts","speak",{entity_id:"tts.demo",media_player_entity_id:["media_player.speaker_1","media_player.speaker_2"],
        message:"Welcome <home>",cache:false}],
      ["media_player","play_media",{entity_id:["media_player.speaker_2"],media_content_id:"hikvision://speaker-test",media_content_type:"music"}],
      ["media_player","volume_set",{entity_id:["media_player.speaker_1"],volume_level:0.51}],
      ["media_player","media_stop",{entity_id:["media_player.speaker_1","media_player.speaker_2"]}]
    ]);
    await voice.evaluate(()=>{
      c._announcements=null;
      c.render();
    });
    await voice.click("#hc-sp-use-group-0");
    await voice.click("#hc-sp-use-message-0");
    assert.equal(await voice.inputValue("#hc-sp-message"),"Welcome <home>");
    await voice.evaluate(()=>{
      h.states["media_player.speaker_1"].attributes.speaker_key="replacement";
      c.render();
    });
    await voice.click("#hc-sp-use-group-0");
    await voice.waitForFunction(()=>c.querySelector(".hc-speakers").innerText.includes("Group unavailable"));
    assert.ok(await voice.isDisabled("#hc-sp-speak"));
    for (const width of [320,760,1280]) {
      await voice.setViewportSize({width,height:720});
      assert.ok(await voice.evaluate(()=>{
        const panel=c.querySelector(".hc-speakers");
        return panel.scrollWidth<=panel.clientWidth+1;
      }),"Speaker panel overflow at "+width);
    }
    console.log("Speaker groups, TTS, test chime, volume, stop, saved messages and replacement checks passed");
    console.log("Detached live player, simulated talk, late permission, mini toggle, blur, disconnect, camera switch and burst updates passed");
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
