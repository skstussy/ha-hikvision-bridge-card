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
          friendly_name:"Camera "+n,online:true,ptz_supported:true,stream_mode:"webrtc"}};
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
      return {top, positions:[...positions], retained, same:player === card.querySelector("test-player"),
        frames:card.querySelector(".hik-audio-console-overlay").innerText.includes("625"), ...stats};
    });
    console.log("Full card", check);
    assert.ok(check.top > 0);
    assert.deepEqual(check.positions,[check.top]);
    assert.ok(check.retained && check.same && check.frames);
    assert.equal(check.removed,0);
    assert.equal(check.connected,1);

    await page.click("#hik-overlay-cycle-next");
    await page.waitForSelector('test-player[data-camera="camera.demo_camera_2"]',{state:"attached"});
    assert.equal(await page.evaluate(()=>stats.removed),1);
    await page.click("#hik-overlay-grid-toggle");
    await page.waitForFunction(()=>card.querySelectorAll("test-player").length === 8);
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

    await page.click("#hik-overlay-grid-toggle");
    await page.waitForSelector("#hikvision-video-host test-player",{state:"attached"});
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
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
