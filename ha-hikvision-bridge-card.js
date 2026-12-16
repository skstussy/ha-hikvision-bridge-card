const HIKVISION_BRIDGE_CARD_FRONTEND_VERSION = "1.7.0b20";

const HIK_VIDEO_FIT = {fit:"contain", fill:"cover", stretch:"fill"};

function hikVideoFit(value) {
  return Object.hasOwn(HIK_VIDEO_FIT, value) ? value : "fit";
}

function hikFitOptions(value) {
  return Object.keys(HIK_VIDEO_FIT).map(key =>
    `<option value="${key}" ${hikVideoFit(value) === key ? "selected" : ""}>${key[0].toUpperCase()+key.slice(1)}</option>`
  ).join("");
}

function hikResolution(width, height) {
  const w = Number(width), h = Number(height);
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w <= 0 || h <= 0) return "—";
  let a=w, b=h;
  while (b) [a,b]=[b,a%b];
  return `${w} × ${h} · ${w/a}:${h/a}`;
}

function boundedMilliseconds(value, minimum, fallback) {
  const ms = Number(value ?? fallback);
  return Number.isFinite(ms) ? Math.max(minimum, Math.min(5000, Math.round(ms))) : fallback;
}

// The AudioContext resamples down to 8 kHz before these mono samples arrive.
function hikEncodeVoice(samples, codec) {
  const out = new Uint8Array(samples.length);
  const alaw = codec === "g.711alaw";
  for (let i = 0; i < samples.length; i++) {
    const pcm = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768)));
    const magnitude = alaw ? (pcm < 0 ? -pcm-1 : pcm) : Math.min(32635,Math.abs(pcm)) + 132;
    const segment = Math.max(0, 24 - Math.clz32(magnitude));
    const shift = alaw ? Math.max(4, segment + 3) : segment + 3;
    const mask = alaw ? (pcm < 0 ? 0x55 : 0xd5) : (pcm < 0 ? 0x7f : 0xff);
    out[i] = mask ^ ((segment << 4) | ((magnitude >> shift) & 15));
  }
  return btoa(String.fromCharCode(...out));
}

class HikvisionPTZCard extends HTMLElement {
_toggleDebugExpand(entry) {
  entry._expanded = !entry._expanded;
  this._queueRender();
}

_queueRender(readingsOnly = false) {
  if (this._debugOverlayDrag || this._debugOverlayResize) {
    this._debugOverlayPendingRender = true;
    return;
  }
  if (this._renderQueued === true) {
    if (!readingsOnly) this._queuedReadingsOnly = false;
    return;
  }
  this._queuedReadingsOnly = readingsOnly;
  this._renderQueued = true;
  window.requestAnimationFrame(() => {
    this._renderQueued = false;
    if (this._debugOverlayDrag || this._debugOverlayResize) {
      this._debugOverlayPendingRender = true;
      return;
    }
    this.render(this._queuedReadingsOnly);
  });
}

_flushDeferredDebugOverlayRender() {
  if (this._debugOverlayDrag || this._debugOverlayResize) return;
  if (this._debugOverlayPendingRender !== true) return;
  this._debugOverlayPendingRender = false;
  this._queueRender();
}

_commitDebugOverlayInteraction(pointerId = null) {
  const hasDrag = this._debugOverlayDrag && (pointerId == null || this._debugOverlayDrag.pointerId === pointerId);
  const hasResize = this._debugOverlayResize && (pointerId == null || this._debugOverlayResize.pointerId === pointerId);
  if (!hasDrag && !hasResize) return;
  const state = hasResize ? this._debugOverlayResize : this._debugOverlayDrag;
  const next = this._clampDebugOverlayRect(this._debugOverlayRect || state?.rect || null);
  const overlay = this.querySelector('.hik-debug-terminal-window');
  this._cleanupDebugOverlayPointerState(pointerId);
  this._setDebugOverlayRect(next, { persist: true, rerender: false });
  this._applyDebugOverlayRectToElement(overlay, next);
  this._flushDeferredDebugOverlayRender();
}

_renderWebRtcPtzStatus() {
  const s = this._debugSnapshot || {};
  return html`
    <div class="debug-card">
      <h3>WebRTC PTZ Status</h3>
      <div>Bound: ${s.webrtc_overlay_active ? "✅" : "❌"}</div>
      <div>Attempts: ${s.webrtc_ptz_attempts || 0}</div>
      <div>Candidate Roots: ${s.webrtc_ptz_candidate_roots || 0}</div>
      <div>Buttons Found: ${s.webrtc_ptz_button_count || 0}</div>
      <div>Last Reason: ${s.webrtc_ptz_last_bind_reason || "-"}</div>
      <div>Last Update: ${s.webrtc_ptz_last_bind_at || "-"}</div>
    </div>
  `;
}

_renderDebugRow(entry) {
  return html`
    <div class="debug-row" @click=${() => this._toggleDebugExpand(entry)}>
      <div class="time">${new Date(entry.time).toLocaleTimeString()}</div>
      <div class="cat">${entry.category}</div>
      <div class="lvl ${entry.level}">${entry.level}</div>
      <div class="evt">${entry.event}</div>
      <div class="cam">${entry.camera || "-"}</div>
      <div class="cnt">${entry.count > 1 ? "×" + entry.count : ""}</div>
    </div>
    ${entry._expanded ? html`
      <div class="debug-details">
        <pre>${JSON.stringify(entry.details, null, 2)}</pre>
      </div>
    ` : ""}
  `;
}


_pushDebugEntry(entry) {
  if (!this._debugEntries) this._debugEntries = [];

  const fingerprint = [
    entry.category,
    entry.level,
    entry.event,
    entry.message,
    entry.camera,
    entry.details?.reason || ""
  ].join("|");

  const existing = this._debugEntries.find(e => e._fp === fingerprint);

  if (existing) {
    existing.count = (existing.count || 1) + 1;
    existing.last_seen = entry.time;
    existing.details = entry.details;
    return;
  }

  entry._fp = fingerprint;
  entry.count = 1;
  entry.last_seen = entry.time;

  this._debugEntries.unshift(entry);

  if (this._debugEntries.length > 300) {
    this._debugEntries.pop();
  }
}



  setConfig(config) {
    if (this._voice) this._endVoice(this._voice);
    const previousConfig = this.config;
    this._fitChoice = null;
    this._hdFailed = null;
    this._qualityOverride = null;
    this._zoom = null;
    this._talkModeOverride = null;
    this._renderedView = null;
    this._activity = this._dayStrip = this._diagnosis = null;
    this._savedEvents = this._connectedCameras = this._connectionLog = null;
    this.config = {
      title: "ha-hikvision-bridge-card",
      speed: 50,
      lens_step: 60,
      ptz_duration: 150,
      ptz_repeat_delay: 0,
      lens_duration: 180,
      refocus_step: 40,
      auto_discover: true,
      video_mode: "rtsp_direct",
      video_fit: "fit",
      fullscreen_hd: false,
      show_quality_overlay: false,
      digital_zoom: true,
      stream_mode: "auto",
      stream_channel: "auto",
      controls_mode: "always",
      card_mode: "full",
      mini_camera_cycle_seconds: 60,
      accent_color: "var(--primary-color)",
      panel_tint: "8",
      show_camera_info: true,
      show_stream_info: true,
      show_dvr_info: true,
      show_storage_info: true,
      show_camera_chips: true,
      show_status_pills: true,
      show_alarm_dashboard: true,
      show_stream_mode_info: true,
      show_controls: true,
      show_title: true,
      show_position_info: true,
      speed_orientation: "vertical",
      speed_position: config?.speed_orientation === "horizontal" ? "below" : "right",
      ptz_steps: { pan: 5, tilt: 5, zoom: 5 },
      return_step_delay: 150,
      cameras: [],
      show_playback_panel: true,
      playback_presets: [1, 5, 10, 30, 60, 300, 600, 3600],
      speaker_default: false,
      volume_default: 100,
      audio_boost: 100,
      talk_mode: "hold",
      mute_during_talk: true,
      show_audio_controls: true,
      show_audio_sentinel: true,
      debug: {
        enabled: false,
        default_open: false,
        max_entries: 150,
        categories: ["audio", "playback", "video", "backend", "controls", "ptz", "webrtc", "service", "state", "render"],
        levels: ["error", "warn", "info", "debug"],
      },
      ...config,
    };
    this.config.card_mode = this._normalizeCardMode(this.config.card_mode);
    this.config.stream_mode = this._normalizeConfiguredStreamMode(this.config.stream_mode);
    this.config.stream_channel = this._normalizeConfiguredStreamChannel(config?.stream_channel ?? config?.stream_profile ?? "auto");
    this.config.debug = this._normalizeDebugConfig(this.config);
    if (!previousConfig || previousConfig.stream_mode !== this.config.stream_mode ||
        previousConfig.stream_channel !== this.config.stream_channel) {
      this._configuredStreamPreferenceState = {};
    }
    this._miniWebRtcControlTimers = Array.isArray(this._miniWebRtcControlTimers) ? this._miniWebRtcControlTimers : [];
    this._miniWebRtcControlSyncToken = Number.isFinite(this._miniWebRtcControlSyncToken) ? this._miniWebRtcControlSyncToken : 0;
    this._miniOverlayVisible = this._miniOverlayVisible === true;
    this._miniOverlayHideTimer = this._miniOverlayHideTimer || null;
    this._miniCameraCycleTimer = this._miniCameraCycleTimer || null;
    this._miniNoMotionSince = Number.isFinite(this._miniNoMotionSince) ? this._miniNoMotionSince : 0;
    this._miniCycleSelectedKey = this._miniCycleSelectedKey || "";
    this._selectedIndex ??= 0;
    this._pendingMoves ??= new Map();
    this._positionUnknown ??= new Set();
    this._movementSettings ??= new Map();
    this._repeatHandle = null;
    this._ptzHoldActive = this._ptzHoldActive || false;
    this._ptzReleaseCleanup = this._ptzReleaseCleanup || null;
    this._ptzHoldPointerId = this._ptzHoldPointerId ?? null;
    this._ptzHoldTraceId = this._ptzHoldTraceId || "";
    this._ptzHoldSource = this._ptzHoldSource || "";
    this._videoCard = null;
    this._videoCardConfig = this._videoCardConfig || null;
    this._controlsVisible = this.config.show_controls === false ? false : this.config.controls_mode !== "toggle";
    this._playbackOverlayVisible = this._playbackOverlayVisible ?? false;
    this._playbackRate = this._playbackRate ?? 1;
    this._playbackSeekHoldTimer = this._playbackSeekHoldTimer || null;
    this._ptzStateMap = this._ptzStateMap || {};
    this._playbackStateMap = this._playbackStateMap || {};
    this._returningHome = false;
    this._speakerEnabled = this._speakerEnabled ?? Boolean(this.config.speaker_default);
    this._volume = Number.isFinite(this._volume) ? this._volume : Math.max(0, Math.min(100, Number(this.config.volume_default ?? 100)));
    this._audioBoost = Number.isFinite(this._audioBoost) ? this._audioBoost : Math.max(100, Math.min(300, Number(this.config.audio_boost ?? 100)));
    this._micVolume = Number.isFinite(this._micVolume) ? this._micVolume : Math.max(0, Math.min(200, Number(this.config.mic_volume ?? 100)));
    this._talkRequested = this._talkRequested ?? false;
    this._talkLatched = this._talkLatched ?? false;
    this._audioMeterLevel = this._audioMeterLevel ?? 0;
    this._audioMeterPeak = this._audioMeterPeak ?? 0;
    this._micMeterLevel = this._micMeterLevel ?? 0;
    this._micMeterPeak = this._micMeterPeak ?? 0;
    this._micMeterRaf = this._micMeterRaf || null;
    this._audioGraph = this._audioGraph || null;
    this._audioGraphElement = this._audioGraphElement || null;
    this._talkAudioGraph = this._talkAudioGraph || null;
    this._talkPc = this._talkPc || null;
    this._talkWs = this._talkWs || null;
    this._talkStream = this._talkStream || null;
    this._talkActive = this._talkActive || false;
    this._talkHoldActive = this._talkHoldActive || false;
    this._talkReleaseCleanup = this._talkReleaseCleanup || null;
    this._videoAccessoryPanel = this._videoAccessoryPanel || "";
    this._debugOverlayOpen = this._debugOverlayOpen || false;
    this._debugOverlayRectLoaded = this._debugOverlayRectLoaded === true;
    const debugOverlayRectSeed = this._debugOverlayRectLoaded
      ? this._debugOverlayRect
      : (this._debugOverlayRect ?? this._loadDebugOverlayRect());
    this._debugOverlayRect = this._normalizeDebugOverlayRect(debugOverlayRectSeed);
    this._debugOverlayRectLoaded = true;
    this._debugOverlayDrag = this._debugOverlayDrag || null;
    this._debugOverlayResize = this._debugOverlayResize || null;
    this._debugOverlayPendingRender = this._debugOverlayPendingRender === true;
    this._backendDebugAttributeSignature = this._backendDebugAttributeSignature || "";
    this._audioDebugLog = Array.isArray(this._audioDebugLog) ? this._audioDebugLog : [];
    this._audioDebugSeq = Number.isFinite(this._audioDebugSeq) ? this._audioDebugSeq : 0;
    this._audioDebugStatus = this._audioDebugStatus || { requested: false, active: false, ws: "idle", pc: "idle", ice: "idle", signaling: "stable", mic: "idle", last_error: "" };
    this._debugEntries = Array.isArray(this._debugEntries) ? this._debugEntries : [];
    this._debugSeq = Number.isFinite(this._debugSeq) ? this._debugSeq : 0;
    this._debugFilters = this._debugFilters || { categories: ["all"], levels: ["all"] };
    this._debugDashboardOpen = this._debugDashboardOpen ?? (this.config?.debug?.default_open === true);
    this._debugFollowLatest = this._debugFollowLatest !== false;
    this._debugTraceSeq = Number.isFinite(this._debugTraceSeq) ? this._debugTraceSeq : 0;
    this._panelOpenState = this._panelOpenState || {};
    this._pickerOpen = false;
    this._pickerQuery = "";
    this._lastStripKey = null;
    this._gridMode = this._gridMode ?? false;
    this._zeroFallback = "";
    this._gridFocusChannel = this._gridFocusChannel ?? null;
    this._gridManualFocusUntil = Number.isFinite(this._gridManualFocusUntil) ? this._gridManualFocusUntil : 0;
    this._gridMotionFocusUntil = Number.isFinite(this._gridMotionFocusUntil) ? this._gridMotionFocusUntil : 0;
    this._gridVideoCards = this._gridVideoCards || new Map();
    this._gridPendingFocusChannel = this._gridPendingFocusChannel || null;
    this._gridFocusTransitionTimer = this._gridFocusTransitionTimer || null;
    this._webRtcPtzCleanup = this._webRtcPtzCleanup || null;
    this._webRtcPtzBound = this._webRtcPtzBound || false;
  }

  set hass(hass) {
    const previous = this._hass;
    this._hass = hass;
    // HA fans out every microphone update to every card, including mini cards.
    // Bound indexing and DOM work across panels. Direct user actions still
    // render synchronously and always see the most recent hass object.
    const id = this._selectedEntity;
    const audio = hass?.states?.[this._audioStatusEntity];
    // Stop the microphone immediately even if a UI update is queued or a
    // different control is held. Never throttle the connection or audio data.
    const tx = this._voice;
    if (tx && !this._currentVoiceTarget(tx)) this._endVoice(tx, "Talk stopped · camera or connection changed");
    const metering = this._voice || this._videoAccessoryPanel === "audio_console" || this._videoAccessoryPanel === "speakers" ||
      (!this._videoAccessoryPanel && (audio?.attributes?.sentinel_enabled || audio?.state === "running"));
    if (metering && this.isConnected && this._renderedView && previous?.connection === hass?.connection &&
        previous?.user?.is_admin === hass?.user?.is_admin &&
        (!id || previous?.states?.[id] === hass?.states?.[id])) {
      const remaining = 180 - (performance.now() - (this._audioRefreshAt ?? -Infinity));
      if (remaining > 0 && this._audioRefresh == null) {
        this._audioRefresh = window.setTimeout(() => {
          this._audioRefresh = null;
          if (this.isConnected) {
            this._audioRefreshAt = performance.now();
            this.render(true);
          }
        }, remaining);
      }
      if (remaining > 0) return;
      this._audioRefreshAt = performance.now();
    } else {
      this._audioRefreshAt = null;
    }
    this.render(true);
  }


  connectedCallback() {
    this._fullscreenChanged ??= () => {
      if (!this._isVideoFullscreen()) this._hdFailed = null;
      if (this.isConnected && this.config && this._hass) this.render();
    };
    this.addEventListener?.("fullscreenchange",this._fullscreenChanged);
    this._guardAudioPress ??= event => {
      // Talk captures its pointer on the persistent video container. Allow
      // the connecting and live indicators to update throughout a long hold.
      if (event.target.closest?.("#hc-sentinel-talk") && this._getTalkMode() === "hold") return;
      if (!event.target.closest?.(".hik-audio-console-overlay, #hik-speaker-toggle-overlay, #hik-volume-overlay, .hc-speakers")) return;
      this._releaseAudioPress?.();
      const release = end => {
        if (end?.pointerId != null && end.pointerId !== event.pointerId) return;
        window.removeEventListener("pointerup", release, true);
        window.removeEventListener("pointercancel", release, true);
        window.removeEventListener("blur", release);
        this._releaseAudioPress = null;
        // Let the browser dispatch click to the pressed control first.
        if (this._audioDeferred && this.isConnected) this._queueRender();
        this._audioDeferred = false;
      };
      this._releaseAudioPress = release;
      window.addEventListener("pointerup", release, true);
      window.addEventListener("pointercancel", release, true);
      window.addEventListener("blur", release);
    };
    this.addEventListener?.("pointerdown", this._guardAudioPress, true);
    if (this._hass && this.config) this.render(true);
  }

  disconnectedCallback() {
    this.removeEventListener?.("fullscreenchange",this._fullscreenChanged);
    this._hdFailed = this._zoom = null;
    this._activity = this._dayStrip = this._diagnosis = null;
    this.removeEventListener?.("pointerdown", this._guardAudioPress, true);
    this._releaseAudioPress?.();
    window.clearTimeout(this._audioRefresh);
    this._audioRefresh = null;
    this._audioRefreshAt = null;
    this._listenForSounds(null);
    window.clearTimeout(this._soundTimer);
    window.clearTimeout(this._meterTimer);
    this._sounds?.clear();
    this._renderedView = null;
    window.clearTimeout(this._playbackWatch);
    window.clearTimeout(this._audioFreshnessTimer);
    this._debugOverlayOpen = false;
    this._releaseDebug();
    this.stopMove();
    this._cancelRefocus();
    this._videoSignature = null;
    this._talkRequested = false;
    this._talkLatched = false;
    this._detachTalkReleaseListeners();
    this._clearMiniCameraCycleTimer?.();
    this._stopTalkbackDirect();
    this._teardownTalkAudioGraph();
    this._teardownAudioGraph();
    this._cleanupVideoCard();
    this._cleanupGridVideoCards();
  }

  stopRepeater() {
    this.stopMove();
  }

  _cleanupVideoCard() {
    this._stopStreamReadings();
    window.clearTimeout(this._liveCheck);
    if (this._liveHealth) this._liveHealth.video = null;
    this._liveCheck = null;
    this._videoMount = null;
    this._teardownWebRtcPtzBindings();
    this._clearMiniWebRtcControlTimers();
    this._clearMiniOverlayHideTimer();
    this._teardownMiniWebRtcNativeControls();
    if (this._mediaSyncObserver) {
      try { this._mediaSyncObserver.disconnect(); } catch (err) {}
    }
    this._mediaSyncObserver = null;
    this._teardownAudioGraph?.();
    this._teardownTalkAudioGraph?.();

    const card = this._videoCard;
    this._videoCard = null;
    this._videoCardConfig = null;
    if (!card) return;
    try {
      if (typeof card.remove === "function") card.remove();
      else if (card.parentNode) card.parentNode.removeChild(card);
    } catch (err) {}
  }

  // Reattaching even the same picture-entity fires disconnectedCallback and
  // can tear down its stream. Only replace siblings of the live media path.
  _updateView(opening, stylesheet, content) {
    const card = this.querySelector(":scope > .hc-card");
    const block = card?.querySelector(".hik-video-block");
    if (!block) {
      this.innerHTML = opening + stylesheet + content;
      return;
    }
    const template = document.createElement("template");
    // The stylesheet is static and already connected.
    template.innerHTML = opening + content;
    const next = template.content.firstElementChild;
    const nextBlock = next.querySelector(".hik-video-block");
    const sync = (current, fresh, names) => {
      for (const name of names) {
        const value = fresh.getAttribute(name);
        if (current.getAttribute(name) === value) continue;
        if (value === null) current.removeAttribute(name);
        else current.setAttribute(name, value);
      }
    };
    const replaceAround = (anchor, fresh, keep, incoming) => {
      // Removing a focused field can force layout immediately. Insert the
      // replacement first so the dashboard cannot clamp its scroll position
      // to the height of a temporarily collapsed panel.
      const old = [...anchor.parentNode.childNodes].filter(node => node !== anchor && node !== keep);
      if (keep && incoming) {
        while (incoming.previousSibling) keep.before(incoming.parentNode.firstChild);
        incoming.remove();
      }
      while (fresh.previousSibling) anchor.before(fresh.parentNode.firstChild);
      while (fresh.nextSibling) anchor.after(fresh.parentNode.lastChild);
      for (const node of old) node.remove();
    };
    sync(card, next, ["data-theme", "data-layout", "data-entity", "style"]);
    sync(block.parentElement, nextBlock.parentElement, ["class"]);
    sync(block, nextBlock, ["class", "role", "tabindex", "aria-label"]);
    // A state update during pointerdown must not detach the switch before click.
    const header = card.querySelector(".hc-header");
    const nextHeader = next.querySelector(".hc-header");
    if (header?.querySelector(".hc-view-switch") && nextHeader?.querySelector(".hc-view-switch")) {
      header.querySelector(".hc-heading").replaceWith(nextHeader.querySelector(".hc-heading"));
      sync(header.querySelector("#hik-overlay-grid-toggle"), nextHeader.querySelector("#hik-overlay-grid-toggle"),
        ["aria-pressed","title","aria-label"]);
      replaceAround(block, nextBlock, header, nextHeader);
    } else replaceAround(block, nextBlock);
    const media = block.firstElementChild;
    const nextMedia = nextBlock.firstElementChild;
    if (media?.id !== nextMedia.id) {
      block.replaceChildren(...nextBlock.childNodes);
      return;
    }
    replaceAround(media, nextMedia);
    if (media.id === "hik-channel-zero") {
      if (media.dataset.source !== nextMedia.dataset.source) media.replaceWith(nextMedia);
      else {
        const cells = media.querySelector(".hc-zero-cells");
        const incoming = nextMedia.querySelector(".hc-zero-cells");
        if (!cells.isEqualNode(incoming)) cells.replaceWith(incoming);
      }
      return;
    }
    if (media.id !== "hik-grid-view") return;
    media.querySelector(".hc-grid-title").replaceWith(nextMedia.querySelector(".hc-grid-title"));
    const tiles = [...media.querySelectorAll("[data-grid-focus]")];
    const incoming = [...nextMedia.querySelectorAll("[data-grid-focus]")];
    if (tiles.length !== incoming.length ||
        tiles.some((tile, i) => tile.dataset.gridFocus !== incoming[i].dataset.gridFocus)) {
      media.replaceWith(nextMedia);
      return;
    }
    tiles.forEach((tile, i) => {
      sync(tile, incoming[i], ["class", "title", "aria-label", "aria-pressed"]);
      replaceAround(tile.firstElementChild, incoming[i].firstElementChild);
    });
  }


  _isVideoFullscreen() {
    const el = this.getRootNode?.()?.fullscreenElement || globalThis.document?.fullscreenElement;
    return !!el && (el === this || el === this.querySelector(".hik-video-block"));
  }

  _fullscreenSource(cam, attrs) {
    if (!this.config.fullscreen_hd || !this._isVideoFullscreen() || this._gridMode ||
        !cam?.entry_id || !attrs.identity_revision || attrs.playback_active ||
        attrs.stream_mode === "snapshot" || attrs.stream_profile !== "sub" ||
        !attrs.main_stream_id || this._hdFailed === this._selectedKey) return null;
    const matches = (this._renderPass?.cameraEntries ?? Object.entries(this._hass.states)).filter(([id,state])=>{
      const a=state?.attributes;
      const platform=this._hass.entities?.[id]?.platform;
      return id.startsWith("camera.") && (!platform || platform==="ha_hikvision_bridge") &&
        a?.bridge_role==="fullscreen_main" && a.entry_id===cam.entry_id &&
        String(a.source_channel)===String(cam.channel) && a.identity_revision===attrs.identity_revision &&
        String(a.stream_id)===String(attrs.main_stream_id) && !a.restored &&
        !["unavailable","unknown"].includes(state.state);
    });
    return matches.length===1 ? matches[0][0] : null;
  }

  _fallbackFromHD() {
    if (!this._hdEntity) return false;
    this._hdFailed = this._selectedKey;
    this._noteConnection(this.selectedCamera,"Fullscreen HD unavailable · resumed normal stream");
    this.render();
    return true;
  }

  _toggleFullscreenVideo() {
    const el = this._normalizeCardMode(this.config.card_mode) === "mini" ? this.querySelector(".hik-video-block") : this;
    if (!el) return;
    const doc = document;
    const isFs = (this.getRootNode?.()?.fullscreenElement || doc.fullscreenElement) === el;
    if (isFs) {
      doc.exitFullscreen?.().catch?.(() => {});
    } else {
      el.requestFullscreen?.().catch?.(() => {});
    }
  }

  _playbackTickerText() {
    const cam = this.selectedCamera;
    const refs = cam ? this.refsForChannel(cam) : {};
    const attrs = this.getEntity(refs.camera)?.attributes || {};
    const value = attrs.playback_requested_time || attrs.playback_clip_start_time;
    return value ? this.formatDateTimeLocal(value) : "";
  }


  _getPlaybackRate() {
    return Number(this._playbackRate || 1);
  }

  _setPlaybackRate(value) {
    const parsed = Number(value);
    this._playbackRate = [1, 2, 5, 10, 20].includes(parsed) ? parsed : 1;
    this.render();
  }

  _bindPlaybackSeekHold(button, direction = 1) {
    if (!button) return;
    const click = (ev) => {
      ev.preventDefault();
      this._runPlayback(() => this.seekPlayback(direction * this._getPlaybackRate()));
    };
    button.addEventListener("click", click);
  }

  _getWebRtcPtzActionSignature(node) {
    if (!node) return "";
    const bits = [];
    const push = (value) => {
      if (value == null) return;
      const normalized = String(value).trim().toLowerCase();
      if (normalized) bits.push(normalized);
    };

    [node.title, node.ariaLabel, node.className, node.getAttribute?.("class"), node.getAttribute?.("aria-label"), node.getAttribute?.("label"), node.dataset?.action, node.dataset?.direction, node.dataset?.dir, node.textContent].forEach(push);
    node.querySelectorAll?.("[icon], ha-icon, mwc-icon-button, ha-icon-button, button").forEach((el) => {
      push(el.className);
      push(el.getAttribute?.("class"));
      push(el.getAttribute?.("icon"));
      push(el.getAttribute?.("aria-label"));
      push(el.getAttribute?.("label"));
      push(el.title);
      push(el.textContent);
    });

    return bits.join(" ");
  }

  _detectWebRtcPtzAction(node, traceId = "") {
    const signature = this._getWebRtcPtzActionSignature(node);
    if (!signature) return "";

    const has = (...terms) => terms.some((term) => signature.includes(term));
    const hasZoomWord = has("zoom", "magnify", "loupe", "search");
    let action = "";

    if (has("zoom out", "magnify-minus", "zoom_out") || (hasZoomWord && has("minus", "remove", "subtract", "mdi:minus", "mdi:magnify-minus", "-"))) action = "zoom_out";
    else if (has("zoom in", "magnify-plus", "zoom_in") || (hasZoomWord && has("plus", "add", "expand", "mdi:plus", "mdi:magnify-plus", "+"))) action = "zoom_in";
    else if (has("move left", " pan left", "arrow-left", "chevron-left", "keyboardarrowleft") || signature.startsWith("left")) action = "left";
    else if (has("move right", " pan right", "arrow-right", "chevron-right", "keyboardarrowright") || signature.startsWith("right")) action = "right";
    else if (has("move up", " pan up", "arrow-up", "chevron-up", "keyboardarrowup") || signature.startsWith("up")) action = "up";
    else if (has("move down", " pan down", "arrow-down", "chevron-down", "keyboardarrowdown") || signature.startsWith("down")) action = "down";

    if (this.isDebugEnabled()) {
      this._pushTraceDebug("webrtc", action ? "debug" : "warn", action ? "webrtc_ptz_action_detected" : "webrtc_ptz_action_unmatched", action ? `Detected WebRTC PTZ action ${action}` : "Could not classify WebRTC PTZ control", {
        trace_id: traceId || "",
        signature,
        node_name: node?.nodeName || "",
        class_name: node?.className || node?.getAttribute?.("class") || "",
      }, traceId || "", "frontend");
    }
    return action;
  }

  _triggerLegacyZoom(direction = 0, traceId = "") {
    const dir = Number(direction || 0);
    const legacyButton = this.querySelector(`.lens-btn[data-service="zoom"][data-direction="${dir}"]`);
    this._pushTraceDebug("ptz", "info", "legacy_zoom_attempt", dir > 0 ? "Routing zoom to legacy zoom in control" : "Routing zoom to legacy zoom out control", {
      direction: dir,
      legacy_button_found: !!legacyButton,
    }, traceId, "frontend");
    if (legacyButton && typeof legacyButton.click === "function") {
      legacyButton.click();
      return true;
    }
    this.callLens("zoom", dir, { trace_id: traceId, source: "webrtc" });
    return true;
  }

  _handleWebRtcPtzAction(action, phase = "click", traceId = "") {
    if (!action || !this.canPtz() || this._returningHome) {
      this._pushTraceDebug("webrtc", "warn", "webrtc_ptz_action_skipped", "Skipped WebRTC PTZ action", { action, phase, can_ptz: this.canPtz(), returning_home: !!this._returningHome }, traceId, "frontend");
      return;
    }

    const speed = Math.max(1, Math.min(100, Number(this.config.speed || 50)));
    this._pushTraceDebug("webrtc", phase === "end" ? "debug" : "info", "webrtc_ptz_action_routed", `Routing WebRTC PTZ action ${action}`, { action, phase, speed }, traceId, "frontend");
    if (phase === "end") {
      if (["left", "right", "up", "down"].includes(action)) this.stopMove({ trace_id: traceId, source: "webrtc", action });
      return;
    }

    if (action === "zoom_in") {
      this._triggerLegacyZoom(1, traceId);
      return;
    }
    if (action === "zoom_out") {
      this._triggerLegacyZoom(-1, traceId);
      return;
    }

    const pan = action === "left" ? -speed : action === "right" ? speed : 0;
    const tilt = action === "up" ? speed : action === "down" ? -speed : 0;

    this.stopMove({ trace_id: traceId, source: "webrtc", action: `${action}_preflight` });
    this.startMove(pan, tilt, { trace_id: traceId, source: "webrtc", action });
  }

  _clearWebRtcPtzRetryTimers() {}


  _getWebRtcCandidateRoots(root) {
    return [];
  }

  _findWebRtcPtzRoot(root) {
    return { ptzRoot: null, candidates: [], buttonCount: 0 };
  }

  _bindWebRtcPtzButtons(root) {
    return false;
  }


  _setupWebRtcPtzBindings(card, playbackMode = false) {
    this._teardownWebRtcPtzBindings();
    this._webRtcPtzBindAttempts = 0;
    this._webRtcPtzLastBindAt = new Date().toISOString();
    if (!card) {
      this._webRtcPtzLastBindReason = "disabled:no_card";
      this._teardownMiniWebRtcNativeControls(card);
      return;
    }
    if (playbackMode) {
      this._webRtcPtzLastBindReason = "disabled:playback_mode";
      this._teardownMiniWebRtcNativeControls(card);
      return;
    }
    this._webRtcPtzLastBindReason = "disabled:custom_overlay";
    this._webRtcPtzLastCandidateCount = 0;
    this._webRtcPtzLastButtonCount = 0;
    this._webRtcPtzBound = true;
    this._scheduleMiniWebRtcNativeControls(card, playbackMode);
  }


  _teardownWebRtcPtzBindings() {
    this._clearMiniWebRtcControlTimers();
    this._teardownMiniWebRtcNativeControls();
    if (typeof this._webRtcPtzCleanup === "function") {
      try { this._webRtcPtzCleanup(); } catch (err) {}
    }
    this._webRtcPtzCleanup = null;
    this._webRtcPtzBound = false;
  }

  _clearMiniWebRtcControlTimers() {
    if (!Array.isArray(this._miniWebRtcControlTimers)) {
      this._miniWebRtcControlTimers = [];
      return;
    }
    this._miniWebRtcControlTimers.forEach((timerId) => {
      try { window.clearTimeout(timerId); } catch (err) {}
    });
    this._miniWebRtcControlTimers = [];
  }

  _clearMiniOverlayHideTimer() {
    if (!this._miniOverlayHideTimer) return;
    try { window.clearTimeout(this._miniOverlayHideTimer); } catch (err) {}
    this._miniOverlayHideTimer = null;
  }

  _setMiniOverlayVisible(visible = false, card = this._videoCard) {
    this._miniOverlayVisible = visible === true;
    const target = card || this._videoCard || null;
    if (!target || typeof target.toggleAttribute !== "function") return;
    try {
      target.toggleAttribute("data-hik-mini-reveal", this._miniOverlayVisible === true);
    } catch (err) {}
  }

  _scheduleMiniOverlayAutoHide(block) {
    this._clearMiniOverlayHideTimer();
    const shell = block || this.querySelector(".hik-video-block.is-mini");
    if (!shell) return;
    this._miniOverlayHideTimer = window.setTimeout(() => {
      const active = document?.activeElement || null;
      if (this._talkRequested || (active && shell.contains(active))) return;
      this._setMiniOverlayVisible(false);
    }, 2200);
  }

  _bindMiniOverlayInteractions() {
    const block = this.querySelector(".hik-video-block.is-mini");
    if (!block) {
      this._clearMiniOverlayHideTimer();
      this._setMiniOverlayVisible(false);
      return;
    }
    if (block.dataset.hikMiniOverlayBound === "true") return;
    this._setMiniOverlayVisible(false);
    block.dataset.hikMiniOverlayBound = "true";

    const show = () => {
      this._clearMiniOverlayHideTimer();
      this._setMiniOverlayVisible(true);
    };
    const hide = () => {
      const active = document?.activeElement || null;
      if (active && block.contains(active)) return;
      this._clearMiniOverlayHideTimer();
      this._setMiniOverlayVisible(false);
    };

    block.addEventListener("pointerenter", show);
    block.addEventListener("pointerleave", hide);
    block.addEventListener("focusin", show);
    block.addEventListener("focusout", () => window.setTimeout(hide, 0));
    block.addEventListener("pointerdown", (ev) => {
      if (ev?.pointerType !== "touch") return;
      show();
      this._scheduleMiniOverlayAutoHide(block);
    });
  }

  _clearMiniCameraCycleTimer() {
    if (!this._miniCameraCycleTimer) return;
    try { window.clearTimeout(this._miniCameraCycleTimer); } catch (err) {}
    this._miniCameraCycleTimer = null;
  }

  _getMiniCameraCycleSeconds() {
    const raw = Number(this.config?.mini_camera_cycle_seconds ?? 60);
    if (!Number.isFinite(raw)) return 60;
    return Math.max(5, Math.min(3600, Math.round(raw)));
  }

  _cameraHasMotion(camera) {
    if (!camera || camera.channel == null) return false;
    const motionEntity = this.getEntity(this.findEntityForChannel(camera.channel, "motion", camera));
    return String(motionEntity?.state || "").toLowerCase() === "on";
  }

  _getMiniPriorityMotionIndex(currentIndex = 0) {
    const cameras = this.cameras || [];
    if (!cameras.length) return -1;
    const normalizedIndex = Math.max(0, Math.min(Number(currentIndex || 0), cameras.length - 1));
    if (this._cameraHasMotion(cameras[normalizedIndex])) return normalizedIndex;
    for (let offset = 1; offset < cameras.length; offset += 1) {
      const index = (normalizedIndex + offset) % cameras.length;
      if (this._cameraHasMotion(cameras[index])) return index;
    }
    return -1;
  }

  _syncMiniCameraCycle({ playbackActive = false } = {}) {
    const cameras = this.cameras || [];
    const enabled = !this._talkRequested && !this._zoom && !this._isVideoFullscreen() && this._isMiniCardMode() && playbackActive !== true && cameras.length > 1;
    if (!enabled) {
      this._clearMiniCameraCycleTimer();
      this._miniNoMotionSince = 0;
      this._miniCycleSelectedKey = "";
      return;
    }

    const currentIndex = Math.max(0, Math.min(Number(this.selected || 0), cameras.length - 1));
    const currentCamera = cameras[currentIndex] || null;
    const currentKey = currentCamera?.channel != null ? this._cameraKey(currentCamera) : `idx:${currentIndex}`;

    if (currentKey !== this._miniCycleSelectedKey) {
      this._miniCycleSelectedKey = currentKey;
      this._miniNoMotionSince = this._cameraHasMotion(currentCamera) ? 0 : Date.now();
    }

    const motionIndex = this._getMiniPriorityMotionIndex(currentIndex);
    this._clearMiniCameraCycleTimer();

    if (motionIndex >= 0) {
      if (motionIndex !== currentIndex) {
        this._miniCameraCycleTimer = window.setTimeout(() => {
          this._miniCameraCycleTimer = null;
          if (this._selectedKey === currentKey) this._selectKnownCamera(cameras[motionIndex], "motion");
        }, 0);
        return;
      }
      this._miniNoMotionSince = 0;
      return;
    }

    if (!Number.isFinite(this._miniNoMotionSince) || this._miniNoMotionSince <= 0) {
      this._miniNoMotionSince = Date.now();
    }

    const intervalMs = this._getMiniCameraCycleSeconds() * 1000;
    const dueAt = this._miniNoMotionSince + intervalMs;
    const remaining = Math.max(0, dueAt - Date.now());

    if (remaining <= 0) {
      const nextIndex = (currentIndex + 1) % cameras.length;
      this._miniCameraCycleTimer = window.setTimeout(() => {
        this._miniCameraCycleTimer = null;
        if (this._selectedKey === currentKey) this._selectKnownCamera(cameras[nextIndex], "idle");
      }, 0);
      return;
    }

    this._miniCameraCycleTimer = window.setTimeout(() => {
      this._miniCameraCycleTimer = null;
      this._queueRender();
    }, remaining);
  }

  _findNestedSelector(root, selector) {
    if (!root || !selector) return null;
    try {
      if (typeof root.querySelector === "function") {
        const direct = root.querySelector(selector);
        if (direct) return direct;
      }
    } catch (err) {}
    const nodes = root.children ? Array.from(root.children) : [];
    for (const node of nodes) {
      if (node?.shadowRoot) {
        const nestedShadow = this._findNestedSelector(node.shadowRoot, selector);
        if (nestedShadow) return nestedShadow;
      }
      const nested = this._findNestedSelector(node, selector);
      if (nested) return nested;
    }
    return null;
  }

  _injectMiniWebRtcNativeControlStyle(card) {
    const root = card?.shadowRoot;
    if (!root || typeof root.querySelector !== "function") return;
    if (root.querySelector("style[data-hik-mini-native-style]")) return;
    const style = document.createElement("style");
    style.setAttribute("data-hik-mini-native-style", "true");
    style.textContent = `
      .controls {
        display:flex !important;
        align-items:center;
        justify-content:flex-end;
        gap:8px;
        flex-wrap:wrap;
        opacity:0;
        transform:translateY(4px);
        pointer-events:none;
        transition:opacity 160ms ease, transform 160ms ease;
      }
      :host([data-hik-mini-reveal="true"]) .controls,
      .controls:focus-within {
        opacity:1;
        transform:translateY(0);
        pointer-events:auto;
      }
      .hik-mini-native-controls {
        display:inline-flex;
        align-items:center;
        gap:8px;
        flex-wrap:nowrap;
        pointer-events:auto;
      }
      .hik-mini-native-controls:empty {
        display:none;
      }
      .hik-mini-native-btn,
      .hik-mini-native-select {
        height:32px;
        min-height:32px;
        border-radius:16px;
        border:1px solid rgba(255,255,255,0.18);
        background:rgba(10,14,20,0.54);
        color:var(--primary-text-color, #fff);
        backdrop-filter:blur(10px);
        box-shadow:0 8px 18px rgba(0,0,0,0.22);
      }
      .hik-mini-native-btn {
        display:inline-flex;
        align-items:center;
        justify-content:center;
        gap:6px;
        padding:0 12px;
        cursor:pointer;
        font:inherit;
        font-size:12px;
        font-weight:600;
      }
      .hik-mini-native-btn.is-icon {
        width:32px;
        min-width:32px;
        padding:0;
        gap:0;
      }
      .hik-mini-native-btn ha-icon,
      .hik-mini-native-select ha-icon {
        --mdc-icon-size:16px;
      }
      .hik-mini-native-btn.is-live {
        border-color:color-mix(in srgb, var(--accent-color, #03a9f4) 60%, rgba(255,255,255,0.18));
        background:color-mix(in srgb, var(--accent-color, #03a9f4) 24%, rgba(10,14,20,0.54));
      }
      .hik-mini-native-select {
        display:inline-flex;
        align-items:center;
        gap:6px;
        padding:0 10px;
      }
      .hik-mini-native-select select {
        min-width:84px;
        max-width:148px;
        border:none;
        outline:none;
        background:transparent;
        color:inherit;
        font:inherit;
        font-size:12px;
        font-weight:600;
      }
      .hik-mini-native-select select option {
        color:#111;
      }
    `;
    root.appendChild(style);
  }

  _teardownMiniWebRtcNativeControls(card = this._videoCard) {
    const root = card?.shadowRoot || card || null;
    if (!root) return;
    try {
      card?.removeAttribute?.("data-hik-mini-reveal");
      root.querySelector(".hik-mini-native-controls")?.remove();
    } catch (err) {}
  }

  _scheduleMiniWebRtcNativeControls(card = this._videoCard, playbackMode = false) {
    this._clearMiniWebRtcControlTimers();
    const syncToken = (this._miniWebRtcControlSyncToken || 0) + 1;
    this._miniWebRtcControlSyncToken = syncToken;
    const runner = () => {
      if (this._miniWebRtcControlSyncToken !== syncToken) return;
      this._syncMiniWebRtcNativeControls(card, playbackMode);
    };
    [0, 80, 220, 480].forEach((delay) => {
      const timerId = window.setTimeout(runner, delay);
      this._miniWebRtcControlTimers.push(timerId);
    });
  }

  _syncMiniWebRtcNativeControls(card = this._videoCard, playbackMode = false) {
    if (!card || playbackMode || !this._isMiniCardMode() || this._gridMode || this._videoCardConfig?.type !== "custom:webrtc-camera") {
      this._teardownMiniWebRtcNativeControls(card);
      return false;
    }

    const root = card.shadowRoot || card;
    const controls = this._findNestedSelector(root, ".controls");
    if (!controls) return false;
    this._injectMiniWebRtcNativeControlStyle(card);
    this._setMiniOverlayVisible(this._miniOverlayVisible === true, card);

    let host = controls.querySelector(".hik-mini-native-controls");
    if (!host) {
      host = document.createElement("div");
      host.className = "hik-mini-native-controls";
      controls.appendChild(host);
    }

    const cameras = this.cameras || [];
    const currentIndex = Math.max(0, Math.min(Number(this.selected || 0), Math.max(0, cameras.length - 1)));
    const refs = this.selectedCamera ? this.refsForChannel(this.selectedCamera) : {};
    const camAttrs = refs.camera ? (this.getEntity(refs.camera)?.attributes || {}) : {};
    const streamAttrs = refs.stream ? (this.getEntity(refs.stream)?.attributes || {}) : {};
    const micAvailable = this._supportsTalkback();
    const talkActive = this._talkHoldActive || this._talkRequested;
    const talkMode = this._getTalkMode();

    host.innerHTML = `
      <button
        type="button"
        class="hik-mini-native-btn is-icon ${this._speakerEnabled ? "is-live" : ""}"
        data-role="speaker"
        title="${this._speakerEnabled ? "Mute speaker" : "Enable speaker"}"
        aria-label="${this._speakerEnabled ? "Mute speaker" : "Enable speaker"}"
        aria-pressed="${this._speakerEnabled ? "true" : "false"}"
      >
        <ha-icon icon="${this._speakerEnabled ? "mdi:volume-high" : "mdi:volume-off"}"></ha-icon>
      </button>
      ${micAvailable ? `
        <button
          type="button"
          class="hik-mini-native-btn is-icon ${talkActive ? "is-live" : ""}"
          data-role="mic"
          title="${talkMode === "toggle" ? (talkActive ? "End talk" : "Start talk") : "Hold to talk"}"
          aria-label="${talkMode === "toggle" ? (talkActive ? "End talk" : "Start talk") : "Hold to talk"}"
          aria-pressed="${talkActive ? "true" : "false"}"
        >
          <ha-icon icon="mdi:microphone"></ha-icon>
        </button>
      ` : ""}
      <button
        type="button"
        class="hik-mini-native-btn is-icon"
        data-role="fullscreen"
        title="Fullscreen"
        aria-label="Fullscreen"
      >
        <ha-icon icon="mdi:fullscreen"></ha-icon>
      </button>
      <button
        type="button"
        class="hik-mini-native-btn is-icon"
        data-role="snapshot"
        title="Take snapshot"
        aria-label="Take snapshot"
      >
        <ha-icon icon="mdi:camera-outline"></ha-icon>
      </button>
    `;

    const speakerButton = host.querySelector('[data-role="speaker"]');
    if (speakerButton) {
      speakerButton.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this._setSpeakerEnabled(!this._speakerEnabled);
      });
    }

    const micButton = host.querySelector('[data-role="mic"]');
    if (micButton) {
      if (talkMode === "toggle") {
        micButton.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          this._handleTalkToggle(ev);
        });
      } else {
        this._bindHoldTalkButton(micButton);
      }
    }

    const fullscreenButton = host.querySelector('[data-role="fullscreen"]');
    if (fullscreenButton) {
      fullscreenButton.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        this._toggleFullscreenVideo();
      });
    }

    const snapshotButton = host.querySelector('[data-role="snapshot"]');
    if (snapshotButton) {
      snapshotButton.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        await this._takeSnapshot();
      });
    }

    return true;
  }


  _findNestedSnapshotSource(root) {
    if (!root) return null;
    if (typeof root.matches === "function" && (root.matches("canvas") || root.matches("video") || root.matches("img"))) return root;
    if (typeof root.querySelector === "function") {
      const direct = root.querySelector("canvas, video, img");
      if (direct) return direct;
    }
    const nodes = root.children ? Array.from(root.children) : [];
    for (const node of nodes) {
      if (node?.shadowRoot) {
        const nestedShadow = this._findNestedSnapshotSource(node.shadowRoot);
        if (nestedShadow) return nestedShadow;
      }
      const nested = this._findNestedSnapshotSource(node);
      if (nested) return nested;
    }
    return null;
  }

  _snapshotFilenameBase() {
    const selectedName = String(this.selectedCamera?.name || "").trim().replace(/[^a-zA-Z0-9_.-]+/g, "_");
    return selectedName || this._computeStreamName();
  }

  _blobExtension(type = "") {
    const normalized = String(type || "").toLowerCase();
    if (normalized.includes("jpeg") || normalized.includes("jpg")) return "jpg";
    if (normalized.includes("webp")) return "webp";
    if (normalized.includes("bmp")) return "bmp";
    if (normalized.includes("gif")) return "gif";
    return "png";
  }

  _downloadBlob(blob, prefix = "hikvision-snapshot") {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const extension = this._blobExtension(blob.type);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${prefix}-${stamp}.${extension}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async _captureSnapshotBlob(source) {
    if (!source) return null;
    const tag = String(source.tagName || "").toLowerCase();
    if (tag === "canvas" && typeof source.toBlob === "function") {
      return await new Promise((resolve) => source.toBlob((blob) => resolve(blob || null), "image/png"));
    }

    const width = tag === "video"
      ? Math.max(0, Number(source.videoWidth || 0))
      : Math.max(0, Number(source.naturalWidth || source.width || 0));
    const height = tag === "video"
      ? Math.max(0, Number(source.videoHeight || 0))
      : Math.max(0, Number(source.naturalHeight || source.height || 0));
    if (!width || !height) return null;
    if (tag === "video" && Number(source.readyState || 0) < 2) return null;

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, width, height);
    return await new Promise((resolve) => canvas.toBlob((blob) => resolve(blob || null), "image/png"));
  }

  _resolveSnapshotEntityPictureUrl() {
    const refs = this.selectedCamera ? this.refsForChannel(this.selectedCamera) : {};
    const cameraEntity = refs.camera ? this.getEntity(refs.camera) : null;
    const entityPicture = String(cameraEntity?.attributes?.entity_picture || "").trim();
    if (!entityPicture) return "";
    if (/^https?:\/\//i.test(entityPicture)) return entityPicture;
    if (typeof this._hass?.hassUrl === "function") return this._hass.hassUrl(entityPicture);
    return entityPicture;
  }
  async _takeSnapshot() {
    const cam = this.selectedCamera;
    if (!cam) return;
    const key = this._cameraKey(cam);
    const current = () => {
      const selected = this.selectedCamera;
      return selected && this._cameraKey(selected) === key;
    };
    const filename = this._snapshotFilenameBase();
    const fallbackUrl = this._resolveSnapshotEntityPictureUrl();
    const host = this.querySelector("#hikvision-video-host");
    let blob = null;
    try {
      blob = await this._captureSnapshotBlob(this._findNestedSnapshotSource(host));
    } catch (err) {}

    if (!blob && fallbackUrl && current()) {
      try {
        const response = await fetch(fallbackUrl, { credentials: "include" });
        if (response.ok) blob = await response.blob();
      } catch (err) {}
    }
    if (blob && current()) this._downloadBlob(blob, filename);
  }

  _computeStreamName() {
    const refs = this.getRefs?.() || {};
    const entityId = refs.camera || this.config.entity || this.config.camera_entity || "";
    return String(entityId || "")
      .replace(/^camera\./, "")
      .replace(/[^a-zA-Z0-9_.:-]/g, "_") || "hikvision_cam";
  }

  _normalizeDebugConfig(config = {}) {
    const incoming = config?.debug && typeof config.debug === "object" ? config.debug : {};
    const legacyEnabled = config?.show_audio_debug === true || config?.show_playback_debug === true;
    const categories = Array.isArray(incoming.categories) && incoming.categories.length ? incoming.categories.map((value) => String(value || "").toLowerCase()) : ["audio", "playback", "video", "backend", "controls", "ptz", "webrtc", "service", "state", "render"];
    const levels = Array.isArray(incoming.levels) && incoming.levels.length ? incoming.levels.map((value) => String(value || "").toLowerCase()) : ["error", "warn", "info", "debug"];
    return {
      enabled: incoming.enabled === true || legacyEnabled,
      default_open: incoming.default_open === true,
      max_entries: Math.max(25, Math.min(500, Number(incoming.max_entries ?? 150) || 150)),
      categories: Array.from(new Set(categories)),
      levels: Array.from(new Set(levels)),
    };
  }

  _normalizeCardMode(value = "full") {
    return String(value || "full").trim().toLowerCase() === "mini" ? "mini" : "full";
  }

  _isMiniCardMode() {
    return this._normalizeCardMode(this.config?.card_mode) === "mini";
  }

  _normalizeConfiguredStreamMode(value = "auto") {
    const normalized = String(value ?? "auto").trim().toLowerCase();
    return ["auto", "snapshot", "rtsp_direct", "webrtc_direct", "rtsp", "webrtc"].includes(normalized)
      ? normalized
      : "auto";
  }

  _normalizeConfiguredStreamChannel(value = "auto") {
    const normalized = String(value ?? "auto").trim().toLowerCase();
    if (["auto", "main", "sub"].includes(normalized)) return normalized;
    if (["101", "201", "301", "mainstream", "main_stream", "main-stream"].includes(normalized)) return "main";
    if (["102", "202", "302", "substream", "sub_stream", "sub-stream"].includes(normalized)) return "sub";
    return "auto";
  }

  _getConfiguredStreamChannel() {
    return this._normalizeConfiguredStreamChannel(this.config?.stream_channel ?? this.config?.stream_profile);
  }

  isDebugEnabled() {
    return this.config?.debug?.enabled === true;
  }

  _nextDebugTraceId(prefix = "trace") {
    this._debugTraceSeq = Number.isFinite(this._debugTraceSeq) ? this._debugTraceSeq + 1 : 1;
    return `${String(prefix || "trace").toLowerCase()}-${String(this._debugTraceSeq).padStart(4, "0")}`;
  }

  _getDebugCameraSnapshot() {
    const cam = this.selectedCamera || {};
    const refs = cam.channel != null ? this.refsForChannel(cam) : {};
    const cameraEntity = refs.camera ? this.getEntity?.(refs.camera) : null;
    return {
      card_version: HIKVISION_BRIDGE_CARD_FRONTEND_VERSION,
      selected_camera: cam?.name || "",
      channel: cam?.channel != null ? String(cam.channel) : "",
      online: !!this.isOnline?.(),
      ptz_supported: !!this.canPtz?.(),
      returning_home: !!this._returningHome,
      speaker_enabled: !!this._speakerEnabled,
      talk_active: !!this._talkActive,
      stream_mode: String(this._requestedStreamMode || this.config?.stream_mode || "auto"),
      playback_active: cameraEntity?.attributes?.playback_active === true,
      playback_requested_time: cameraEntity?.attributes?.playback_requested_time || "",
      webrtc_configured: !!this._videoCardConfig && this._videoCardConfig?.type === "custom:webrtc-camera",
      webrtc_overlay_active: !!this._webRtcPtzBound,
      webrtc_ptz_attempts: this._webRtcPtzBindAttempts || 0,
      webrtc_ptz_last_bind_reason: this._webRtcPtzLastBindReason || "",
      webrtc_ptz_last_bind_at: this._webRtcPtzLastBindAt || "",
      webrtc_ptz_candidate_roots: this._webRtcPtzLastCandidateCount || 0,
      webrtc_ptz_button_count: this._webRtcPtzLastButtonCount || 0,
      speed: Math.max(1, Math.min(100, Number(this.config?.speed || 50))),
      ptz_duration: this.getPTZDuration?.(),
      lens_duration: this.getLensDuration?.(),
    };
  }

  _buildDebugSnapshot(camAttrs = null) {
    const snapshot = this._getDebugCameraSnapshot();
    if (camAttrs && typeof camAttrs === "object") {
      snapshot.backend_flags = this._sanitizeDebugObject({
        stream_mode: camAttrs.stream_mode,
        playback_active: camAttrs.playback_active === true,
        online: camAttrs.online,
      });
    }
    return snapshot;
  }

  _pushTraceDebug(category = "general", level = "info", event = "event", message = "", details = {}, traceId = "", source = "frontend") {
    const payload = { ...(details || {}) };
    if (traceId) payload.trace_id = traceId;
    return this._pushDebug(category, level, event, message, payload, source);
  }

  _findDebugTraceEntries(traceId = "") {
    const key = String(traceId || "").trim();
    if (!key) return [];
    return (this._debugEntries || []).filter((entry) => String(entry?.details?.trace_id || "") === key);
  }

  _sanitizeDebugValue(value) {
    let text = value == null ? "" : String(value);
    text = text.replace(/((?:rtsps?|https?):\/\/)([^\s@]+)@/gi, "$1<redacted>@");
    text = text.replace(/([?&](?:username|user|password|pass|pwd)=)[^&\s]+/gi, "$1<redacted>");
    text = text.replace(/(\bBearer\s+)[^\s"',]+/gi, "$1<redacted>");
    text = text.replace(/((?:access_token|token|password|authSig)=)[^&\s]+/gi, "$1<redacted>");
    text = text.replace(/(authorization["']?\s*[:=]\s*["']?)(?:Bearer\s+|Basic\s+)?[^\s"']+/gi, "$1<redacted>");
    return text;
  }

  _redactUrl(value) {
    const text = this._sanitizeDebugValue(value);
    return text || "-";
  }

  _sanitizeDebugObject(value, seen = null) {
    if (value == null) return value;
    const visited = seen instanceof WeakSet ? seen : new WeakSet();
    if (typeof value === "function") return "[Function]";
    if (typeof window !== "undefined" && value === window) return "[Window]";
    if (typeof document !== "undefined" && value === document) return "[Document]";
    if (typeof Node !== "undefined" && value instanceof Node) {
      const tag = String(value?.nodeName || value?.tagName || value?.localName || "node").toLowerCase();
      return `[Node:${tag}]`;
    }
    if (typeof Event !== "undefined" && value instanceof Event) {
      return {
        type: value.type || "",
        target: this._sanitizeDebugObject(value.target, visited),
        currentTarget: this._sanitizeDebugObject(value.currentTarget, visited),
      };
    }
    if (Array.isArray(value)) {
      if (visited.has(value)) return "[Circular]";
      visited.add(value);
      return value.map((item) => this._sanitizeDebugObject(item, visited));
    }
    if (typeof value === "object") {
      if (visited.has(value)) return "[Circular]";
      visited.add(value);
      const next = {};
      Object.entries(value).forEach(([key, raw]) => {
        const lower = String(key || "").toLowerCase();
        if (["password", "authorization", "authsig", "token", "access_token", "username"].includes(lower)) {
          next[key] = "<redacted>";
        } else {
          next[key] = this._sanitizeDebugObject(raw, visited);
        }
      });
      return next;
    }
    return typeof value === "string" ? this._sanitizeDebugValue(value) : value;
  }

  _debugEventLevelFromData(event = "", details = {}) {
    const name = String(event || "").toLowerCase();
    if (details?.error || /fail|error|denied|missing|closed/.test(name)) return "error";
    if (/warn|fallback|pause|stop/.test(name)) return "warn";
    if (/request|selected|created|open|received|active|start|resume|seek|switch|loaded/.test(name)) return "info";
    return "debug";
  }

  _isDebugPanelActive() {
    return this.config?.debug?.enabled === true && this._debugOverlayOpen === true;
  }

  _releaseDebug() {
    if (!this._isDebugPanelActive()) this._debugAudioStates = null;
    const previous = this._debugSubscription;
    this._debugSubscription = null;
    if (previous?.unsubscribe) this._unsubscribeDebug(previous.unsubscribe);
  }

  async _unsubscribeDebug(unsubscribe) {
    try {
      await unsubscribe();
    } catch {
      // A disconnected Home Assistant session may already have dropped it.
    }
  }

  _syncDebugRuntime() {
    if (!this._isDebugPanelActive() || !this._hass?.connection?.subscribeMessage) {
      this._releaseDebug();
      return;
    }
    const recorder = this.selectedCamera?.entry_id;
    if (!recorder) {
      this._releaseDebug();
      return;
    }
    const current = this._debugSubscription;
    if (current?.connection === this._hass.connection && current.recorder === recorder) return;
    this._releaseDebug();
    if (this._debugRecorder !== recorder) {
      this._debugRecorder = recorder;
      this._debugEntries = this._debugEntries.filter(item => item.source !== "backend");
      this._backendDebugAttributeSignature = null;
    }
    this._subscribeDebug(recorder);
  }

  _toggleVideoAccessoryPanel(panel = "") {
    const next = String(panel || "");
    if (next === "debug") {
      const willOpen = this._debugOverlayOpen !== true;
      this._debugOverlayOpen = willOpen;
      if (willOpen) this._videoAccessoryPanel = "";
    } else {
      this._debugOverlayOpen = false;
      this._videoAccessoryPanel = this._videoAccessoryPanel === next ? "" : next;
    }
    this._syncDebugRuntime();
    this.render();
  }

  _renderVideoAccessoryPanel(content = "") {
    const panel = String(this._videoAccessoryPanel || "");
    const hasDebugAccessory = this._debugOverlayOpen === true && String(content || "").trim() !== "";
    if ((!panel && !hasDebugAccessory) || !content) return "";
    return `
      <div class="hik-video-accessory-wrap">
        ${content}
      </div>
    `;
  }


  _debugOverlayStorageKey() {
    const cameraKey = this.selectedCamera?.entity || this.selectedCamera?.channel || this.selected || 'default';
    return `ha_hikvision_bridge_card.debug_overlay_rect.${cameraKey}`;
  }

  _debugOverlayMemoryStore() {
    try {
      if (!window.__haHikvisionBridgeCardDebugOverlayRects) window.__haHikvisionBridgeCardDebugOverlayRects = {};
      return window.__haHikvisionBridgeCardDebugOverlayRects;
    } catch (err) {
      return null;
    }
  }

  _normalizeDebugOverlayRect(rect = null) {
    const defaults = { width: 960, height: 620, x: 24, y: 24 };
    const src = rect && typeof rect === "object" ? rect : {};
    const widthRaw = Number(src.width);
    const heightRaw = Number(src.height);
    const xRaw = Number(src.x);
    const yRaw = Number(src.y);
    const width = Math.max(520, Math.min(1400, Number.isFinite(widthRaw) ? widthRaw : defaults.width));
    const height = Math.max(320, Math.min(1000, Number.isFinite(heightRaw) ? heightRaw : defaults.height));
    const x = Math.max(0, Number.isFinite(xRaw) ? xRaw : defaults.x);
    const y = Math.max(0, Number.isFinite(yRaw) ? yRaw : defaults.y);
    return { width, height, x, y };
  }

  _loadDebugOverlayRect() {
    try {
      const key = this._debugOverlayStorageKey();
      const memory = this._debugOverlayMemoryStore();
      const fromMemory = memory && memory[key];
      if (fromMemory) return this._normalizeDebugOverlayRect(fromMemory);
      const raw = window?.localStorage?.getItem?.(key);
      if (!raw) return null;
      const parsed = this._normalizeDebugOverlayRect(JSON.parse(raw));
      if (memory) memory[key] = parsed;
      return parsed;
    } catch (err) {
      return null;
    }
  }

  _saveDebugOverlayRect() {
    try {
      const key = this._debugOverlayStorageKey();
      const rect = this._normalizeDebugOverlayRect(this._debugOverlayRect);
      const memory = this._debugOverlayMemoryStore();
      if (memory) memory[key] = rect;
      window?.localStorage?.setItem?.(key, JSON.stringify(rect));
    } catch (err) {}
  }


_setDebugOverlayRect(nextRect = {}, { persist = true, rerender = true } = {}) {
  const next = this._normalizeDebugOverlayRect({ ...(this._debugOverlayRect || {}), ...(nextRect || {}) });
  this._debugOverlayRect = next;
  if (persist) this._saveDebugOverlayRect();
  this._applyDebugOverlayRectToElement(null, next);
  if (rerender) this._queueRender();
}

_applyDebugOverlayRectToElement(overlay = null, rect = null) {
  const el = overlay || this.querySelector('.hik-debug-terminal-window');
  if (!el) return;
  const next = this._normalizeDebugOverlayRect(rect || this._debugOverlayRect);
  el.style.setProperty('--hik-debug-overlay-x', `${Math.round(next.x)}px`);
  el.style.setProperty('--hik-debug-overlay-y', `${Math.round(next.y)}px`);
  el.style.setProperty('--hik-debug-overlay-width', `${Math.round(next.width)}px`);
  el.style.setProperty('--hik-debug-overlay-height', `${Math.round(next.height)}px`);
}

_getDebugOverlayStyle() {
  const rect = this._normalizeDebugOverlayRect(this._debugOverlayRect);
  return `--hik-debug-overlay-x:${Math.round(rect.x)}px; --hik-debug-overlay-y:${Math.round(rect.y)}px; --hik-debug-overlay-width:${Math.round(rect.width)}px; --hik-debug-overlay-height:${Math.round(rect.height)}px;`;
}

_getDebugOverlayElements() {
  return {
    overlay: this.querySelector('.hik-debug-terminal-window'),
    handle: this.querySelector('.hik-debug-terminal-head'),
    resizeHandle: this.querySelector('.hik-debug-resize-handle'),
  };
}

_syncDebugOverlayElementRect(rect = null) {
  const { overlay } = this._getDebugOverlayElements();
  if (!overlay) return;
  this._applyDebugOverlayRectToElement(overlay, rect);
}

_resetDebugOverlayRect() {
  this._setDebugOverlayRect(this._normalizeDebugOverlayRect(null));
}

_clampDebugOverlayRect(rect = null) {
  const next = this._normalizeDebugOverlayRect(rect || this._debugOverlayRect);
  const host = this.querySelector('.hik-video-block') || this.querySelector('.hik-card') || this;
  const hostWidth = Math.max(640, Math.round(host?.clientWidth || 0) || 960);
  const hostHeight = Math.max(420, Math.round(host?.clientHeight || 0) || 620);
  const width = Math.min(Math.max(520, next.width), Math.max(520, hostWidth - 24));
  const height = Math.min(Math.max(320, next.height), Math.max(320, hostHeight - 24));
  const maxX = Math.max(0, hostWidth - width - 12);
  const maxY = Math.max(0, hostHeight - height - 12);
  return { width, height, x: Math.min(Math.max(0, next.x), maxX), y: Math.min(Math.max(0, next.y), maxY) };
}

_cleanupDebugOverlayPointerState(pointerId = null, { flush = true, release = true } = {}) {
  const { overlay, handle, resizeHandle } = this._getDebugOverlayElements();
  const matchesPointer = (state) => state && (pointerId == null || state.pointerId === pointerId);
  const dragState = matchesPointer(this._debugOverlayDrag) ? this._debugOverlayDrag : null;
  const resizeState = matchesPointer(this._debugOverlayResize) ? this._debugOverlayResize : null;
  const hadInteraction = !!(dragState || resizeState);

  if (dragState) {
    this._debugOverlayDrag = null;
    if (release && handle && dragState.pointerId != null) {
      try { handle.releasePointerCapture(dragState.pointerId); } catch (err) {}
    }
  }
  if (resizeState) {
    this._debugOverlayResize = null;
    if (release && resizeHandle && resizeState.pointerId != null) {
      try { resizeHandle.releasePointerCapture(resizeState.pointerId); } catch (err) {}
    }
  }

  if (overlay) {
    overlay.classList.remove('is-moving');
    overlay.classList.remove('is-resizing');
  }
  if (flush && hadInteraction) this._flushDeferredDebugOverlayRender();
}

_updateDebugOverlayDrag(event) {
  const start = this._debugOverlayDrag;
  if (!start || start.pointerId !== event.pointerId) return false;
  const { overlay } = this._getDebugOverlayElements();
  if (!overlay) return false;
  const deltaX = event.clientX - start.startX;
  const deltaY = event.clientY - start.startY;
  if (start.active !== true) {
    if (Math.hypot(deltaX, deltaY) < 4) return true;
    start.active = true;
    overlay.classList.add('is-moving');
  }
  const next = this._clampDebugOverlayRect({ ...start.rect, x: start.rect.x + deltaX, y: start.rect.y + deltaY });
  this._debugOverlayRect = next;
  this._applyDebugOverlayRectToElement(overlay, next);
  return true;
}

_updateDebugOverlayResize(event) {
  const start = this._debugOverlayResize;
  if (!start || start.pointerId !== event.pointerId) return false;
  const { overlay } = this._getDebugOverlayElements();
  if (!overlay) return false;
  const next = this._clampDebugOverlayRect({
    ...start.rect,
    width: start.rect.width + (event.clientX - start.startX),
    height: start.rect.height + (event.clientY - start.startY),
  });
  this._debugOverlayRect = next;
  this._applyDebugOverlayRectToElement(overlay, next);
  return true;
}

_handleDebugOverlayWindowPointerMove(event) {
  if (this._debugOverlayDrag && this._debugOverlayDrag.pointerId === event.pointerId) {
    this._updateDebugOverlayDrag(event);
    return;
  }
  if (this._debugOverlayResize && this._debugOverlayResize.pointerId === event.pointerId) {
    this._updateDebugOverlayResize(event);
  }
}

_handleDebugOverlayWindowPointerEnd(event) {
  if (this._debugOverlayDrag && this._debugOverlayDrag.pointerId === event.pointerId) {
    this._commitDebugOverlayInteraction(event.pointerId);
    return;
  }
  if (this._debugOverlayResize && this._debugOverlayResize.pointerId === event.pointerId) {
    this._commitDebugOverlayInteraction(event.pointerId);
  }
}

_ensureDebugOverlayWindowHandlers() {
  if (this._boundDebugOverlayWindowHandlers) return;
  this._boundDebugOverlayWindowHandlers = {
    pointermove: (event) => this._handleDebugOverlayWindowPointerMove(event),
    pointerup: (event) => this._handleDebugOverlayWindowPointerEnd(event),
    pointercancel: (event) => this._handleDebugOverlayWindowPointerEnd(event),
    blur: () => this._commitDebugOverlayInteraction(),
  };
  window.addEventListener('pointermove', this._boundDebugOverlayWindowHandlers.pointermove, true);
  window.addEventListener('pointerup', this._boundDebugOverlayWindowHandlers.pointerup, true);
  window.addEventListener('pointercancel', this._boundDebugOverlayWindowHandlers.pointercancel, true);
  window.addEventListener('blur', this._boundDebugOverlayWindowHandlers.blur, true);
}

_commitDebugOverlayInteraction(pointerId = null) {
  if (this._debugOverlayInteractionCommitting === true) return;
  const dragState = this._debugOverlayDrag && (pointerId == null || this._debugOverlayDrag.pointerId === pointerId) ? this._debugOverlayDrag : null;
  const resizeState = this._debugOverlayResize && (pointerId == null || this._debugOverlayResize.pointerId === pointerId) ? this._debugOverlayResize : null;
  const state = resizeState || dragState;
  if (!state) return;

  this._debugOverlayInteractionCommitting = true;
  try {
    const next = this._clampDebugOverlayRect(this._debugOverlayRect || state.rect || null);
    this._debugOverlayRect = next;
    this._saveDebugOverlayRect();
    this._cleanupDebugOverlayPointerState(pointerId, { flush: false, release: true });
    this._syncDebugOverlayElementRect(next);
    this._flushDeferredDebugOverlayRender();
  } finally {
    this._debugOverlayInteractionCommitting = false;
  }
}

_bindDebugOverlayInteractions() {
  const { overlay, handle, resizeHandle } = this._getDebugOverlayElements();
  if (!overlay || !handle || !resizeHandle) return;

  this._applyDebugOverlayRectToElement(overlay);
  this._ensureDebugOverlayWindowHandlers();

  if (handle.__hikDebugOverlayBound !== true) {
    handle.__hikDebugOverlayBound = true;
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      const target = event.target;
      if (target?.closest?.('button, input, select, textarea, a, [data-debug-global-action], [data-debug-entry-action], [data-debug-filter], [data-debug-select]')) return;
      event.preventDefault();
      event.stopPropagation();
      this._cleanupDebugOverlayPointerState(null, { flush: false, release: true });
      const current = this.querySelector('.hik-debug-terminal-window');
      if (!current) return;
      const startRect = this._clampDebugOverlayRect(this._debugOverlayRect);
      this._debugOverlayRect = startRect;
      this._debugOverlayDrag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        rect: startRect,
        active: false,
      };
      current.classList.remove('is-resizing');
      current.classList.remove('is-moving');
      this._applyDebugOverlayRectToElement(current, startRect);
      try { handle.setPointerCapture(event.pointerId); } catch (err) {}
    });
    handle.addEventListener('lostpointercapture', (event) => this._commitDebugOverlayInteraction(event?.pointerId ?? null));
  }

  if (resizeHandle.__hikDebugOverlayBound !== true) {
    resizeHandle.__hikDebugOverlayBound = true;
    resizeHandle.addEventListener('pointerdown', (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      this._cleanupDebugOverlayPointerState(null, { flush: false, release: true });
      const current = this.querySelector('.hik-debug-terminal-window');
      if (!current) return;
      const startRect = this._clampDebugOverlayRect(this._debugOverlayRect);
      this._debugOverlayRect = startRect;
      this._debugOverlayResize = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        rect: startRect,
      };
      current.classList.remove('is-moving');
      current.classList.add('is-resizing');
      this._applyDebugOverlayRectToElement(current, startRect);
      try { resizeHandle.setPointerCapture(event.pointerId); } catch (err) {}
    });
    resizeHandle.addEventListener('lostpointercapture', (event) => this._commitDebugOverlayInteraction(event?.pointerId ?? null));
    resizeHandle.addEventListener('dblclick', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
  }
}

  _trackDebugCameras(cameras) {
    if (!this._isDebugPanelActive()) {
      this._debugViewState = null;
      this._debugCameraCount = null;
      return;
    }
    const previous = this._debugCameraCount;
    const current = cameras.length;
    this._debugCameraCount = current;
    if (previous == null || previous === current) return;
    // Inventory changes describe the whole card, including when no camera
    // remains selected. Preserve the transition for inspection after recovery.
    this._pushDebug("state", current < previous ? "warn" : "info", "camera_count_changed",
      `Available cameras changed from ${previous} to ${current}`,
      { previous, current, snapshot:{ available_cameras:current } }, "frontend", "");
  }

  _pushDebug(category = "general", level = "info", event = "event", message = "", details = {}, source = "frontend", camera = this.selectedCamera?.channel) {
    if (!this._isDebugPanelActive()) return null;
    const entry = {
      idx: ++this._debugSeq,
      time: new Date().toISOString(),
      category: String(category || "general").toLowerCase(),
      level: String(level || "info").toLowerCase().replace(/^warning$/, "warn"),
      source: String(source || "frontend").toLowerCase(),
      event: String(event || "event"),
      message: this._sanitizeDebugValue(message || event || "Event"),
      camera: camera != null ? String(camera) : "",
      details: this._sanitizeDebugObject({
        ...(details || {}),
        snapshot: (details && details.snapshot) ? details.snapshot : this._buildDebugSnapshot(this._lastCameraAttrs || null),
      }),
    };
    const maxEntries = Number(this.config?.debug?.max_entries ?? 150) || 150;
    this._debugEntries = [...(this._debugEntries || []), entry].slice(-maxEntries);
    return entry;
  }

  async _subscribeDebug(recorder) {
    const connection = this._hass.connection;
    const subscription = { connection, recorder };
    this._debugSubscription = subscription;
    try {
      const registration = connection.subscribeMessage(event => {
        if (this._debugSubscription !== subscription || !event || typeof event !== "object") return;
        if (event.entry_id && event.entry_id !== recorder) return;
        this._syncBackendDebugEntries([event]);
        this._queueRender();
      }, { type: "ha_hikvision_bridge/subscribe_debug", entry_id: recorder });
      const registered = unsubscribe => {
        if (this._debugSubscription === subscription) {
          subscription.unsubscribe = unsubscribe;
          subscription.status = "ready";
          this._queueRender();
        }
        else if (typeof unsubscribe === "function") return this._unsubscribeDebug(unsubscribe);
      };
      if (typeof registration === "function") registered(registration);
      else await registration.then(registered);
    } catch {
      if (this._debugSubscription !== subscription) return;
      subscription.status = "failed";
      // Keep this attempt until close or reconnect so a denial cannot cause
      // a subscribe loop on every state update.
      this._pushDebug("backend", "error", "debug_unavailable",
        "Recorder diagnostics unavailable. Check administrator access and reconnect.", {}, "frontend");
      this._queueRender();
    }
  }

_buildBackendDebugEntries(debugEntries = []) {
  if (!Array.isArray(debugEntries)) return [];
  return debugEntries.map((entry, index) => {
    const responseStatus = Number(entry?.response?.status || 0);
    const legacyLevel = responseStatus >= 400 || entry?.ok === false || entry?.reason || entry?.error ? "error" : "info";
    const cameraId = entry?.camera_id || entry?.camera || "";
    const classification = String(
      entry?.classification
      || entry?.response?.classification
      || entry?.context?.classification
      || entry?.details?.classification
      || ""
    ).trim().toLowerCase();
    return {
      idx: entry?.id || `backend-${index}-${entry?.requested_time || entry?.search_start || entry?.ts || index}`,
      time: entry?.ts || entry?.time || entry?.requested_time || entry?.search_start || new Date().toISOString(),
      category: String(entry?.category || "backend").toLowerCase(),
      level: String(entry?.level || legacyLevel).toLowerCase().replace(/^warning$/, "warn"),
      source: "backend",
      event: entry?.event || "backend_event",
      message: this._sanitizeDebugValue(entry?.message || entry?.reason || entry?.error || `Backend event${responseStatus ? ` HTTP ${responseStatus}` : ""}`),
      camera: cameraId ? String(cameraId) : "",
      classification,
      details: this._sanitizeDebugObject({
        entry_id: entry?.entry_id,
        classification,
        context: entry?.context,
        trace_id: entry?.trace_id || entry?.context?.trace_id,
        track_id: entry?.track_id,
        requested_time: entry?.requested_time,
        search_start: entry?.search_start,
        search_end: entry?.search_end,
        match_count: entry?.match_count,
        request: entry?.request,
        response: entry?.response,
        ok: entry?.ok,
        reason: entry?.reason,
        error: entry?.error,
        selected_match: entry?.selected_match,
      }),
    };
  });
}

_syncBackendDebugEntries(debugEntries = []) {
  if (!Array.isArray(debugEntries) || !debugEntries.length) return;
  const normalized = this._buildBackendDebugEntries(debugEntries);
  const signature = JSON.stringify(normalized.map((entry) => [entry.idx, entry.time, entry.message, entry.details?.response?.status || "", entry.details?.requested_time || ""]));
  if (signature === this._backendDebugAttributeSignature) return;
  this._backendDebugAttributeSignature = signature;
  const frontend = (this._debugEntries || []).filter((entry) => entry.source !== "backend");
  const existingBackend = (this._debugEntries || []).filter((entry) => entry.source === "backend");
  const mergedBackend = new Map();
  [...existingBackend, ...normalized].forEach((entry, index) => {
    mergedBackend.set(this._debugEntryKey(entry, `backend-${index}`), entry);
  });
  const merged = [...frontend, ...mergedBackend.values()].sort((left, right) => {
    const leftTime = Date.parse(left?.time || "") || 0;
    const rightTime = Date.parse(right?.time || "") || 0;
    return leftTime - rightTime;
  });
  const maxEntries = Number(this.config?.debug?.max_entries ?? 150) || 150;
  this._debugEntries = merged.slice(-maxEntries);
}



_toggleDebugFilter(kind, value) {
    const current = new Set(this._debugFilters?.[kind] || ["all"]);
    const normalized = String(value || "all").toLowerCase();
    if (normalized === "all") {
      this._debugFilters = { ...(this._debugFilters || {}), [kind]: ["all"] };
      this.render();
      return;
    }
    current.delete("all");
    if (current.has(normalized)) current.delete(normalized);
    else current.add(normalized);
    this._debugFilters = { ...(this._debugFilters || {}), [kind]: current.size ? Array.from(current) : ["all"] };
    this.render();
  }

  _getFilteredDebugEntries() {
    const categoryFilters = new Set(this._debugFilters?.categories || ["all"]);
    const levelFilters = new Set(this._debugFilters?.levels || ["all"]);
    const query = String(this._debugSearchQuery || "").trim().toLowerCase();
    return (this._debugEntries || []).filter((entry) => {
      const categoryMatch = categoryFilters.has("all") || categoryFilters.has(String(entry?.category || "").toLowerCase());
      const levelMatch = levelFilters.has("all") || levelFilters.has(String(entry?.level || "").toLowerCase());
      if (!categoryMatch || !levelMatch) return false;
      if (!query) return true;
      const haystack = [
        entry?.time,
        entry?.source,
        entry?.category,
        entry?.level,
        entry?.event,
        entry?.message,
        entry?.camera,
        entry?.details?.trace_id,
        (() => {
          try { return JSON.stringify(this._sanitizeDebugObject(entry?.details || {})); }
          catch (err) { return ""; }
        })(),
      ].join(" ").toLowerCase();
      return haystack.includes(query);
    }).slice().reverse();
  }

  _debugEntryKey(entry = {}, fallback = "") {
    return String(entry?.id || entry?.idx || entry?.details?.trace_id || `${entry?.time || ""}|${entry?.source || ""}|${entry?.category || ""}|${entry?.event || ""}|${entry?.message || ""}|${entry?.camera || ""}` || fallback);
  }

  formatDebugEntryText(entry) {
    if (!entry) return "";
    const lines = [
      "=== Hikvision Debug Event ===",
      `Time: ${entry.time || ""}`,
      `Source: ${entry.source || ""}`,
      `Category: ${entry.category || ""}`,
      `Level: ${entry.level || ""}`,
      `Event: ${entry.event || ""}`,
      `Message: ${entry.message || ""}`,
      `Trace: ${entry?.details?.trace_id || ""}`,
      `Camera: ${entry.camera || ""}`,
      "",
      "--- Details ---",
      JSON.stringify(this._sanitizeDebugObject(entry.details || {}), null, 2),
      "",
    ];
    return lines.join("\n");
  }

  copyDebugText(text) {
    const value = String(text || "");
    if (!value) return;
    const fallbackCopy = () => {
      try {
        const textarea = document.createElement("textarea");
        textarea.value = value;
        textarea.setAttribute("readonly", "readonly");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        textarea.style.pointerEvents = "none";
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        textarea.setSelectionRange(0, textarea.value.length);
        document.execCommand("copy");
        textarea.remove();
      } catch (err) {
        console.error("Failed to copy debug text", err);
      }
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(value).catch(() => fallbackCopy());
      return;
    }
    fallbackCopy();
  }

  downloadDebugText(text, prefix = "hikvision-debug", extension = "txt") {
    const value = String(text || "");
    if (!value) return;
    const blob = new Blob([value], { type: extension==="csv" ? "text/csv;charset=utf-8" : "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const a = document.createElement("a");
    a.href = url;
    a.download = `${prefix}-${stamp}.${extension}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  _getPanelOpenState(key, defaultOpen = true) {
    if (!key) return defaultOpen;
    return Object.prototype.hasOwnProperty.call(this._panelOpenState || {}, key)
      ? this._panelOpenState[key] === true
      : defaultOpen;
  }

  _setPanelOpenState(key, open) {
    if (!key) return;
    this._panelOpenState = { ...(this._panelOpenState || {}), [key]: open === true };
  }

  _slugifyPanelKey(value) {
    return String(value || "section")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "section";
  }

  _makePanelsExpandable() {
    const getDirectChild = (panel, className) => Array.from(panel?.children || []).find((node) => node.classList?.contains(className)) || null;
    const wrapPanel = (panel, options = {}) => {
      if (!panel) return;
      if (panel.querySelector(':scope > details[data-expandable-key]')) return;

      const key = options.key || this._slugifyPanelKey(options.title || options.icon || 'section');
      const title = String(options.title || 'Section');
      const icon = String(options.icon || 'mdi:chevron-down');
      const defaultOpen = options.defaultOpen !== false;
      const note = String(options.note || '').trim();
      const headerClass = options.headerClass || '';
      const headerNode = headerClass ? getDirectChild(panel, headerClass) : null;

      if (headerNode) {
        try { headerNode.remove(); } catch (err) {}
      }

      const details = document.createElement('details');
      details.className = 'hik-expandable-details';
      details.dataset.expandableKey = key;
      if (this._getPanelOpenState(key, defaultOpen)) details.open = true;

      const summary = document.createElement('summary');
      summary.className = 'hik-debug-summary hik-expandable-summary';

      const titleWrap = document.createElement('span');
      titleWrap.className = 'hik-sub';
      titleWrap.style.margin = '0';

      const iconEl = document.createElement('ha-icon');
      iconEl.setAttribute('icon', icon);
      titleWrap.appendChild(iconEl);
      const titleText = document.createElement('span');
      titleText.textContent = title;
      titleWrap.appendChild(titleText);
      summary.appendChild(titleWrap);

      if (note) {
        const noteSpan = document.createElement('span');
        noteSpan.className = 'hik-mini-note';
        noteSpan.textContent = note;
        summary.appendChild(noteSpan);
      }

      const body = document.createElement('div');
      body.className = 'hik-expandable-body';
      while (panel.firstChild) body.appendChild(panel.firstChild);
      details.appendChild(summary);
      details.appendChild(body);
      panel.appendChild(details);
      panel.classList.add('hik-expandable-panel');
    };

    wrapPanel(this.querySelector('.hik-controls-block'), {
      key: 'controls',
      title: 'Controls',
      icon: 'mdi:gamepad-round-up',
      headerClass: 'hik-controls-head',
      note: this._controlsVisible ? 'PTZ, zoom, focus, presets' : 'Use Show controls to expand'
    });

    const audioPanel = this.querySelector('.hik-audio-panel');
    wrapPanel(audioPanel, {
      key: 'audio-console',
      title: 'Audio Console',
      icon: 'mdi:volume-source',
      headerClass: 'hik-audio-head',
      note: audioPanel ? Array.from(audioPanel.querySelectorAll('.hik-audio-head .hik-pill')).slice(0, 2).map((node) => node.textContent.trim()).filter(Boolean).join(' · ') : ''
    });

    const playbackPanel = this.querySelector('.hik-playback-panel');
    wrapPanel(playbackPanel, {
      key: 'playback',
      title: 'Playback',
      icon: 'mdi:play-box-multiple-outline',
      headerClass: 'hik-sub',
      note: playbackPanel?.querySelector('#hik-playback-time')?.value || ''
    });

    const positionPanel = this.querySelector('.hik-position-card');
    wrapPanel(positionPanel, {
      key: 'position-tracker',
      title: 'Position Tracker',
      icon: 'mdi:crosshairs-question',
      headerClass: 'hik-position-head',
      note: positionPanel?.querySelector('.hik-position-head .hik-pill')?.textContent?.trim() || ''
    });

    this.querySelectorAll('.hik-info-grid > .hik-panel.hik-info-card:not(.hik-debug-dashboard)').forEach((panel) => {
      const titleNode = getDirectChild(panel, 'hik-sub');
      const title = titleNode?.textContent?.trim() || 'Info';
      const icon = titleNode?.querySelector('ha-icon')?.getAttribute('icon') || 'mdi:information-outline';
      wrapPanel(panel, {
        key: `info-${this._slugifyPanelKey(title)}`,
        title,
        icon,
        headerClass: 'hik-sub'
      });
    });
  }


  _renderDebugSnapshot(camAttrs, globalRefs) {
    const snap = this._buildDebugSnapshot(camAttrs);
    const refs = this.selectedCamera ? this.refsForChannel(this.selectedCamera) : {};
    const online = this._connectivity(camAttrs, refs.online ? this.getEntity(refs.online) : null);
    const connection = this.alarmState(globalRefs.alarmStream);
    const alarms = connection === "on" ? this.getEntity(globalRefs.alarmStream)?.attributes : null;
    const mode = String(camAttrs.stream_mode || snap.stream_mode || "auto").toLowerCase();
    const transport = mode === "webrtc" ? "WebRTC" : this._sanitizeDebugValue(mode).toUpperCase();
    const metric = (icon, label, value, note, tone = "", noteTone = "") => `
      <div class="hd-metric">
        <span><ha-icon icon="mdi:${icon}"></ha-icon>${this.escapeHtml(label)}</span>
        <strong class="${tone}">${this.escapeHtml(value)}</strong>
        <small class="${noteTone}">${this.escapeHtml(note)}</small>
      </div>`;
    return `<div class="hd-stats">
      ${metric("cctv", "Channel " + (snap.channel || "—"), snap.selected_camera || "Unnamed",
        online == null ? "Connectivity unknown" : snap.online ? "Online" : "Offline", "",
        online == null ? "hd-warn" : snap.online ? "hd-ok" : "hd-error")}
      ${metric("play-network-outline", "Video", transport,
        [snap.playback_active ? "Recording playback" : "Playback idle", camAttrs.stream_id && "Stream " + camAttrs.stream_id].filter(Boolean).join(" · "))}
      ${metric("axis-arrow", "PTZ", snap.returning_home ? "Returning home" : snap.ptz_supported ? "Ready" : "Unavailable",
        "Speed " + snap.speed + " · " + snap.ptz_duration + " ms")}
      ${metric("bell-outline", "Alarm stream", connection === "on" ? "Connected" : connection === "off" ? "Disconnected" : "Unknown",
        Number.isInteger(alarms?.alarm_messages_received) && Number.isInteger(alarms?.alarm_events_applied)
          ? Number.isInteger(alarms.alarm_heartbeats)
            ? `${alarms.alarm_heartbeats} heartbeats · ${alarms.alarm_events_applied} applied · ${alarms.alarm_events_ignored ?? 0} ignored`
            : `${alarms.alarm_messages_received} received · ${alarms.alarm_events_applied} applied`
          : "No message counts",
        connection === "off" ? "hd-warn" : connection === "on" ? "hd-ok" : "")}
    </div>
    <details class="hd-extra" data-expandable-key="debug-details" ${this._getPanelOpenState("debug-details", false) ? "open" : ""}>
      <summary>More details</summary>
      <div>Speaker ${snap.speaker_enabled ? "on" : "off"} · Lens ${this.escapeHtml(String(snap.lens_duration))} ms · WebRTC PTZ overlay ${snap.webrtc_overlay_active ? "active" : "inactive"} · Card ${this.escapeHtml(snap.card_version)}</div>
      ${alarms?.alarm_last_heartbeat ? `<div>Last heartbeat · ${this.escapeHtml(this.formatDateTimeLocal(alarms.alarm_last_heartbeat).replace("T"," "))}</div>` : ""}
      <div>Bridge events require administrator access and debug logging in the integration options. Close this panel when finished to reduce browser load.</div>
    </details>`;
  }

  _getLatestTraceIdForCategory(category = "") {
    const key = String(category || "").toLowerCase();
    const entry = (this._debugEntries || []).slice().reverse().find((item) => (!key || item.category === key) && item?.details?.trace_id);
    return entry?.details?.trace_id || "";
  }

  _captureDebugViewState() {
    if (!this._isDebugPanelActive() || this._debugFollowLatest) return;
    const feed = this.querySelector(".hd-feed");
    if (!feed) return;
    // Keep the same event under the reader when newer rows arrive above it.
    const top = feed.getBoundingClientRect().top;
    const row = Array.from(feed.querySelectorAll(".hd-item")).find(el => el.getBoundingClientRect().bottom > top);
    this._debugViewState = {
      key: row?.dataset.key,
      offset: row ? row.getBoundingClientRect().top - top : 0,
      scrollTop: feed.scrollTop,
      selected: feed.querySelector(".hd-detail")?.parentElement.dataset.key,
      detailTop: feed.querySelector("pre")?.scrollTop || 0,
    };
  }

  _restoreDebugViewState() {
    const feed = this.querySelector(".hd-feed");
    if (!feed || this._debugFollowLatest) return;
    const view = this._debugViewState || {};
    const row = Array.from(feed.querySelectorAll(".hd-item")).find(el => el.dataset.key === view.key);
    feed.scrollTop = row ? row.getBoundingClientRect().top - feed.getBoundingClientRect().top - view.offset : view.scrollTop || 0;
    const detail = feed.querySelector("pre");
    if (detail && view.selected === this._debugSelectedKey) detail.scrollTop = view.detailTop || 0;
  }

  _setDebugFollow(follow) {
    this._debugFollowLatest = follow;
    const button = this.querySelector("[data-debug-follow-toggle]");
    if (button) {
      button.setAttribute("aria-pressed", String(follow));
      button.textContent = follow ? "Following latest" : "Follow latest";
    }
    const feed = this.querySelector(".hd-feed");
    if (follow && feed) feed.scrollTop = 0;
  }

  _debugRowKey(entry) {
    return entry.source + ":" + this._debugEntryKey(entry);
  }

  _renderDebugEvent(entry, label) {
    const key = this._debugRowKey(entry);
    const selected = key === this._debugSelectedKey;
    const esc = value => this.escapeHtml(String(value ?? ""));
    const date = new Date(entry.time);
    const clock = Number.isFinite(date.getTime()) ? date.toTimeString().slice(0,8) : "—";
    const level = entry.level === "error" ? "hd-error" : entry.level === "warn" ? "hd-warn" : "";
    return `<div class="hd-item" data-key="${esc(key)}">
      <button type="button" class="hd-event" data-debug-select="${esc(key)}" aria-expanded="${selected}">
        <time title="${esc(entry.time)}">${clock}</time>
        <strong class="hd-level ${level}">${esc(entry.level)}</strong>
        <span class="hd-category">${esc(label(entry.category))}</span>
        <span class="hd-message"><b>${esc(entry.event)}</b>${entry.event !== entry.message ? `<span>${esc(entry.message)}</span>` : ""}</span>
        <span class="hd-origin">${entry.camera ? "CH " + esc(entry.camera) + " · " : ""}${entry.source === "backend" ? "Bridge" : "Card"}</span>
        <ha-icon icon="mdi:chevron-${selected ? "up" : "down"}"></ha-icon>
      </button>
      ${selected ? `<div class="hd-detail">
        <div class="hd-tools"><span>${esc(entry.time)}${entry.classification ? " · " + esc(entry.classification) : ""}</span>
          <button type="button" data-debug-entry-action="copy">Copy event</button>
          <button type="button" data-debug-entry-action="download">Download event</button>
        </div>
        <pre tabindex="0">${esc(JSON.stringify(this._sanitizeDebugObject(entry.details || {}), null, 2))}</pre>
      </div>` : ""}
    </div>`;
  }

  renderDebugDashboard(camAttrs = {}, globalRefs = this.findGlobalEntities()) {
    if (!this._isDebugPanelActive()) return "";
    this._lastCameraAttrs = camAttrs;
    this._syncBackendDebugEntries(camAttrs.playback_debug || []);
    const entries = this._getFilteredDebugEntries();
    const all = this._debugEntries;
    // Do not paginate a selected event out of view as newer entries arrive.
    const selected = this._debugSelectedKey && !this._debugFollowLatest
      ? entries.findIndex(entry => this._debugRowKey(entry) === this._debugSelectedKey) : -1;
    const visible = entries.slice(0, Math.max(this._debugLimit || 80, selected + 1));
    const categories = new Set(["audio","playback","video","backend","controls","ptz","webrtc","service","state","render"]);
    const counts = {levels:new Map(), categories:new Map()};
    for (const {category, level} of all) {
      categories.add(category);
      counts.categories.set(category, (counts.categories.get(category) || 0) + 1);
      counts.levels.set(level, (counts.levels.get(level) || 0) + 1);
    }
    const label = value => value === "ptz" ? "PTZ" : value === "webrtc" ? "WebRTC" :
      value === "warn" ? "Warnings" : value === "error" ? "Errors" : value.charAt(0).toUpperCase() + value.slice(1);
    const filters = (kind, values) => ["all", ...values].map(value => {
      const count = value === "all" ? all.length : counts[kind].get(value) || 0;
      const selected = this._debugFilters[kind].includes(value);
      const tone = count && value === "error" ? "hd-error" : count && value === "warn" ? "hd-warn" : "";
      return `<button type="button" data-debug-filter="${kind}" data-debug-value="${this.escapeHtml(value)}" aria-pressed="${selected}">
        ${this.escapeHtml(label(value))}<b class="${tone}">${count}</b></button>`;
    }).join("");
    const chosen = this._debugFilters.categories.filter(value => value !== "all");
    const filtered = chosen.length || !this._debugFilters.levels.includes("all") || this._debugSearchQuery?.trim();
    const status = this._debugSubscription?.status;
    const bridge = status === "ready" ? "Bridge subscribed" : status === "failed" ? "Bridge unavailable" :
      this._debugSubscription ? "Connecting to bridge" : "Card only";
    const hasTrace = this._getLatestTraceIdForCategory("ptz") || this._getLatestTraceIdForCategory("webrtc");
    const action = (key, icon, title, enabled = true) => `<button type="button" data-debug-global-action="${key}" ${enabled ? "" : "disabled"}>
      <ha-icon icon="mdi:${icon}"></ha-icon>${title}</button>`;
    return `<section class="hd-panel" aria-label="Debug dashboard">
      <div class="hd-head">
        <ha-icon icon="mdi:bug-outline"></ha-icon><strong>Debug dashboard</strong>
        <span class="hd-status ${status === "failed" ? "hd-warn" : status === "ready" ? "hd-ok" : ""}">${bridge}</span>
        <button type="button" data-debug-global-action="close" aria-label="Close debug dashboard"><ha-icon icon="mdi:close"></ha-icon></button>
      </div>
      ${this._renderDebugSnapshot(camAttrs, globalRefs)}
      <div class="hd-log">
        <div class="hd-tools">
          <strong>Event log</strong><span class="hd-count">${visible.length < entries.length ? visible.length + " of " : ""}${entries.length}${filtered ? " matching" : entries.length === 1 ? " event" : " events"}</span>
          <label class="hd-search"><ha-icon icon="mdi:magnify"></ha-icon>
            <input type="search" id="hc-debug-search" data-debug-search aria-label="Search debug events" placeholder="Search events or traces" value="${this.escapeHtml(this._debugSearchQuery || "")}">
          </label>
          <button type="button" data-debug-follow-toggle aria-pressed="${this._debugFollowLatest}">${this._debugFollowLatest ? "Following latest" : "Follow latest"}</button>
        </div>
        <div class="hd-tools hd-filters${chosen.length ? " hd-filtered" : ""}">
          <div role="group" aria-label="Severity">${filters("levels", ["error","warn","info","debug"])}</div>
          <button type="button" data-debug-global-action="categories" aria-expanded="${!!this._debugCategoriesOpen}">
            <ha-icon icon="mdi:filter-variant"></ha-icon>${chosen.length ? this.escapeHtml(chosen.map(label).join(", ")) : "Categories"}
          </button>
          ${filtered ? action("reset","filter-remove-outline","Reset filters") : ""}
        </div>
        ${this._debugCategoriesOpen ? `<div class="hd-tools hd-categories" role="group" aria-label="Event categories">${filters("categories", categories)}</div>` : ""}
        <div class="hd-feed" role="region" aria-label="Debug events, newest first" tabindex="0">
          ${visible.length ? visible.map(entry => this._renderDebugEvent(entry, label)).join("") : `
            <div class="hd-empty"><ha-icon icon="mdi:${filtered ? "magnify" : "pulse"}"></ha-icon>
              <strong>${filtered ? "No matching events" : "Waiting for events"}</strong>
              <span>${filtered ? "Try a different search or reset the filters." : "Use a camera control while this panel is open. New events will appear here first."}</span>
            </div>`}
          ${visible.length < entries.length ? action("more", "chevron-down", "Show older events") : ""}
        </div>
        <div class="hd-tools hd-footer">
          ${action("copy-all","content-copy","Copy matches", entries.length)}
          ${action("download-all","download-outline","Download matches", entries.length)}
          ${action("copy-last-ptz-trace","timeline-outline","Copy last PTZ trace", hasTrace)}
          ${action("clear","trash-can-outline","Clear card events", all.some(entry => entry.source !== "backend"))}
        </div>
      </div>
    </section>`;
  }

  renderDebugOverlay(camAttrs = {}) {
    return "";
  }



  _setAudioDebugStatus(patch = {}) {
    this._audioDebugStatus = { ...(this._audioDebugStatus || {}), ...patch };
  }

  _pushAudioDebug(event, details = {}) {
    const entry = {
      idx: ++this._audioDebugSeq,
      time: new Date().toISOString(),
      event: String(event || 'event'),
      details: details || {},
    };
    this._audioDebugLog = [...(this._audioDebugLog || []), entry].slice(-60);
    if (details?.error) this._setAudioDebugStatus({ last_error: String(details.error) });
    if (!this._isDebugPanelActive()) return;
    // The media player probes on every render, including renders caused by
    // filtering this log. Record changes without flooding the shared buffer.
    if (event === "media_sync_probe" || event === "speaker_sync") {
      const signature = JSON.stringify([this._selectedKey, this.selectedCamera?.channel, details]);
      this._debugAudioStates ??= {};
      if (this._debugAudioStates[event] === signature) return;
      this._debugAudioStates[event] = signature;
    }
    const level = this._debugEventLevelFromData(event, details);
    this._pushDebug("audio", level, event, String(event || "Audio event").replace(/_/g, " "), details, "frontend");
  }

  shouldShowAudioDebug() {
    return this.config.show_audio_debug === true;
  }

  formatAudioDebugText(entry) {
    if (!entry) return '';
    const details = entry.details || {};
    const lines = [
      '=== Hikvision Audio Debug ===',
      `Time: ${entry.time || ''}`,
      `Event: ${entry.event || ''}`,
      '',
      '--- Details ---',
      JSON.stringify(details, null, 2),
      '',
    ];
    return lines.join("\n");
  }

  renderAudioDebug() {
    if (!this.shouldShowAudioDebug()) return '';
    const status = this._audioDebugStatus || {};
    const entries = (this._audioDebugLog || []).slice().reverse();
    return `
      <div class="hik-panel hik-info-card hik-audio-debug-panel">
        <div class="hik-sub"><ha-icon icon="mdi:bug-outline"></ha-icon>Audio Debug</div>
        <div class="hik-status-row">
          <span class="hik-pill neutral"><ha-icon icon="mdi:gesture-tap-button"></ha-icon>Requested ${this.escapeHtml(String(!!status.requested))}</span>
          <span class="hik-pill ${status.active ? 'good' : 'neutral'}"><ha-icon icon="mdi:microphone${status.active ? '' : '-off'}"></ha-icon>Active ${this.escapeHtml(String(!!status.active))}</span>
          <span class="hik-pill neutral"><ha-icon icon="mdi:web"></ha-icon>WS ${this.escapeHtml(status.ws || 'idle')}</span>
          <span class="hik-pill neutral"><ha-icon icon="mdi:access-point-network"></ha-icon>ICE ${this.escapeHtml(status.ice || 'idle')}</span>
          <span class="hik-pill neutral"><ha-icon icon="mdi:lan-connect"></ha-icon>PC ${this.escapeHtml(status.pc || 'idle')}</span>
          <span class="hik-pill neutral"><ha-icon icon="mdi:source-branch"></ha-icon>Signal ${this.escapeHtml(status.signaling || 'stable')}</span>
        </div>
        <div class="hik-mini-note">Home Assistant camera audio · receive only</div>
        ${status.last_error ? `<div class="hik-mini-note" style="color:var(--error-color);">Last error: ${this.escapeHtml(status.last_error)}</div>` : ''}
        ${entries.length ? entries.slice(0,8).map((entry, index) => {
          const debugText = this.formatAudioDebugText(entry);
          return `
          <div class="hik-debug-block">
            <div class="hik-status-row">
              <span class="hik-pill ${/fail|error|close/i.test(entry.event) ? 'warn' : 'neutral'}"><ha-icon icon="mdi:timeline-clock-outline"></ha-icon>${this.escapeHtml(entry.event)}</span>
              <span class="hik-pill neutral"><ha-icon icon="mdi:clock-outline"></ha-icon>${this.escapeHtml(entry.time)}</span>
            </div>
            <div class="hik-debug-actions">
              <button class="hik-debug-btn" data-debug-index="${index}" data-debug-action="copy">Copy</button>
              <button class="hik-debug-btn" data-debug-index="${index}" data-debug-action="download">Download</button>
            </div>
            <textarea class="hik-debug-textarea" readonly>${this.escapeHtml(debugText)}</textarea>
          </div>`;
        }).join('') : '<div class="hik-empty-note">No audio debug events yet</div>'}
      </div>`;
  }

  _stopTalkbackDirect() {
    const tx = this._voice;
    this._voice = null;
    this._talkRequested = this._talkLatched = false;
    this._detachTalkReleaseListeners();
    if (tx) {
      window.clearTimeout(tx.timeout);
      window.removeEventListener("blur", tx.blur);
      document.removeEventListener("visibilitychange", tx.visibility);
      if (tx.node) {
        tx.node.port.onmessage = null;
        tx.node.disconnect();
      }
      tx.source?.disconnect();
      tx.context?.close().catch(() => {});
      if (tx.opened) tx.send("stop").catch(() => {});
    }
    this._pushAudioDebug("talk_stop", {
      hadWs: !!this._talkWs,
      hadPc: !!this._talkPc,
      hadStream: !!this._talkStream,
      active: !!this._talkActive,
    });
    this._setAudioDebugStatus({ requested: false, active: false, ws: "idle", pc: "idle", ice: "idle", signaling: "stable" });
    try {
      if (this._talkWs) {
        this._talkWs.close();
        this._talkWs = null;
      }
    } catch (err) {}
    try {
      if (this._talkPc) {
        this._talkPc.close();
        this._talkPc = null;
      }
    } catch (err) {}
    if (this._talkStream) {
      this._talkStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (err) {}
      });
      this._talkStream = null;
    }
    this._teardownTalkAudioGraph();
    this._talkActive = false;
  }

  _detachTalkReleaseListeners() {
    if (typeof this._talkReleaseCleanup === "function") {
      try { this._talkReleaseCleanup(); } catch (err) {}
    }
    this._talkReleaseCleanup = null;
    this._talkHoldActive = false;
  }

  _attachTalkReleaseListeners(surface, start) {
    this._detachTalkReleaseListeners();
    const pointerId = start?.pointerId;
    const key = start?.key;
    const touch = start?.changedTouches?.[0]?.identifier;
    const events = [];
    const options = {capture:true};
    const listen = (target, type, fn) => {
      if (!target?.addEventListener) return;
      target.addEventListener(type, fn, options);
      events.push([target, type, fn]);
    };
    // Only the gesture that started this hold can release it. In particular,
    // Chrome can emit compatibility mouse events after a touch or pen input.
    const finish = (ev) => {
      if (pointerId != null && ev.pointerId !== pointerId) return;
      if (key && ev.key !== key) return;
      if (touch != null && !Array.from(ev.changedTouches || []).some(t => t.identifier === touch)) return;
      if (ev.type === "lostpointercapture" && ev.target !== surface) return;
      this._handleTalkButtonUp(ev);
    };
    // The voice session owns window blur and visibility. Capturing blur here
    // would also end a hold whenever a focused dashboard control is replaced.
    if (key) {
      listen(window, "keyup", finish);
    } else if (pointerId != null) {
      listen(window, "pointerup", finish);
      listen(window, "pointercancel", finish);
      listen(surface, "lostpointercapture", finish);
      try { surface?.setPointerCapture?.(pointerId); } catch { /* window listeners still apply */ }
    } else if (touch != null) {
      listen(window, "touchend", finish);
      listen(window, "touchcancel", finish);
    } else {
      listen(window, "mouseup", finish);
      listen(start?.currentTarget, "mouseleave", finish);
    }

    this._talkReleaseCleanup = () => {
      for (const [target, type, fn] of events) target.removeEventListener(type, fn, options);
      if (pointerId != null) {
        try { surface?.releasePointerCapture?.(pointerId); } catch { /* already released */ }
      }
    };
  }

  getCardSize() {
    if (this._isMiniCardMode()) return 6;
    return this._controlsVisible ? 11 : 9;
  }

  static getStubConfig() {
    return {
      type: "custom:ha-hikvision-bridge-card",
      title: "ha-hikvision-bridge-card",
      auto_discover: true,
      stream_mode: "auto",
      stream_channel: "auto",
      controls_mode: "always",
      card_mode: "full",
      mini_camera_cycle_seconds: 60,
      speed: 50,
      ptz_duration: 150,
      ptz_repeat_delay: 0,
      show_camera_info: true,
      show_stream_info: true,
      show_dvr_info: true,
      show_storage_info: true,
      show_alarm_dashboard: true,
      show_stream_mode_info: true,
      show_controls: true,
      show_playback_panel: true,
      playback_presets: [1, 5, 10, 30, 60, 300, 600, 3600],
    };
  }

  static getConfigElement() {
    return document.createElement("ha-hikvision-bridge-card-editor");
  }

  escapeHtml(value) {
    return String(value ?? "-")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  normalizeColor(value, fallback = "var(--primary-color)") {
    const raw = String(value || "").trim();
    if (!raw) return fallback;
    const hex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
    if (hex.test(raw)) return raw;
    if (raw.startsWith("var(")) return raw;
    return fallback;
  }

  getEntity(entityId) {
    return this._hass?.states?.[entityId] || null;
  }

  // Home Assistant appends the Info sensor's label to the camera name.
  // Keep configured aliases and the underlying entity names untouched.
  _cameraLabel(value, fallback) {
    const label = String(value || "").trim().replace(/\s+info$/i, "");
    return this._normalizeName(label, fallback);
  }

  _normalizeName(value, fallback) {
    const raw = String(value || fallback || "").trim();
    if (!raw) return fallback || "Camera";
    const words = raw.split(/\s+/);
    const half = Math.floor(words.length / 2);
    if (words.length >= 2 && words.length % 2 === 0) {
      const first = words.slice(0, half).join(" ").toLowerCase();
      const second = words.slice(half).join(" ").toLowerCase();
      if (first === second) return words.slice(0, half).join(" ");
    }
    return raw;
  }

  _entryForEntity(entityId) {
    const state = this._hass?.states?.[entityId];
    return state?.attributes?.entry_id || this._hass?.entities?.[entityId]?.config_entry_id || "";
  }

  _cameraKey(cam) {
    return encodeURIComponent(JSON.stringify([cam.entry_id || "", String(cam.channel),
      cam.camera_entity || "", cam.identity_revision || cam.camera_serial || ""]));
  }

  _cameraForState(channel) {
    if (channel && typeof channel === "object") return channel;
    const selected = this.selectedCamera;
    if (channel == null || String(selected?.channel) === String(channel)) return selected;
    const matches = this.cameras.filter(cam => String(cam.channel) === String(channel));
    return matches.length === 1 ? matches[0] : null;
  }

  _channelTarget(cam) {
    const id = this._entryForEntity(cam.camera_entity);
    const entry = cam.entry_id || id;
    const channel = String(cam.channel);
    const current = this._hass?.states?.[cam.camera_entity]?.attributes;
    if (!entry || id !== entry || String(current?.channel) !== channel ||
        (cam.identity_revision && current?.identity_revision !== cam.identity_revision)) {
      throw new Error("Select a camera with a verified recorder entry_id");
    }
    return { channel, entry_id: entry };
  }

  findEntityForChannel(channel, kind, cam) {
    const states = this._hass?.states || {};
    const wanted = String(channel);

    const exactMatchers = {
      camera: (entityId) => entityId.startsWith("camera.") && entityId.endsWith(`_camera_${wanted}`),
      info: (entityId) => entityId.startsWith("sensor.") && entityId.endsWith(`_camera_${wanted}_info`),
      stream: (entityId) => entityId.startsWith("sensor.") && entityId.endsWith(`_camera_${wanted}_stream`),
      online: (entityId) => entityId.startsWith("binary_sensor.") && entityId.endsWith(`_camera_${wanted}_online`),
      ptz_supported: (entityId) => entityId.startsWith("binary_sensor.") && entityId.endsWith(`_camera_${wanted}_ptz_supported`),
      motion: (entityId) => entityId.startsWith("binary_sensor.") && entityId.endsWith(`_camera_${wanted}_motion_alarm`),
      video_loss: (entityId) => entityId.startsWith("binary_sensor.") && entityId.endsWith(`_camera_${wanted}_video_loss_alarm`),
      intrusion: (entityId) => entityId.startsWith("binary_sensor.") && entityId.endsWith(`_camera_${wanted}_intrusion_alarm`),
      line_crossing: (entityId) => entityId.startsWith("binary_sensor.") && entityId.endsWith(`_camera_${wanted}_line_crossing_alarm`),
      tamper: (entityId) => entityId.startsWith("binary_sensor.") && entityId.endsWith(`_camera_${wanted}_tamper_alarm`),
      audio_enabled: (entityId) => entityId.startsWith("binary_sensor.") && (entityId.endsWith(`_camera_${wanted}_audio_enabled`) || entityId.endsWith(`_camera_${wanted}_enabled`)),
      audio_classifier_enabled: (entityId) => entityId.startsWith("binary_sensor.") && (entityId.endsWith(`_camera_${wanted}_audio_classifier_enabled`) || entityId.endsWith(`_camera_${wanted}_classifier_enabled`)),
      audio_gunshot: (entityId) => entityId.startsWith("binary_sensor.") && (entityId.endsWith(`_camera_${wanted}_audio_gunshot_detected`) || entityId.endsWith(`_camera_${wanted}_gunshot_detected`)),
      audio_level: (entityId) => entityId.startsWith("sensor.") && entityId.endsWith(`_camera_${wanted}_audio_level`),
      audio_peak: (entityId) => entityId.startsWith("sensor.") && entityId.endsWith(`_camera_${wanted}_audio_peak`),
      audio_classifier_label: (entityId) => entityId.startsWith("sensor.") && entityId.endsWith(`_camera_${wanted}_classifier_label`),
      audio_classifier_confidence: (entityId) => entityId.startsWith("sensor.") && entityId.endsWith(`_camera_${wanted}_classifier_confidence`),
      audio_classifier_threshold: (entityId) => entityId.startsWith("sensor.") && entityId.endsWith(`_camera_${wanted}_classifier_threshold`),
      audio_last_event: (entityId) => entityId.startsWith("sensor.") && entityId.endsWith(`_camera_${wanted}_audio_last_event`),
      audio_stream_status: (entityId) => entityId.startsWith("sensor.") && (entityId.endsWith(`_camera_${wanted}_audio_stream_status`) || entityId.endsWith(`_camera_${wanted}_native_stream_status`)),
      audio_last_gunshot: (entityId) => entityId.startsWith("sensor.") && (entityId.endsWith(`_camera_${wanted}_audio_last_gunshot`) || entityId.endsWith(`_camera_${wanted}_last_gunshot_ts`)),
    };

    const matcher = exactMatchers[kind];
    if (!matcher && kind !== "motion_today" && kind !== "sentinel_today") return null;

    const candidates = this._renderPass ? this._renderPass.channels.get(wanted) || [] : Object.entries(states);
    let entries = candidates.filter(([entityId, stateObj]) => {
      const attrs = stateObj?.attributes || {};
      if (String(attrs.channel) !== wanted) return false;
      if (kind === "camera" && cam?.camera_entity) return entityId === cam.camera_entity;
      return !cam?.entry_id || this._entryForEntity(entityId) === cam.entry_id;
    });
    if (kind === "motion_today" || kind === "sentinel_today") {
      const matches = entries.filter(([id,item]) => id.startsWith("sensor.") && item.attributes?.bridge_role === kind);
      return matches.length === 1 ? matches[0][0] : null;
    }
    if (kind === "audio_stream_status" || kind === "audio_level" || kind === "audio_peak") {
      const role = kind === "audio_stream_status" ? "audio_native_stream_status" : kind;
      const matches = entries.filter(([id, item]) => id.startsWith("sensor.") && item.attributes?.bridge_role === role);
      if (matches.length) return matches.length === 1 ? matches[0][0] : null;
      entries = entries.filter(([id,item]) => id.startsWith("sensor.") && !item.attributes?.bridge_role);
    }
    // A video classifier has the same suffix. Require an explicit media role
    // or an unambiguous audio-specific name on earlier backend versions.
    if (kind.startsWith("audio_classifier_") && kind !== "audio_classifier_enabled") {
      const sensors = entries.filter(([id]) => id.startsWith("sensor."));
      const byRole = sensors.filter(([, item]) => item.attributes?.bridge_role === kind);
      const label = kind.replaceAll("_", " ");
      const matches = byRole.length ? byRole : sensors.filter(([id, item]) => {
        if (item.attributes?.bridge_role) return false;
        return [id, item.attributes?.friendly_name].some(name =>
          String(name || "").toLowerCase().replace(/[_-]+/g, " ").endsWith(label));
      });
      return matches.length === 1 ? matches[0][0] : null;
    }

    const alarmKind = ["motion", "video_loss", "intrusion", "line_crossing", "tamper"].includes(kind);
    if (alarmKind) {
      // Never reuse an explicitly identified sensor for a different signal.
      const sensors = entries.filter(([id]) => id.startsWith("binary_sensor."));
      const alarms = sensors.filter(([, item]) => item.attributes?.alarm_key === `${kind}_${wanted}`);
      if (alarms.length) return alarms.length === 1 ? alarms[0][0] : null;
      entries = sensors.filter(([, item]) => !item.attributes?.alarm_key && !item.attributes?.bridge_role);
      const exact = entries.filter(([id]) => matcher(id));
      if (exact.length) return exact.length === 1 ? exact[0][0] : null;
    } else {
      for (const [entityId] of entries) {
        if (matcher(entityId)) return entityId;
      }
    }

    const textOf = (entityId, stateObj) => {
      const attrs = stateObj?.attributes || {};
      return [
        entityId,
        attrs.friendly_name,
        attrs.name,
        attrs.icon,
      ].filter(Boolean).join(" ").toLowerCase();
    };

    const choose = (predicate, score = null) => {
      const matches = entries.filter(([entityId, stateObj]) => predicate(entityId, stateObj));
      if (!matches.length || (alarmKind && matches.length !== 1)) return null;
      if (typeof score !== "function") return matches[0][0];
      matches.sort((a, b) => score(b[0], b[1]) - score(a[0], a[1]));
      return matches[0][0];
    };

    if (kind === "camera") {
      return choose((entityId, stateObj) => {
        const attrs = stateObj?.attributes || {};
        return entityId.startsWith("camera.") && attrs.card_visible !== false;
      });
    }

    if (kind === "info") {
      return choose((entityId, stateObj) => {
        if (!entityId.startsWith("sensor.")) return false;
        const attrs = stateObj?.attributes || {};
        const text = textOf(entityId, stateObj);
        if (text.includes("audio")) return false;
        return entityId.endsWith("_info")
          || text.endsWith(" info")
          || "ptz_control_method" in attrs
          || "ptz_capability_mode" in attrs
          || "serial_number" in attrs
          || "manage_port" in attrs
          || "ip_address" in attrs
          || "ip" in attrs;
      }, (entityId, stateObj) => {
        const attrs = stateObj?.attributes || {};
        let total = 0;
        if (entityId.endsWith("_info")) total += 10;
        if ("ptz_control_method" in attrs) total += 5;
        if ("serial_number" in attrs) total += 4;
        if ("manage_port" in attrs) total += 3;
        if ("ip_address" in attrs || "ip" in attrs) total += 2;
        return total;
      });
    }

    if (kind === "stream") {
      return choose((entityId, stateObj) => {
        if (!entityId.startsWith("sensor.")) return false;
        const attrs = stateObj?.attributes || {};
        const text = textOf(entityId, stateObj);
        if (text.includes("audio stream")) return false;
        if (entityId.endsWith("_audio_stream_status") || entityId.endsWith("_native_stream_status")) return false;
        return entityId.endsWith("_stream")
          || text.endsWith(" stream")
          || "stream_id" in attrs
          || "stream_profile" in attrs;
      }, (entityId, stateObj) => {
        const attrs = stateObj?.attributes || {};
        let total = 0;
        if (entityId.endsWith("_stream")) total += 10;
        if ("stream_id" in attrs) total += 4;
        if ("stream_profile" in attrs) total += 3;
        return total;
      });
    }

    const friendlyMatchers = {
      online: [" online"],
      ptz_supported: ["ptz supported"],
      motion: ["motion alarm"],
      video_loss: ["video loss alarm"],
      intrusion: ["intrusion alarm"],
      line_crossing: ["line crossing alarm"],
      tamper: ["tamper alarm"],
      audio_enabled: ["audio enabled"],
      audio_classifier_enabled: ["audio classifier enabled"],
      audio_gunshot: ["gunshot detected", "audio gunshot detected"],
      audio_level: ["audio level"],
      audio_peak: ["audio peak"],
      audio_last_event: ["audio last event"],
      audio_stream_status: ["audio stream status", "native stream status"],
      audio_last_gunshot: ["last gunshot"],
    };

    const tokens = friendlyMatchers[kind] || [];
    return choose((entityId, stateObj) => {
      const text = textOf(entityId, stateObj);
      return tokens.some((token) => text.includes(token));
    });
  }

  findGlobalEntities() {
    const selected = this.selectedCamera;
    const states = Object.fromEntries((this._renderPass?.entries ?? Object.entries(this._hass?.states || {}))
      .filter(([entityId]) => !selected?.entry_id || this._entryForEntity(entityId) === selected.entry_id));
    const result = { dvr: null, storage: null, alarmStream: null, diskFull: null, diskError: null, alarmInputs: [] };

    const selectedCameraEntityId = selected?.camera_entity || null;
    const selectedInfoEntityId = selected ? this.findEntityForChannel(selected.channel, "info", selected) : null;
    const hintedIds = [selectedCameraEntityId, selectedInfoEntityId].filter(Boolean);
    const hintPrefixes = Array.from(new Set(hintedIds.map((entityId) => {
      const match = String(entityId).match(/^(?:camera|sensor|binary_sensor)\.([^.]+)_camera_\d+_.+$/);
      return match ? match[1] : null;
    }).filter(Boolean)));

    const chooseBestByExactSuffix = (suffix) => {
      const sensorIds = Object.keys(states).filter((entityId) => entityId.startsWith("sensor."));
      for (const prefix of hintPrefixes) {
        const hinted = sensorIds.find((entityId) => entityId === `sensor.${prefix}${suffix}`);
        if (hinted) return hinted;
      }
      return sensorIds.find((entityId) => entityId.endsWith(suffix)) || null;
    };

    result.dvr = chooseBestByExactSuffix("_nvr_system_info");
    result.storage = chooseBestByExactSuffix("_nvr_storage_info");

    const scoreEntity = (entityId, stateObj) => {
      if (!entityId.startsWith("sensor.")) return { dvrScore: -Infinity, storageScore: -Infinity };
      const attrs = stateObj.attributes || {};
      const text = `${entityId} ${(attrs.friendly_name || "")} ${Object.keys(attrs).join(" ")}`.toLowerCase();
      let dvrScore = 0;
      let storageScore = 0;
      if (/(dvr|nvr|hikvision|recorder|system)/.test(text)) dvrScore += 2;
      if (entityId.includes("_nvr_system_info")) dvrScore += 20;
      if (entityId.includes("_nvr_storage_info")) storageScore += 20;
      if (/(model|firmware|serial|device_name|device model|vendor)/.test(text)) dvrScore += 3;
      if (/(storage|disk|hdd|capacity|free space|used space|health|raid)/.test(text)) storageScore += 3;
      if (attrs.disk_mode !== undefined) {
        dvrScore += 3;
        storageScore += 2;
      }
      if (attrs.total_capacity_mb !== undefined || attrs.storage_total !== undefined || Array.isArray(attrs.hdds)) storageScore += 6;
      if (hintPrefixes.length && hintPrefixes.some((prefix) => entityId.startsWith(`sensor.${prefix}`))) {
        dvrScore += 8;
        storageScore += 8;
      }
      return { dvrScore, storageScore };
    };

    if (!result.dvr || !result.storage) {
      let bestDvr = { id: result.dvr, score: result.dvr ? Infinity : -Infinity };
      let bestStorage = { id: result.storage, score: result.storage ? Infinity : -Infinity };
      Object.entries(states).forEach(([entityId, stateObj]) => {
        const { dvrScore, storageScore } = scoreEntity(entityId, stateObj);
        if (!result.dvr && dvrScore > bestDvr.score) bestDvr = { id: entityId, score: dvrScore };
        if (!result.storage && storageScore > bestStorage.score) bestStorage = { id: entityId, score: storageScore };
      });
      if (!result.dvr) result.dvr = Number.isFinite(bestDvr.score) && bestDvr.score > 1 ? bestDvr.id : null;
      if (!result.storage) result.storage = Number.isFinite(bestStorage.score) && bestStorage.score > 1 ? bestStorage.id : null;
    }

    const recorderSensors = Object.entries(states).filter(([id, item]) =>
      id.startsWith("binary_sensor.") && item.attributes?.channel == null);
    const matches = (role, suffix) => {
      const identified = recorderSensors.filter(([, item]) => item.attributes?.bridge_role === role);
      if (identified.length && role !== "alarm_input") return identified;
      return identified.concat(recorderSensors.filter(([id, item]) => !item.attributes?.bridge_role && suffix.test(id)));
    };
    const unique = sensors => sensors.length === 1 ? sensors[0][0] : null;
    result.alarmStream = unique(matches("alarm_stream", /_alarm_stream_connected$/));
    result.diskFull = unique(matches("disk_full", /_disk_full_alarm$/));
    result.diskError = unique(matches("disk_error", /_disk_error_alarm$/));
    const inputs = new Map();
    const stream = states[result.alarmStream]?.attributes || {};
    result.inputsIncomplete = stream.alarm_inventory_available !== true || !Array.isArray(stream.alarm_input_ids);
    for (const [id, item] of matches("alarm_input", /_alarm_input_\d+$/)) {
      const port = String(item.attributes?.input_id ?? id.match(/_alarm_input_(\d+)$/)?.[1] ?? id);
      const previous = inputs.get(port);
      if (previous) {
        result.inputsIncomplete = true;
        // Never hide a positive observation behind an alias or a stale entity.
        if (item.state !== "on") continue;
      }
      inputs.set(port, id);
    }
    const expected = Array.isArray(stream.alarm_input_ids) ? [...new Set(stream.alarm_input_ids.map(String))] : [];
    result.missingInputs = expected.filter(port => !inputs.has(port));
    if (result.missingInputs.length) result.inputsIncomplete = true;
    result.inputPorts = [...inputs.keys()];
    result.alarmInputs = [...inputs.values()];
    return result;
  }

  _cameraAvailable(entity) {
    const attrs = entity?.attributes;
    return !!attrs && !attrs.restored && !["unavailable", "unknown"].includes(entity.state)
      && !["channel_zero","fullscreen_main"].includes(attrs.bridge_role) && attrs.online !== false && attrs.identity_uncertain !== true && attrs.card_visible !== false;
  }

  discoverCameras() {
    if (!this._hass?.states) return [];
    const states = this._hass.states;
    const configured = this.config.cameras || [];
    const cameras = [];

    (this._renderPass?.cameraEntries ?? Object.entries(states)).forEach(([entityId, stateObj]) => {
      if (!entityId.startsWith("camera.")) return;
      const attrs = stateObj.attributes || {};
      const channel = attrs.channel;
      if (channel === undefined || channel === null || channel === "") return;
      const ch = String(channel);
      if (!this._cameraAvailable(stateObj)) return;

      const platform = this._hass.entities?.[entityId]?.platform;
      if (platform && platform !== "ha_hikvision_bridge") return;
      const entry_id = this._entryForEntity(entityId);
      if (!entry_id) return;
      if (this.config.entry_id && this.config.entry_id !== entry_id) return;
      const infoEntityId = this.findEntityForChannel(ch, "info", { entry_id });
      const infoEntity = infoEntityId ? this.getEntity(infoEntityId) : null;
      const manual = configured.find(item => item.camera_entity === entityId)
        || configured.find(item => !item.camera_entity && String(item.channel) === ch && (!item.entry_id || item.entry_id === entry_id));
      const friendly = attrs.friendly_name || stateObj.attributes?.friendly_name || `Camera ${ch}`;
      const infoName = infoEntity?.attributes?.friendly_name || infoEntity?.attributes?.name || null;
      const stateName = (infoEntity?.state && !["streaming", "idle", "unknown", "unavailable"].includes(String(infoEntity.state).toLowerCase()))
        ? infoEntity.state
        : null;
      const name = manual?.name ? this._normalizeName(manual.name, `Camera ${ch}`)
        : this._cameraLabel(infoName || friendly || stateName, `Camera ${ch}`);

      cameras.push({
        channel: ch,
        entry_id,
        name,
        camera_entity: entityId,
        identity_revision: attrs.identity_revision,
        camera_serial: infoEntity?.attributes?.serial_number,
        presets: manual?.presets || [],
      });
    });

    return cameras.sort((a, b) => a.channel - b.channel
      || a.entry_id.localeCompare(b.entry_id)
      || a.camera_entity.localeCompare(b.camera_entity));
  }

  get cameras() {
    // Commands also resolve the selected camera outside render. Index once
    // per lookup so each camera does not scan the entire HA state collection.
    if (!this._renderPass) return this._withStateIndex(() => this._resolveCameras());
    return this._renderPass.cameras ??= this._resolveCameras();
  }

  _resolveCameras() {
    if (this.config.auto_discover !== false) {
      const auto = this.discoverCameras();
      if (auto.length) return auto;
    }
    return (this.config.cameras || []).map(item => {
      if (item.entry_id && this.config.entry_id && item.entry_id !== this.config.entry_id) return null;
      const entry = item.entry_id || this.config.entry_id;
      const matches = (this._renderPass?.cameraEntries ?? Object.entries(this._hass?.states || {})).filter(([id, state]) =>
        id.startsWith("camera.") && (!item.camera_entity || id === item.camera_entity)
        && (!entry || this._entryForEntity(id) === entry)
        && (item.channel == null || String(state.attributes?.channel) === String(item.channel)));
      if (matches.length !== 1) return null;
      const [camera_entity, state] = matches[0];
      if (!this._cameraAvailable(state)) return null;
      const channel = state.attributes?.channel;
      if (channel == null) return null;
      const entry_id = this._entryForEntity(camera_entity);
      if (!entry_id) return null;
      const info = this.findEntityForChannel(channel, "info", { entry_id });
      return { ...item, channel: String(channel), camera_entity, entry_id,
        identity_revision: state.attributes.identity_revision,
        camera_serial: this.getEntity(info)?.attributes?.serial_number };
    }).filter(Boolean);
  }

  // The numeric index is only for presentation. Discovery can reorder or
  // temporarily remove cameras between any two Home Assistant updates.
  get selected() {
    return this._selectedIndex;
  }

  set selected(index) {
    if (this._voice) this._endVoice(this._voice);
    this._cancelRefocus();
    this._selectedIndex = index;
    const cam = this.cameras[index];
    this._selectedKey = cam ? this._cameraKey(cam) : null;
  }

  get selectedCamera() {
    const cams = this.cameras;
    if (!cams.length) return null;
    if (!this._selectedKey) {
      const first = cams[this._selectedIndex] || cams[0];
      this._selectedKey = this._cameraKey(first);
    }
    const index = cams.findIndex(cam => this._cameraKey(cam) === this._selectedKey);
    if (index < 0) return null;
    this._selectedIndex = index;
    return cams[index];
  }

  // Unavailable entries are informational only. Keep them out of every
  // command, player, auto-cycle and grid selection path.
  _unavailableCameras() {
    const result = [];
    for (const [id, state] of this._renderPass?.cameraEntries ?? Object.entries(this._hass?.states || {})) {
      if (!id.startsWith("camera.") || ["channel_zero","fullscreen_main"].includes(state.attributes?.bridge_role) || this._cameraAvailable(state)) continue;
      const attrs = state.attributes || {};
      const platform = this._hass.entities?.[id]?.platform;
      const entry = this._entryForEntity(id);
      if (!entry || (this.config.entry_id && entry !== this.config.entry_id)) continue;
      if (platform && platform !== "ha_hikvision_bridge") continue;
      const manual = (this.config.cameras || []).find(item =>
        (!item.entry_id || item.entry_id === entry) && (item.camera_entity === id ||
        (!item.camera_entity && attrs.channel != null && String(item.channel) === String(attrs.channel))));
      if (this.config.auto_discover === false && !manual) continue;
      if (!manual && platform !== "ha_hikvision_bridge" && !(attrs.entry_id && attrs.channel != null)) continue;
      const reason = attrs.restored ? "Not loaded" : attrs.identity_uncertain ? "Check identity" :
        attrs.online === false ? "Offline" : attrs.card_visible === false ? "No stream" : "Unavailable";
      const fallback = id.slice(7).replaceAll("_"," ");
      result.push({ name:manual?.name ? this._normalizeName(manual.name, fallback) : this._cameraLabel(attrs.friendly_name, fallback),
        channel:attrs.channel ?? manual?.channel, camera_entity:id, reason });
    }
    return result.sort((a,b) => Number(a.channel ?? Infinity) - Number(b.channel ?? Infinity));
  }

  _renderCameraPicker(cameras, missing) {
    if (cameras.length + missing.length < 2) return "";
    const escape = value => this.escapeHtml(String(value));
    const total = cameras.length + missing.length;
    const all = [...cameras, ...missing];
    const rows = all.map((cam, i) => {
      const name = String(cam.name || `Camera ${cam.channel}`);
      const channel = cam.channel == null ? "" : String(cam.channel).padStart(2, "0");
      const motion = !cam.reason && this._cameraHasMotion(cam);
      const selected = !cam.reason && i === this.selected;
      const duplicate = all.some(other => other !== cam && other.name === cam.name && other.channel === cam.channel);
      const title = `${channel ? "CH " + channel + " · " : ""}${name}${duplicate ? " · " + cam.camera_entity : ""}`;
      const label = `<span class="hc-number" aria-hidden="true">${escape(channel || "–")}</span>
        <span class="hc-cam-label">${escape(name)}${duplicate ? `<small>${escape(cam.camera_entity)}</small>` : ""}</span>`;
      const badge = motion ? '<ha-icon class="hc-motion-icon" icon="mdi:motion-sensor" aria-hidden="true"></ha-icon>' : "";
      const status = cam.reason || (motion ? "Motion" : selected ? "Selected" : "Available");
      const attrs = `title="${escape(title)}" aria-label="${escape(title + ", " + status)}"`;
      return {
        chip: cam.reason ? "" : `<button class="hc-action" type="button" id="hc-camera-${i}" data-cam="${i}"
          aria-pressed="${selected}" ${attrs}>${label}${badge}</button>`,
        option: `<button class="hc-action hc-option" type="button" data-channel="${escape(channel)}" ${attrs}
          ${cam.reason ? "disabled" : `id="hc-option-${i}" data-cam="${i}" aria-pressed="${selected}"`}>
          ${label}<span class="hc-option-state">${badge}${escape(status)}</span></button>`
      };
    });
    return `<div class="hc-picker">
      <div class="hc-switch">
        <button type="button" class="hc-action hc-browse" id="hc-browse" aria-expanded="${!!this._pickerOpen}"
          aria-label="Browse cameras, ${cameras.length} of ${total} available" title="Browse cameras">
          <ha-icon icon="mdi:format-list-bulleted"></ha-icon><span>${missing.length ? `${cameras.length}/${total}` : `All ${total}`}</span>
        </button>
        ${cameras.length > 1 ? `<div class="hc-cameras" role="group" aria-label="Cameras">${rows.map(r => r.chip).join("")}</div>` :
          `<button type="button" id="hc-show-missing" class="hc-missing">${missing.length} unavailable <ha-icon icon="mdi:chevron-down"></ha-icon></button>`}
      </div>
      <section class="hc-directory" aria-label="Camera list" ${this._pickerOpen ? "" : "hidden"}>
        <div class="hc-row"><label class="hc-find"><ha-icon icon="mdi:magnify"></ha-icon>
          <input type="search" id="hc-find" autocomplete="off" aria-label="Find camera" placeholder="Name or channel" value="${escape(this._pickerQuery || "")}">
        </label>${this._uiButton("hc-close-list","close","Close camera list",{iconOnly:true})}</div>
        <div class="hc-row hc-secondary"><span role="status" id="hc-results"></span>
          ${missing.length ? `<span class="hc-warn">${missing.length} unavailable</span>` : ""}</div>
        <div class="hc-options">${rows.map(r => r.option).join("")}</div>
        ${missing.some(c => c.reason === "Not loaded") ? '<div class="hc-secondary">Home Assistant has saved cameras that did not load. Check Camera errors in Settings → System → Logs.</div>' : ""}
      </section>
    </div>`;
  }

  _bindCameraPicker(scrollTop) {
    const picker = this.querySelector(".hc-picker");
    if (!picker) return;
    const toggle = picker.querySelector("#hc-browse");
    const panel = picker.querySelector(".hc-directory");
    const input = picker.querySelector("#hc-find");
    const list = picker.querySelector(".hc-options");
    const options = Array.from(list.children);
    const filter = () => {
      this._pickerQuery = input.value;
      const query = input.value.trim().toLowerCase();
      const channel = query.match(/^(?:ch\s*)?(\d+)$/)?.[1];
      let count = 0;
      for (const button of options) {
        button.hidden = channel ? button.dataset.channel !== channel.padStart(2, "0") :
          !button.title.toLowerCase().includes(query);
        if (!button.hidden) count++;
      }
      picker.querySelector("#hc-results").textContent = !count ? "No matching cameras" :
        query ? `${count} match${count === 1 ? "" : "es"}` : `${options.filter(b => !b.disabled).length} available`;
    };
    const expand = open => {
      this._pickerOpen = open;
      panel.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (!open) input.value = "";
      filter();
      (open ? input : toggle).focus({preventScroll:true});
    };
    toggle.onclick = () => expand(panel.hidden);
    const warning = picker.querySelector("#hc-show-missing");
    if (warning) warning.onclick = toggle.onclick;
    picker.querySelector("#hc-close-list").onclick = () => expand(false);
    input.oninput = () => { filter(); list.scrollTop = 0; };
    picker.onkeydown = ev => {
      if (ev.key === "Escape" && !panel.hidden) {
        ev.preventDefault();
        ev.stopPropagation();
        expand(false);
      } else if (ev.target === input && !ev.isComposing && ["Enter","ArrowDown"].includes(ev.key)) {
        ev.preventDefault();
        const first = options.find(b => !b.disabled && !b.hidden);
        if (ev.key === "Enter") first?.click();
        else first?.focus();
      }
    };
    filter();
    list.scrollTop = scrollTop;
  }

  _selectKnownCamera(cam, reason = "manual") {
    if (!cam) return;
    const key = this._cameraKey(cam);
    const index = this.cameras.findIndex(item => this._cameraKey(item) === key);
    if (index >= 0) this.selectCamera(index, { reason });
  }

  refsForChannel(target) {
    const cam = this._cameraForState(target);
    if (!cam) return {};
    const channel = cam.channel;
    return {
      info: this.findEntityForChannel(channel, "info", cam),
      stream: this.findEntityForChannel(channel, "stream", cam),
      online: this.findEntityForChannel(channel, "online", cam),
      ptz: this.findEntityForChannel(channel, "ptz_supported", cam),
      motion: this.findEntityForChannel(channel, "motion", cam),
      motionToday: this.findEntityForChannel(channel, "motion_today", cam),
      sentinelToday: this.findEntityForChannel(channel, "sentinel_today", cam),
      videoLoss: this.findEntityForChannel(channel, "video_loss", cam),
      intrusion: this.findEntityForChannel(channel, "intrusion", cam),
      lineCrossing: this.findEntityForChannel(channel, "line_crossing", cam),
      tamper: this.findEntityForChannel(channel, "tamper", cam),
      audioEnabled: this.findEntityForChannel(channel, "audio_enabled", cam),
      audioClassifierEnabled: this.findEntityForChannel(channel, "audio_classifier_enabled", cam),
      audioGunshot: this.findEntityForChannel(channel, "audio_gunshot", cam),
      audioLevel: this.findEntityForChannel(channel, "audio_level", cam),
      audioPeak: this.findEntityForChannel(channel, "audio_peak", cam),
      audioClassifierLabel: this.findEntityForChannel(channel, "audio_classifier_label", cam),
      audioClassifierConfidence: this.findEntityForChannel(channel, "audio_classifier_confidence", cam),
      audioClassifierThreshold: this.findEntityForChannel(channel, "audio_classifier_threshold", cam),
      audioLastEvent: this.findEntityForChannel(channel, "audio_last_event", cam),
      audioStreamStatus: this.findEntityForChannel(channel, "audio_stream_status", cam),
      audioLastGunshot: this.findEntityForChannel(channel, "audio_last_gunshot", cam),
      camera: this.findEntityForChannel(channel, "camera", cam),
    };
  }

  getPTZConfig() {
    const steps = this.config.ptz_steps || {};
    return {
      maxPan: Math.max(1, Number(steps.pan ?? this.config.max_pan_steps ?? 5)),
      maxTilt: Math.max(1, Number(steps.tilt ?? this.config.max_tilt_steps ?? 5)),
      maxZoom: Math.max(1, Number(steps.zoom ?? this.config.max_zoom_steps ?? 5)),
      returnStepDelay: boundedMilliseconds(this.config.return_step_delay, 50, 150),
    };
  }

  getPTZState(channel = null) {
    const cam = this._cameraForState(channel);
    if (!cam) return { pan: 0, tilt: 0, zoom: 0 };
    const key = this._cameraKey(cam);
    if (!this._ptzStateMap[key]) this._ptzStateMap[key] = { pan: 0, tilt: 0, zoom: 0 };
    return this._ptzStateMap[key];
  }

  resetPTZState(channel = null) {
    const cam = this._cameraForState(channel);
    if (!cam) return;
    const key = this._cameraKey(cam);
    this._ptzStateMap[key] = { pan: 0, tilt: 0, zoom: 0 };
    this._movementSettings.delete(key);
  }

  updatePTZState(delta, cam, data) {
    const key = this._cameraKey(cam);
    const state = this.getPTZState(cam);
    const cfg = this.getPTZConfig();
    const settings = this._movementSettings.get(key) || {};
    this._movementSettings.set(key, settings);
    for (const [axis, limit] of [["pan", cfg.maxPan], ["tilt", cfg.maxTilt], ["zoom", cfg.maxZoom]]) {
      if (!delta[axis]) continue;
      const speed = axis === "zoom" ? data.speed : Math.abs(data[axis]);
      const previous = settings[axis];
      const next = state[axis] + delta[axis];
      // A signed count cannot represent mixed pulse lengths or truncated steps.
      if ((previous && (previous.speed !== speed || previous.duration !== data.duration)) ||
          Math.abs(next) > Math.min(limit, 100)) this._positionUnknown.add(key);
      settings[axis] = next ? { speed, duration: data.duration } : null;
      state[axis] = Math.max(-limit, Math.min(limit, next));
    }
  }

  _movementFailed(cam, error, hold) {
    const key = this._cameraKey(cam);
    this._positionUnknown.add(key);
    if (hold && this._ptzHoldToken === hold && this._selectedKey === key) this.stopMove();
    this._pushDebug("ptz", "error", "move_failed", String(error?.message || error), {}, "frontend");
    this.render();
    return false;
  }

  _trackMove(cam, service, data, delta, hold = null) {
    const key = this._cameraKey(cam);
    const pending = this._pendingMoves.get(key) || new Set();
    this._pendingMoves.set(key, pending);
    const move = (async () => {
      try {
        await this._hass.callService("ha_hikvision_bridge", service, { ...this._channelTarget(cam), ...data });
      } catch (error) {
        return this._movementFailed(cam, error, hold);
      }
      if (service === "goto_preset") {
        this.resetPTZState(cam);
        this._positionUnknown.add(key);
      } else {
        this.updatePTZState(delta, cam, data);
      }
      return true;
    })();
    pending.add(move);
    if (this._selectedKey === key) {
      const status = this.querySelector("[data-hc-motion]");
      if (status) status.textContent = "Moving…";
      const setHome = this.querySelector("#hik-set-home");
      if (setHome) setHome.disabled = true;
    }
    return move.finally(() => {
      pending.delete(move);
      if (!pending.size) {
        this._pendingMoves.delete(key);
        if (this._selectedKey === key) this.render();
      }
    });
  }

  async handleReturnHome() {
    const cam = this.selectedCamera;
    if (!cam || !this._hass || !this.canPtz() || this._returningHome) return;
    const key = this._cameraKey(cam);
    this.stopMove();
    this._cancelRefocus();
    this._returningHome = true;
    this.render();

    try {
      const pending = this._pendingMoves.get(key);
      if (pending) await Promise.all(pending);
      if (this._positionUnknown.has(key) || !this.selectedCamera ||
          this._selectedKey !== key || !this.canPtz()) return;
      const state = { ...this.getPTZState(cam) };
      const settings = this._movementSettings.get(key) || {};
      const groups = new Map();
      for (const axis of ["pan", "tilt", "zoom"]) {
        if (!state[axis]) continue;
        const pulse = settings[axis];
        if (!pulse) {
          this._positionUnknown.add(key);
          return;
        }
        const id = JSON.stringify(pulse);
        if (!groups.has(id)) groups.set(id, { ...pulse, state: { pan: 0, tilt: 0, zoom: 0 } });
        groups.get(id).state[axis] = state[axis];
      }
      for (const correction of groups.values()) {
        if (!this.selectedCamera || this._selectedKey !== key || !this.canPtz()) {
          this._positionUnknown.add(key);
          return;
        }
        await this._hass.callService("ha_hikvision_bridge", "ptz_return_to_center", {
          ...this._channelTarget(cam),
          ...(cam.identity_revision ? { identity_revision: cam.identity_revision } : {}),
          ...correction,
          step_delay: this.getPTZConfig().returnStepDelay,
        });
      }
      this.resetPTZState(cam);
    } catch (error) {
      this._movementFailed(cam, error);
    } finally {
      this._returningHome = false;
      this.render();
    }
  }

  handleSetHome() {
    const cam = this.selectedCamera;
    if (!cam || this._refocus || this._returningHome || this._pendingMoves.has(this._cameraKey(cam))) return;
    this._positionUnknown.delete(this._cameraKey(cam));
    this.resetPTZState(cam);
    this.render();
  }

  getDirectionInfo() {
    const state = this.getPTZState();
    const dx = Math.sign(state.pan);
    const dy = Math.sign(state.tilt);
    const map = {
      '0,0': { label: 'Home', icon: 'mdi:crosshairs-gps' },
      '1,0': { label: 'Right', icon: 'mdi:arrow-right-bold' },
      '-1,0': { label: 'Left', icon: 'mdi:arrow-left-bold' },
      '0,1': { label: 'Up', icon: 'mdi:arrow-up-bold' },
      '0,-1': { label: 'Down', icon: 'mdi:arrow-down-bold' },
      '1,1': { label: 'Up-right', icon: 'mdi:arrow-top-right-bold-box-outline' },
      '-1,1': { label: 'Up-left', icon: 'mdi:arrow-top-left-bold-box-outline' },
      '1,-1': { label: 'Down-right', icon: 'mdi:arrow-bottom-right-bold-box-outline' },
      '-1,-1': { label: 'Down-left', icon: 'mdi:arrow-bottom-left-bold-box-outline' },
    };
    return map[`${dx},${dy}`] || map['0,0'];
  }

  renderPTZIndicator() {
    const state = this.getPTZState();
    const cfg = this.getPTZConfig();
    const scale = 1 - (Math.abs(state.zoom) / cfg.maxZoom) * 0.45;
    const direction = this.getDirectionInfo();
    const cellClass = (x, y) => {
      const dx = Math.sign(state.pan);
      const dy = Math.sign(state.tilt);
      if (x === 0 && y === 0) return dx === 0 && dy === 0 ? 'active center' : 'center';
      return x === dx && y === dy ? 'active' : '';
    };
    const zoomFill = Math.max(0, state.zoom);
    const zoomOutFill = Math.max(0, -state.zoom);
    return `
      <div class="hik-position-card">
        <div class="hik-position-head">
          <div class="hik-sub" style="margin:0;"><ha-icon icon="mdi:crosshairs-question"></ha-icon>Position Tracker</div>
          <div class="hik-pill primary"><ha-icon icon="${direction.icon}"></ha-icon>${direction.label}</div>
        </div>
        <div class="hik-position-body">
          <div class="hik-indicator-wrap" style="transform:scale(${scale});">
            <div class="hik-indicator-grid">
              <div class="${cellClass(-1,1)}">↖</div>
              <div class="${cellClass(0,1)}">↑</div>
              <div class="${cellClass(1,1)}">↗</div>
              <div class="${cellClass(-1,0)}">←</div>
              <div class="${cellClass(0,0)}">•</div>
              <div class="${cellClass(1,0)}">→</div>
              <div class="${cellClass(-1,-1)}">↙</div>
              <div class="${cellClass(0,-1)}">↓</div>
              <div class="${cellClass(1,-1)}">↘</div>
            </div>
          </div>
          <div class="hik-position-meta">
            <div><b>Pan</b><span>${state.pan}</span></div>
            <div><b>Tilt</b><span>${state.tilt}</span></div>
            <div><b>Zoom</b><span>${state.zoom}</span></div>
            <div><b>Home return</b><span>${this._returningHome ? 'Running' : 'Ready'}</span></div>
          </div>
        </div>
        <div class="hik-zoom-track-wrap">
          <div class="hik-zoom-track-label"><span>Zoom out</span><span>Home</span><span>Zoom in</span></div>
          <div class="hik-zoom-track">
            <div class="hik-zoom-side out" style="--fill:${zoomOutFill}; --max:${cfg.maxZoom};"></div>
            <div class="hik-zoom-center"></div>
            <div class="hik-zoom-side in" style="--fill:${zoomFill}; --max:${cfg.maxZoom};"></div>
          </div>
        </div>
        <div class="hik-row">
          <button class="hik-btn" id="hik-set-home" ${this._returningHome ? 'disabled' : ''}><ha-icon icon="mdi:home-edit-outline"></ha-icon><span>Set Home</span></button>
          <button class="hik-btn" id="hik-return-home" ${(this._returningHome || this._positionUnknown.has(this._selectedKey) || (!state.pan && !state.tilt && !state.zoom) || !this.canPtz()) ? 'disabled' : ''}><ha-icon icon="mdi:home-arrow-left"></ha-icon><span>${this._returningHome ? 'Returning…' : 'Return Home'}</span></button>
        </div>
      </div>
    `;
  }

  _clearPtzRepeatTimer() {
    if (this._repeatHandle) {
      clearTimeout(this._repeatHandle);
      this._repeatHandle = null;
    }
  }

  _detachPtzReleaseListeners() {
    if (typeof this._ptzReleaseCleanup === "function") {
      try { this._ptzReleaseCleanup(); } catch (err) {}
    }
    this._ptzReleaseCleanup = null;
    this._ptzHoldPointerId = null;
  }

  _resetHeldMoveState() {
    this._clearPtzRepeatTimer();
    this._detachPtzReleaseListeners();
    this._ptzHoldActive = false;
    this._ptzHoldTraceId = "";
    this._ptzHoldToken = null;
    this._ptzHoldSource = "";
  }

  stopMove(context = {}) {
    const hadTimer = !!this._repeatHandle;
    const wasHolding = this._ptzHoldActive === true;
    this._resetHeldMoveState();
    if (context?.trace_id) {
      this._pushTraceDebug(
        "ptz",
        hadTimer || wasHolding ? "info" : "debug",
        hadTimer || wasHolding ? "ptz_hold_stopped" : "ptz_stop_noop",
        hadTimer || wasHolding ? "Stopped repeated momentary PTZ" : "PTZ stop requested with no active repeated movement",
        { ...context, had_timer: hadTimer, holding: wasHolding },
        context?.trace_id || "",
        "frontend",
      );
    }
  }

  getPTZDuration() {
    return boundedMilliseconds(this.config.ptz_duration ?? this.config.repeat_ms, 100, 150);
  }

  getPTZRepeatDelay() {
    return Math.max(0, Number(this.config.ptz_repeat_delay ?? 0));
  }

  _attachPtzReleaseListeners(button, pointerId = null) {
    this._detachPtzReleaseListeners();
    this._ptzHoldPointerId = pointerId;

    const finish = (ev) => {
      if (ev?.type?.startsWith?.("pointer") && this._ptzHoldPointerId != null) {
        if (ev.pointerId != null && ev.pointerId !== this._ptzHoldPointerId) return;
      }
      this._handlePtzButtonUp(ev);
    };

    const blurFinish = () => this._handlePtzButtonUp();
    const visibilityFinish = () => {
      if (document.visibilityState === "hidden") this._handlePtzButtonUp();
    };
    const opts = { capture: true };

    window.addEventListener("pointerup", finish, opts);
    window.addEventListener("pointercancel", finish, opts);
    window.addEventListener("mouseup", finish, opts);
    window.addEventListener("touchend", finish, opts);
    window.addEventListener("touchcancel", finish, opts);
    window.addEventListener("blur", blurFinish, opts);
    document.addEventListener("visibilitychange", visibilityFinish, opts);

    if (button?.setPointerCapture && pointerId != null) {
      try { button.setPointerCapture(pointerId); } catch (err) {}
    }

    this._ptzReleaseCleanup = () => {
      if (button?.releasePointerCapture && pointerId != null) {
        try { button.releasePointerCapture(pointerId); } catch (err) {}
      }
      window.removeEventListener("pointerup", finish, opts);
      window.removeEventListener("pointercancel", finish, opts);
      window.removeEventListener("mouseup", finish, opts);
      window.removeEventListener("touchend", finish, opts);
      window.removeEventListener("touchcancel", finish, opts);
      window.removeEventListener("blur", blurFinish, opts);
      document.removeEventListener("visibilitychange", visibilityFinish, opts);
    };
  }

  async _runHeldPulse(pan, tilt, context) {
    const current = () => this._ptzHoldActive && this._ptzHoldToken === context.hold;
    if (!current()) return;
    const cam = this.selectedCamera;
    if (!cam || this._cameraKey(cam) !== context.key || this._gridMode ||
        this.getEntity(cam.camera_entity)?.attributes?.playback_active) {
      this.stopMove();
      return;
    }
    const started = Date.now();
    const duration = this.getPTZDuration();
    const moved = await this.startMove(pan, tilt, context);
    if (!current()) return;
    if (!moved) {
      this.stopMove();
      return;
    }
    // The backend usually waits out the pulse. Avoid counting this time twice.
    const wait = Math.max(0, duration - (Date.now() - started)) + this.getPTZRepeatDelay();
    this._repeatHandle = window.setTimeout(() => {
      if (!current()) return;
      this._repeatHandle = null;
      this._runHeldPulse(pan, tilt, { ...context, hold_start: false, hold_repeat: true });
    }, wait);
  }

  _handlePtzButtonDown(button, pan, tilt, ev, context = {}) {
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    if (!button || button.disabled) return;
    if (this._returningHome || !this.isOnline() || this._pendingMoves.has(this._selectedKey)) return;

    const traceId = context?.trace_id || this._nextDebugTraceId("ptz");
    const source = context?.source || "panel";
    this._resetHeldMoveState();
    this._ptzHoldActive = true;
    this._ptzHoldTraceId = traceId;
    this._ptzHoldSource = source;
    this._attachPtzReleaseListeners(button, ev?.pointerId ?? null);

    this._pushTraceDebug("ptz", "info", "ptz_hold_started", "Starting repeated momentary PTZ hold", {
      pan: Number(pan || 0),
      tilt: Number(tilt || 0),
      duration: this.getPTZDuration(),
      repeat_delay: this.getPTZRepeatDelay(),
      source,
    }, traceId, "frontend");

    const hold = this._ptzHoldToken = Symbol("hold");
    this._runHeldPulse(pan, tilt, { ...context, key: this._selectedKey, trace_id: traceId, source, hold, hold_start: true });
  }

  _handlePtzButtonUp(ev) {
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    if (!this._ptzHoldActive && !this._repeatHandle) return;
    const traceId = this._ptzHoldTraceId || this._nextDebugTraceId("ptz");
    const source = this._ptzHoldSource || "panel";
    this.stopMove({ trace_id: traceId, source, action: "hold_release" });
  }

  _bindHoldPtzButton(button, pan, tilt, source = "panel") {
    if (!button) return;
    const down = (ev) => this._handlePtzButtonDown(button, pan, tilt, ev, { source });
    const up = (ev) => this._handlePtzButtonUp(ev);
    const suppress = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    };

    if (window.PointerEvent) {
      button.onpointerdown = down;
      button.onpointerup = up;
      button.onpointercancel = up;
      button.onlostpointercapture = up;
    } else {
      button.onmousedown = down;
      button.onmouseup = up;
      button.onmouseleave = up;
      button.ontouchstart = down;
      button.ontouchend = up;
      button.ontouchcancel = up;
    }

    button.onclick = suppress;
    button.oncontextmenu = suppress;
    button.onkeydown = (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.repeat || this._pendingMoves.has(this._selectedKey)) return;
        this.startMove(pan, tilt, { source, trace_id: this._nextDebugTraceId("ptz"), keyboard: true });
      }
    };
    button.style.touchAction = "none";
    button.style.userSelect = "none";
  }

  _resolvePtzAxis(value, speed) {
    const numeric = Number(value || 0);
    if (!Number.isFinite(numeric) || numeric === 0) return 0;
    if (Math.abs(numeric) <= 1) return Math.sign(numeric) * speed;
    return Math.max(-100, Math.min(100, numeric));
  }

  getLensDuration() {
    return boundedMilliseconds(this.config.lens_duration, 60, 180);
  }

  async executeLensPulse(service, direction = 0, options = {}) {
    const cam = this.selectedCamera;
    const traceId = options?.trace_id || this._nextDebugTraceId("lens");
    if (!cam || !this._hass || !this.isOnline() || this._returningHome) {
      this._pushTraceDebug("service", "warn", "lens_pulse_skipped", "Skipped lens pulse", { service, direction: Number(direction || 0), online: this.isOnline(), returning_home: !!this._returningHome }, traceId, "frontend");
      return Promise.resolve(false);
    }
    const requested = Number(options.duration ?? this.getLensDuration());
    if (!Number.isFinite(requested) || ![-1, 1].includes(Number(direction))) return Promise.resolve(false);
    const duration = Math.max(1, Math.min(5000, Math.round(requested)));
    const speed = Number(options.speed ?? (service === "zoom"
      ? Number(this.config.speed || 50)
      : Number(this.config.lens_step || 60)));

    this._pushTraceDebug("service", "info", "lens_pulse_requested", `Calling lens service ${service}`, { service, direction: Number(direction || 0), speed, duration, source: options?.source || "panel" }, traceId, "frontend");
    const data = { direction: Number(direction), speed, duration };
    if (service === "zoom" && options.source !== "refocus") this._cancelRefocus();
    if (service === "zoom") return this._trackMove(cam, service, data, { zoom: data.direction });
    await this._hass.callService("ha_hikvision_bridge", service, { ...this._channelTarget(cam), ...data });


    this._pushTraceDebug("service", "debug", "lens_pulse_dispatched", `Lens service ${service} dispatched`, { service, direction: Number(direction || 0), speed, duration }, traceId, "frontend");
    return Promise.resolve(true);
  }

  _cancelRefocus() {
    const operation = this._refocus;
    this._refocus = null;
    if (operation?.wake) {
      window.clearTimeout(operation.timer);
      operation.wake();
    }
  }

  async handleRefocus() {
    const cam = this.selectedCamera;
    const traceId = this._nextDebugTraceId("lens");
    if (!cam || this._refocus || this._pendingMoves.has(this._selectedKey) || !this._hass || !this.isOnline() || this._returningHome) {
      this._pushTraceDebug("controls", "warn", "refocus_skipped", "Skipped refocus", { online: this.isOnline(), returning_home: !!this._returningHome }, traceId, "frontend");
      return;
    }
    this._pushTraceDebug("controls", "info", "refocus_requested", "Refocus requested", {}, traceId, "frontend");

    const pulse = this.getLensDuration();
    const settle = Math.max(80, Math.min(250, Math.round(pulse * 0.75)));
    const step = Math.max(1, Number(this.config.refocus_step ?? 40));

    const operation = this._refocus = {};
    const options = { duration: pulse, speed: step, trace_id: traceId, source: "refocus" };
    try {
      if (!await this.executeLensPulse("zoom", 1, options) || this._refocus !== operation) return;
      await new Promise(resolve => {
        operation.wake = resolve;
        operation.timer = window.setTimeout(resolve, pulse + settle);
      });
      const selected = this.selectedCamera;
      if (this._refocus !== operation || !selected || this._cameraKey(selected) !== this._cameraKey(cam)) return;
      await this.executeLensPulse("zoom", -1, options);
    } finally {
      if (this._refocus === operation) {
        this._refocus = null;
        this.render();
      }
    }
  }

  startMove(pan, tilt, context = {}) {
    const traceId = context?.trace_id || this._nextDebugTraceId("ptz");
    const cam = this.selectedCamera;
    if (!cam || !this._hass || !this.canPtz() || this._returningHome) {
      this._pushTraceDebug("ptz", "warn", "ptz_move_skipped", "Skipped PTZ move", { pan, tilt, can_ptz: this.canPtz(), returning_home: !!this._returningHome }, traceId, "frontend");
      return;
    }

    const speed = Math.max(1, Math.min(100, Number(this.config.speed || 50)));
    const panValue = this._resolvePtzAxis(pan, speed);
    const tiltValue = this._resolvePtzAxis(tilt, speed);
    const duration = this.getPTZDuration();

    this._pushTraceDebug("ptz", "info", "ptz_move_requested", "Sending PTZ single-click move", { pan: panValue, tilt: tiltValue, speed, duration, source: context?.source || "panel" }, traceId, "frontend");
    this._pushTraceDebug("service", "debug", "ptz_service_requested", "Calling PTZ service", { pan: panValue, tilt: tiltValue, speed, duration, source: context?.source || "panel" }, traceId, "frontend");
    return this._trackMove(cam, "ptz", { pan: panValue, tilt: tiltValue, duration, speed }, {
      pan: Math.sign(panValue), tilt: Math.sign(tiltValue),
    }, context.hold);
  }

  callLens(service, direction = 0, context = {}) {
    const traceId = context?.trace_id || this._nextDebugTraceId("lens");
    this._pushTraceDebug("controls", "info", "lens_control_clicked", `Lens control ${service}`, { service, direction: Number(direction || 0), source: context?.source || "panel" }, traceId, "frontend");
    return this.executeLensPulse(service, direction, { ...context, trace_id: traceId }).catch((error) => {
      this._pushDebug("service", "error", "lens_pulse_failed", String(error?.message || error), { service }, "frontend");
      return false;
    });
  }

  handleCenter() {
    this.handleReturnHome();
    if (this.config.controls_mode === "toggle") {
      this._controlsVisible = true;
    }
  }

  gotoPreset(preset) {
    const cam = this.selectedCamera;
    const traceId = this._nextDebugTraceId("ptz");
    if (!cam || !this._hass || !this.canPtz() || this._returningHome) {
      this._pushTraceDebug("controls", "warn", "preset_skipped", "Skipped goto preset", { preset, can_ptz: this.canPtz() }, traceId, "frontend");
      return;
    }
    this._pushTraceDebug("controls", "info", "preset_requested", "Goto preset requested", { preset }, traceId, "frontend");
    this.stopMove();
    this._cancelRefocus();
    return this._trackMove(cam, "goto_preset", { preset });
  }

  _connectivity(attrs, sensor) {
    if (attrs?.online === false || sensor?.state === "off") return false;
    if (attrs?.online === true || sensor?.state === "on") return true;
    // Legacy cameras with neither field used the camera entity's availability.
    return !sensor && attrs?.online === undefined ? true : null;
  }

  isOnline() {
    const cam = this.selectedCamera;
    if (!cam) return false;
    const refs = this.refsForChannel(cam);
    if (!refs.camera || !cam.entry_id || !this._cameraAvailable(this.getEntity(refs.camera))) return false;
    const onlineEntity = refs.online ? this.getEntity(refs.online) : null;
    return this._connectivity(this.getEntity(refs.camera)?.attributes,onlineEntity) === true;
  }

  canPtz() {
    const cam = this.selectedCamera;
    if (!cam) return false;
    const refs = this.refsForChannel(cam);
    const ptzEntity = refs.ptz ? this.getEntity(refs.ptz) : null;
    if (ptzEntity) return this.isOnline() && ptzEntity.state === "on";
    const cameraEntity = refs.camera ? this.getEntity(refs.camera) : null;
    return this.isOnline() && cameraEntity?.attributes?.ptz_supported === true;
  }


getPlaybackPresets() {
  const source = Array.isArray(this.config.playback_presets) ? this.config.playback_presets : [1, 5, 10, 30, 60, 300, 600, 3600];
  const values = source.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value > 0);
  return Array.from(new Set(values)).sort((a, b) => a - b);
}

getPlaybackState(channel = null) {
  const cam = this._cameraForState(channel);
  if (!cam) return { currentTime: "", paused: false, preset: 1 };
  const key = this._cameraKey(cam);
  if (!this._playbackStateMap[key]) {
    const presets = this.getPlaybackPresets();
    this._playbackStateMap[key] = { currentTime: "", paused: false, preset: presets[0] || 1 };
  }
  return this._playbackStateMap[key];
}

formatDateTimeLocal(value = null) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  const pad = (v) => String(v).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

syncPlaybackState(cameraAttrs = {}) {
  const state = this.getPlaybackState();
  if (!state.currentTime) state.currentTime = this.formatDateTimeLocal();
  const requested = cameraAttrs.playback_requested_time ? this.formatDateTimeLocal(cameraAttrs.playback_requested_time) : "";
  if (requested) {
    // The backend can complete an older seek normally after a different
    // client has won. Keep the last confirmation until this request settles.
    if (state.seekToken) state.seekToken.confirmed = requested;
    if (!state.pendingTime || requested === state.pendingTime || state.seekToken?.settled) {
      state.quickInstant = null;
      state.pendingTime = "";
      state.currentTime = requested;
      state.seekToken = null;
    }
  }
  if (!cameraAttrs.playback_active || state.recordingStart !== cameraAttrs.playback_requested_time) {
    state.paused = false;
    state.pausedAt = null;
    state.recordingStart = cameraAttrs.playback_requested_time;
  }
  return state;
}


formatPlaybackIndicatorState(cameraAttrs = {}, playbackState = null) {
  const state = playbackState || this.getPlaybackState();
  const playbackActive = cameraAttrs.playback_active === true;
  const paused = playbackActive && state?.paused === true;
  return {
    playbackActive,
    live: !playbackActive,
    paused,
    running: playbackActive && !paused,
    statusLabel: !playbackActive ? "Live" : paused ? "Paused" : "Playing",
  };
}

renderPlaybackOverlay(indicator = {}) {
  if (!indicator.playbackActive) return "";
  return `
    <div class="hik-video-overlay-badges">
      <span class="hik-video-badge recording"><span class="hik-rec-dot"></span>Playback</span>
      ${indicator.paused ? `<span class="hik-video-badge paused"><ha-icon icon="mdi:pause"></ha-icon>Paused</span>` : `<span class="hik-video-badge live-state"><ha-icon icon="mdi:play"></ha-icon>Playing</span>`}
    </div>
  `;
}

shouldShowPlaybackDebug(debugEntries = []) {
  return this.config.show_playback_debug === true && Array.isArray(debugEntries) && debugEntries.some((entry) => Number(entry?.response?.status || 0) !== 200 || entry?.ok === false || entry?.reason || entry?.error);
}

formatPlaybackDebugText(entry) {
  if (!entry) return "";

  const parts = [
    "=== Hikvision Playback Debug ===",
    `Reason: ${entry?.reason || entry?.error || `HTTP ${entry?.response?.status || "error"}`}`,
    `Track ID: ${entry?.track_id ?? ""}`,
    `Requested Time: ${entry?.requested_time ?? ""}`,
    `Search Start: ${entry?.search_start ?? ""}`,
    `Search End: ${entry?.search_end ?? ""}`,
    `HTTP Status: ${entry?.response?.status ?? ""}`,
    `Match Count: ${entry?.match_count ?? ""}`,
    "",
    "--- Request Body ---",
    entry?.request?.body || "",
    "",
    "--- Response Body ---",
    entry?.response?.body || "",
    "",
  ];

  return parts.join("\n");
}

copyPlaybackDebug(text) {
  const value = String(text || "");
  if (!value) return;
  navigator.clipboard.writeText(value).catch((err) => {
    console.error("Failed to copy playback debug text", err);
  });
}

downloadPlaybackDebug(text) {
  const value = String(text || "");
  if (!value) return;

  const blob = new Blob([value], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const a = document.createElement("a");
  a.href = url;
  a.download = `hikvision-playback-debug-${stamp}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

handleDebugAction(ev) {
  const button = ev.target.closest("[data-debug-action]");
  if (!button) return false;

  const container = button.closest(".hik-debug-block");
  const textarea = container?.querySelector(".hik-debug-textarea");
  const text = textarea?.value || textarea?.textContent || "";
  const action = button.getAttribute("data-debug-action");

  if (action === "copy") {
    this.copyPlaybackDebug(text);
    textarea?.focus();
    textarea?.select();
    return true;
  }

  if (action === "download") {
    this.downloadPlaybackDebug(text);
    return true;
  }

  return false;
}

renderControlsPanel({ online = false, ptz = false, speed = 50, cameraAlarmBadges = [] } = {}) {
  return "";
}

renderPlaybackDebug(debugEntries = []) {
  if (!this.shouldShowPlaybackDebug(debugEntries)) return "";
  const failing = debugEntries.filter((entry) => Number(entry?.response?.status || 0) !== 200 || entry?.ok === false || entry?.reason || entry?.error).slice(-3).reverse();
  if (!failing.length) return "";
  return `
    <div class="hik-panel hik-info-card hik-playback-debug-panel">
      <div class="hik-sub"><ha-icon icon="mdi:bug-outline"></ha-icon>Playback Debug</div>
      <div class="hik-mini-note">Showing only failed or non-200 playback search attempts.</div>
      ${failing.map((entry, index) => {
        const debugText = this.formatPlaybackDebugText(entry);
        return `
        <div class="hik-debug-block">
          <div class="hik-status-row">
            <span class="hik-pill warn"><ha-icon icon="mdi:alert-circle-outline"></ha-icon>${this.escapeHtml(entry?.reason || entry?.error || `HTTP ${entry?.response?.status || 'error'}`)}</span>
            ${entry?.track_id ? `<span class="hik-pill neutral"><ha-icon icon="mdi:numeric"></ha-icon>Track ${this.escapeHtml(String(entry.track_id))}</span>` : ""}
          </div>
          ${entry?.requested_time ? `<div class="hik-mini-note">Requested ${this.escapeHtml(this.formatDateTimeLocal(entry.requested_time))}</div>` : ""}
          ${entry?.search_start || entry?.search_end ? `<div class="hik-mini-note">Search window ${this.escapeHtml(this.formatDateTimeLocal(entry.search_start || ""))} → ${this.escapeHtml(this.formatDateTimeLocal(entry.search_end || ""))}</div>` : ""}
          ${entry?.response?.status ? `<div class="hik-mini-note">HTTP ${this.escapeHtml(String(entry.response.status))}${entry?.match_count != null ? ` · Matches ${this.escapeHtml(String(entry.match_count))}` : ""}</div>` : ""}
          <div class="hik-debug-actions">
            <button class="hik-debug-btn" data-debug-index="${index}" data-debug-action="copy">Copy</button>
            <button class="hik-debug-btn" data-debug-index="${index}" data-debug-action="download">Download</button>
          </div>
          <textarea class="hik-debug-textarea" readonly>${this.escapeHtml(debugText)}</textarea>
          ${entry?.request?.body ? `<details ${index === 0 ? 'open' : ''}><summary>Request XML</summary><pre class="hik-debug-pre">${this.escapeHtml(entry.request.body)}</pre></details>` : ""}
          ${entry?.response?.body ? `<details><summary>Response body</summary><pre class="hik-debug-pre">${this.escapeHtml(entry.response.body)}</pre></details>` : ""}
        </div>
      `;}).join("")}
    </div>
  `;
}

formatPlaybackPreset(seconds) {
  const value = Number(seconds || 0);
  if (value >= 3600 && value % 3600 === 0) return `${value / 3600}h`;
  if (value >= 60 && value % 60 === 0) return `${value / 60}m`;
  return `${value}s`;
}

async startPlayback(timestamp = null, legacyStep = false) {
  const cam = this.selectedCamera;
  if (!cam || !this._hass) return;
  const refs = this.refsForChannel(cam);
  if (!refs.camera) return;
  const state = this.getPlaybackState(cam);
  const confirmed = this.getEntity(refs.camera)?.attributes?.playback_requested_time;
  const input = timestamp || (state.pendingTime ? state.quickInstant : confirmed) || state.currentTime || this.formatDateTimeLocal();
  state.quickInstant = null;
  const instant = new Date(input);
  if (!Number.isFinite(instant.getTime())) throw new Error("Invalid playback time");
  const requested = this.formatDateTimeLocal(instant);
  // Keep browser-local text in the editor and preserve the instant across time zones.
  const wireTime = legacyStep ? requested : instant.toISOString();
  const token = state.seekToken = { settled: false, confirmed: "", sent:Date.now() };
  state.currentTime = requested;
  state.pendingTime = requested;
  state.paused = false;
  this.render();
  this._pushDebug("playback", "info", "playback_start_requested", "Requested playback start", { requested_time: requested, entity_id: refs.camera }, "frontend");
  try {
    await this._hass.callService("ha_hikvision_bridge", "playback_seek", {
      entity_id: refs.camera,
      timestamp: wireTime,
    });
    if (state.seekToken === token) {
      token.settled = true;
      if (token.confirmed) {
        state.currentTime = token.confirmed;
        state.pendingTime = "";
        state.seekToken = null;
        this.render();
      }
    }
  } catch (error) {
    if (state.seekToken === token) {
      state.pendingTime = "";
      state.seekToken = null;
      this.render();
    }
    this._pushDebug("playback", "error", "playback_start_failed", "Playback start failed", {
      requested_time: requested,
      entity_id: refs.camera,
      error: error?.message || String(error || ""),
    }, "frontend");
    throw error;
  }
}

async stopPlayback() {
  const cam = this.selectedCamera;
  if (!cam || !this._hass) return;
  const refs = this.refsForChannel(cam);
  if (!refs.camera) return;
  const state = this.getPlaybackState(cam);
  state.seekToken = null;
  state.quickInstant = null;
  state.pendingTime = "";
  state.seekInFlight = false;
  state.lastSeekAt = 0;
  state.paused = false;
  this._pushDebug("playback", "warn", "playback_stop_requested", "Requested return to live mode", { entity_id: refs.camera }, "frontend");
  await this._hass.callService("ha_hikvision_bridge", "playback_stop", {
    entity_id: refs.camera,
  });
}

_recordingPosition(state, attrs, video = null) {
  const start = attrs.playback_requested_time || attrs.playback_clip_start_time;
  const base = Date.parse(start);
  if (!attrs.playback_active || !Number.isFinite(base)) return null;
  if (state.paused && state.pausedAt != null) return state.pausedAt;
  video ??= this._findNestedSelector(this.querySelector?.("#hikvision-video-host"), "video");
  if (!video || !Number.isFinite(video.currentTime) || video.readyState < 1) return base;
  // Anchor once per media source. A sliding seekable range moves during playback.
  this._mediaClocks ??= new WeakMap();
  let clock = this._mediaClocks.get(video);
  if (!clock || clock.start !== start || clock.src !== video.currentSrc) {
    const origin = video.seekable?.length ? video.seekable.start(0) :
      video.buffered?.length ? video.buffered.start(0) : 0;
    clock = {start, src:video.currentSrc, origin};
    this._mediaClocks.set(video,clock);
  }
  const pos = base + Math.floor(Math.max(0,video.currentTime - clock.origin)) * 1000;
  const end = Date.parse(attrs.playback_clip_end_time);
  return end > base ? Math.min(pos, Math.max(base,end-1000)) : pos;
}

pausePlayback() {
  const state = this.getPlaybackState();
  const attrs = this.getEntity(this.selectedCamera?.camera_entity)?.attributes || {};
  state.pausedAt = this._recordingPosition(state,attrs);
  state.paused = true;
  this._pushDebug("playback", "warn", "playback_paused_locally", "Playback paused in the UI", { requested_time: state.currentTime || "" }, "frontend");
  this.render();
}

async resumePlayback() {
  const state = this.getPlaybackState();
  const pausedAt = state.pausedAt;
  const confirmed = this.getEntity(this.selectedCamera?.camera_entity)?.attributes?.playback_requested_time;
  const legacy = !!confirmed && !/(?:Z|[+-]\d\d:?\d\d)$/i.test(confirmed);
  this._pushDebug("playback", "info", "playback_resume_requested", "Requested playback resume", { requested_time: state.currentTime || "" }, "frontend");
  try {
    await this.startPlayback(pausedAt == null ? null : new Date(pausedAt).toISOString(),legacy);
  } catch (error) {
    if (state.pausedAt === pausedAt && pausedAt != null) state.paused = true;
    throw error;
  }
}

async seekPlayback(direction = 1) {
  const cam = this.selectedCamera;
  const traceId = this._nextDebugTraceId("playback");
  const state = this.getPlaybackState();
  const now = Date.now();
  const cooldownMs = 1000;

  if (!cam || !this._hass) {
    this._pushTraceDebug("playback", "warn", "playback_seek_skipped", "Playback seek skipped", {
      reason: "missing_camera_or_hass",
      direction: Number(direction || 1),
    }, traceId, "frontend");
    return;
  }

  if (state.seekInFlight) {
    this._pushTraceDebug("playback", "warn", "playback_seek_skipped", "Playback seek skipped", {
      reason: "seek_in_flight",
      direction: Number(direction || 1),
    }, traceId, "frontend");
    return;
  }

  if (now - state.lastSeekAt < cooldownMs) {
    this._pushTraceDebug("playback", "warn", "playback_seek_skipped", "Playback seek skipped", {
      reason: "cooldown",
      direction: Number(direction || 1),
      cooldown_ms: cooldownMs,
    }, traceId, "frontend");
    return;
  }

  const refs = this.refsForChannel(cam);
  const cameraEntity = refs.camera ? this.getEntity(refs.camera) : null;
  const camAttrs = cameraEntity?.attributes || {};
  const playbackActive = camAttrs.playback_active === true;

  const presetSeconds = Number(state.preset || 1);
  const seconds = Number(direction || 1) * presetSeconds;
  const confirmed = camAttrs.playback_requested_time || camAttrs.playback_clip_start_time;
  const position = this._recordingPosition(state,camAttrs);
  const baseValue = position ?? ((state.pendingTime && (state.quickInstant || state.currentTime)) || confirmed || state.currentTime || this.formatDateTimeLocal());
  // Older integrations return a recorder-local wall time with no offset.
  const legacyStep = (position != null || !state.pendingTime) && confirmed && !/(?:Z|[+-]\d\d:?\d\d)$/i.test(confirmed);
  const base = new Date(baseValue);
  if (Number.isNaN(base.getTime())) {
    this._pushTraceDebug("playback", "warn", "playback_seek_skipped", "Playback seek skipped", {
      reason: "invalid_current_time",
      current_time: state.currentTime || "",
    }, traceId, "frontend");
    return;
  }

  base.setTime(base.getTime() + seconds * 1000);
  state.quickInstant = null;
  state.currentTime = this.formatDateTimeLocal(base);
  state.seekToken = null;
  state.pendingTime = state.currentTime;
  state.lastSeekAt = now;
  this.render();

  this._pushTraceDebug("playback", "info", "playback_seek_adjusted", direction < 0 ? "Playback seek moved backward" : "Playback seek moved forward", {
    direction: Number(direction || 1),
    seconds,
    requested_time: state.currentTime,
    playback_active: playbackActive,
    snapshot: this._getDebugCameraSnapshot(),
  }, traceId, "frontend");

  if (state.paused) state.pausedAt = base.getTime();
  if (!playbackActive || state.paused) return;
  // The integration supersedes older seeks itself. A delayed Stop/Start
  // could act on another selection or undo the user's explicit Stop.
  const flight = state.seekInFlight = Symbol("step");
  try {
    await this.startPlayback(base.toISOString(), legacyStep);
  } finally {
    if (state.seekInFlight === flight) state.seekInFlight = false;
  }
}

  selectCamera(index, options = {}) {
    const cameras = this.cameras || [];
    if (!cameras.length) return;
    const nextIndex = Math.max(0, Math.min(Number(index) || 0, cameras.length - 1));
    const nextCamera = cameras[nextIndex] || null;
    const nextKey = nextCamera?.channel != null ? this._cameraKey(nextCamera) : `idx:${nextIndex}`;
    const nextNoMotionSince = this._cameraHasMotion(nextCamera) ? 0 : Date.now();
    this._clearMiniCameraCycleTimer();
    if (this._gridMode && this._zeroPlan?.entity && nextCamera) {
      this._gridMode = false;
      this._cleanupGridVideoCards();
      if (nextKey === this._selectedKey) { this.render(); return; }
    }
    if (this._gridMode && nextCamera) {
      if (this._gridFocusTransitionTimer) clearTimeout(this._gridFocusTransitionTimer);
      this._gridFocusTransitionTimer = null;
      this._gridPendingFocusChannel = null;
      this._gridFocusChannel = nextKey;
      this._gridManualFocusUntil = Date.now() + 45000;
    }
    if (nextKey === this._selectedKey) {
      if (this._gridMode) this.render();
      this._miniCycleSelectedKey = nextKey;
      this._miniNoMotionSince = nextNoMotionSince;
      return;
    }
    this.stopMove();
    this.selected = nextIndex;
    this._miniCycleSelectedKey = nextKey;
    this._miniNoMotionSince = nextNoMotionSince;
    this._videoSignature = null;
    this._pushDebug("video", "info", "camera_selected", "Selected camera changed", { index: nextIndex, channel: nextCamera?.channel, name: nextCamera?.name || "", reason: String(options.reason || "manual") }, "frontend");
    this.render();
  }

  iconButton({ icon, label, cls = "", attrs = "", disabled = false, text = "" }) {
    return `
      <button type="button" class="hik-icon-btn ${cls}" ${attrs} ${disabled ? "disabled" : ""} title="${this.escapeHtml(label)}" aria-label="${this.escapeHtml(label)}">
        <ha-icon icon="${icon}"></ha-icon>
        ${text ? `<span>${this.escapeHtml(text)}</span>` : ""}
      </button>
    `;
  }

  lensControl({ title, icon, minusIcon, plusIcon, pending = true, online = false, serviceMinus = "", servicePlus = "", minusDirection = 0, plusDirection = 0, orientation = "vertical", compact = false, microLabel = "" }) {
    const disabled = !online || pending;
    const pendingText = pending ? '<div class="hik-mini-note">UI ready · backend wiring pending</div>' : "";
    const orientationClass = orientation === "horizontal" ? "horizontal" : "vertical";
    const label = this.escapeHtml(microLabel || title);
    return `
      <div class="hik-lens-card ${compact ? 'compact' : ''} ${orientationClass}">
        <div class="hik-lens-head">
          <div class="hik-lens-icon"><ha-icon icon="${icon}"></ha-icon></div>
          <div>
            <div class="hik-lens-title">${this.escapeHtml(title)}</div>
            <div class="hik-lens-kicker">${label}</div>
            ${pendingText}
          </div>
        </div>
        <div class="hik-lens-actions ${orientationClass}">
          ${this.iconButton({
            icon: minusIcon,
            label: `${title} down`,
            cls: `lens-btn lens-${orientationClass}`,
            attrs: serviceMinus ? `data-service="${serviceMinus}" data-direction="${minusDirection}"` : 'data-pending="true"',
            disabled,
            text: orientation === "horizontal" ? "–" : "−",
          })}
          ${this.iconButton({
            icon: plusIcon,
            label: `${title} up`,
            cls: `lens-btn lens-${orientationClass}`,
            attrs: servicePlus ? `data-service="${servicePlus}" data-direction="${plusDirection}"` : 'data-pending="true"',
            disabled,
            text: "+",
          })}
        </div>
      </div>
    `;
  }

  buildMetaGrid(items) {
    return `
      <div class="hik-meta">
        ${items.map(([label, value, meter]) => `
          <div>
            <b>${this.escapeHtml(label)}</b>
            <span${meter ? ` data-speaker-reading="${this.escapeHtml(meter)}"` : ""}>${this.escapeHtml(value)}</span>
          </div>
        `).join("")}
      </div>
    `;
  }

  pickValue(sourceList, keys, fallback = "-") {
    const list = Array.isArray(sourceList) ? sourceList : [sourceList];
    for (const source of list) {
      if (!source) continue;
      for (const key of keys) {
        const value = source[key];
        if (value !== undefined && value !== null && value !== "") return value;
      }
    }
    return fallback;
  }



alarmState(entityId) {
  const entity = entityId && this.getEntity(entityId);
  if (entity?.attributes?.restored) return "unavailable";
  const value = entity?.state;
  return value === "on" || value === "off" ? value : "unavailable";
}

alarmOn(entityId) {
  return this.alarmState(entityId) === "on";
}

collectCameraAlarmBadges(refs) {
  const badges = [];
  if (this.alarmOn(refs.motion)) badges.push({ icon: "mdi:motion-sensor", label: "Motion", level: "warn" });
  if (this.alarmOn(refs.videoLoss)) badges.push({ icon: "mdi:video-off-outline", label: "Video loss", level: "warn" });
  if (this.alarmOn(refs.intrusion)) badges.push({ icon: "mdi:shield-alert-outline", label: "Intrusion", level: "warn" });
  if (this.alarmOn(refs.lineCrossing)) badges.push({ icon: "mdi:vector-line", label: "Line crossing", level: "warn" });
  if (this.alarmOn(refs.tamper)) badges.push({ icon: "mdi:camera-lock-outline", label: "Tamper", level: "warn" });
  return badges;
}

collectNvrAlarmBadges(globalRefs, dvr = {}) {
  const badges = [];

  if (this.alarmOn(globalRefs.diskFull)) badges.push({ icon: "mdi:harddisk", label: "Disk full", level: "warn" });
  if (this.alarmOn(globalRefs.diskError)) badges.push({ icon: "mdi:alert-circle-outline", label: "Disk warnings", level: "warn" });
  const activeInputs = (globalRefs.alarmInputs || []).filter((entityId) => this.alarmOn(entityId));
  activeInputs.forEach((entityId) => {
    const stateObj = this.getEntity(entityId);
    const name = stateObj?.attributes?.friendly_name || stateObj?.attributes?.name || entityId.split(".").pop().replaceAll("_", " ");
    badges.push({ icon: "mdi:alarm-light-outline", label: name, level: "warn" });
  });
  return badges;
}

formatAlarmLabel(value) {
  return String(value || "-")
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^./, (m) => m.toUpperCase());
}


renderAlarmTable(rows = [], emptyText = "No alarm data") {
  const safeRows = Array.isArray(rows) ? rows : [];
  if (!safeRows.length) {
    return `<div class="hik-empty-note">${this.escapeHtml(emptyText)}</div>`;
  }
  return `
    <div class="hik-alarm-table-wrap">
      <table class="hik-alarm-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>
          ${safeRows.map((row) => `
            <tr>
              <td>
                <span class="hik-alarm-name">
                  ${row.icon ? `<ha-icon icon="${this.escapeHtml(row.icon)}"></ha-icon>` : ""}
                  <span>${this.escapeHtml(row.name || "-")}</span>
                </span>
              </td>
              <td>
                <span class="hik-alarm-value ${this.escapeHtml(row.level || "neutral")}">${this.escapeHtml(row.value || "-")}</span>
              </td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}


_buildAlarmDashboardData(globalRefs = {}, dvr = {}, refs = {}, storageSummary = {}) {
  const connection = this.alarmState(globalRefs.alarmStream);
  const connected = connection === "on";
  const stream = connected ? this.getEntity(globalRefs.alarmStream)?.attributes || {} : {};
  const inputs = globalRefs.alarmInputs || [];
  const missing = globalRefs.missingInputs || [];
  const inventoryKnown = stream.alarm_inventory_available === true && Array.isArray(stream.alarm_input_ids);
  const inputTotal = inputs.length + missing.length;
  const inputReports = inputs.filter(id => this.alarmState(id) !== "unavailable").length;
  const unknown = connected ? "No report" : "Unavailable";
  const inputCount = inputs.filter(id => this.alarmOn(id)).length;
  const diskIds = [globalRefs.diskFull, globalRefs.diskError];
  const diskIssues = diskIds.filter(id => this.alarmOn(id)).length;
  const row = (name, entityId, icon, idle = "Idle") => {
    const state = this.alarmState(entityId);
    if (state === "unavailable") return { name, value: unknown, level: "neutral", icon };
    return { name, value: state === "on" ? "Active" : idle, level: state === "on" ? "warn" : "good", icon };
  };
  const cameraEvents = [
    ["Motion", refs.motion, "mdi:motion-sensor"],
    ["Video loss", refs.videoLoss, "mdi:video-off-outline"],
    ["Intrusion", refs.intrusion, "mdi:shield-alert-outline"],
    ["Line crossing", refs.lineCrossing, "mdi:vector-line"],
    ["Tamper", refs.tamper, "mdi:camera-lock-outline"],
  ];
  const activeCameraEvents = cameraEvents.filter(([, entityId]) => this.alarmOn(entityId));
  const cameraAlarmRows = cameraEvents.map(args => row(...args));
  const nvrAlarmRows = [
    row("Disk full", globalRefs.diskFull, "mdi:harddisk", "Clear"),
    row("Disk warnings", globalRefs.diskError, "mdi:alert-circle-outline", "Clear"),
    ...inputs.map((id, index) => row(this.getEntity(id)?.attributes?.friendly_name ||
      `Alarm input ${globalRefs.inputPorts?.[index] || index + 1}`, id, "mdi:alarm-light-outline")),
    ...missing.map(port => row(`Alarm input ${port}`, null, "mdi:alarm-light-outline")),
  ];
  const observed = new Set([...cameraEvents.map(([, id]) => id), ...diskIds, ...inputs].filter(Boolean));
  const activeCount = [...observed].filter(id => this.alarmOn(id)).length;
  const assigned = cameraEvents.map(([, id]) => id).filter(Boolean);
  const ambiguous = new Set(assigned).size !== assigned.length;
  const partial = ambiguous || !inventoryKnown || !!globalRefs.inputsIncomplete || !connected ||
    [...cameraAlarmRows, ...nvrAlarmRows].some(item => item.level === "neutral");
  const total = cameraAlarmRows.length + nvrAlarmRows.length;
  const known = [...observed].filter(id => this.alarmState(id) !== "unavailable").length;
  // Historical data is separate from alarm coverage and the current motion state.
  const motionAttrs = refs.motion && this.getEntity(refs.motion)?.attributes;
  const history = this._motionSummary(refs);
  const awaitingMotion = connected && this.alarmState(refs.motion) === "unavailable" &&
    history?.motion_report_status === "awaiting_report";
  if (awaitingMotion) {
    cameraAlarmRows[0].value = "Awaiting first report";
    const since = stream.stream_connected_at && this.formatDateTimeLocal(stream.stream_connected_at);
    if (since) cameraAlarmRows.splice(1, 0, {
      name:"Stream connected", value:since.replace("T"," "), level:"neutral", icon:"mdi:connection",
    });
  }
  if (motionAttrs?.cleared_by_timeout === true && !motionAttrs.restored && this.alarmState(refs.motion) === "off") {
    cameraAlarmRows[0].value = "Idle · 30 s timeout";
    cameraAlarmRows[0].level = "neutral";
  }
  if (awaitingMotion || (motionAttrs && !motionAttrs.restored && Object.hasOwn(motionAttrs, "last_motion_at"))) {
    const stamp = awaitingMotion ? history.last_motion_at : motionAttrs.last_motion_at;
    const local = typeof stamp === "string" && stamp ? this.formatDateTimeLocal(stamp) : "";
    cameraAlarmRows.splice(1, 0, {
      name: "Last motion", value: local ? local.replace("T", " ") : "No report",
      level: "neutral", icon: "mdi:clock-outline",
    });
  }
  const connectionLabel = connected ? "Connected" : connection === "off" ? "Disconnected" : "Unavailable";
  let explanation = "";
  if (!connected) {
    explanation = connection === "off" ? "Recorder event stream disconnected. Waiting for reconnection." :
      "Alarm stream status unavailable. Check the recorder integration in Home Assistant.";
  } else if (partial) {
    const reports = `${known} of ${total} alarm states reported for this camera and recorder.`;
    const detail = !inventoryKnown ? "The recorder input list is unavailable." :
      !known && stream.alarm_heartbeats > 0 && stream.alarm_messages_received === stream.alarm_heartbeats
        ? "Heartbeats confirm the connection. Alarm states stay unknown until the recorder reports them." :
      ambiguous ? "Multiple alarms match the same sensor." :
      known < total ? "This count covers alarm types and recorder inputs. Some only report when their state changes. No report means unknown." :
      "Check for duplicate input sensors.";
    explanation = `Stream connected. ${reports} ${detail}`;
    if (awaitingMotion) explanation += " Motion stays unavailable in Home Assistant until this camera sends a motion start or stop on the current connection.";
  }
  const pendingLabel = !connected ? `Stream ${connectionLabel.toLowerCase()}` :
    !inventoryKnown ? "Input list unknown" : ambiguous ? "Check sensor mapping" :
    globalRefs.inputsIncomplete && !missing.length ? "Check input sensors" :
    !known ? "Awaiting alarm reports" : known < total ? `${total-known} alarm states unknown` : "Check input sensors";
  const countLabel = partial ? (activeCount ? `${activeCount} active · ${pendingLabel}` : pendingLabel)
    : activeCount ? `${activeCount} active` : "All clear";
  const lastType = this.formatAlarmLabel(stream.last_event_type);
  const lastChannel = stream.last_event_channel ?? "-";
  const lastState = this.formatAlarmLabel(stream.last_event_state);
  const diskState = diskIssues ? "Warning" : storageSummary.health || "Unknown";
  const alarmSummaryRows = [
    {name:"Event stream", value:connectionLabel, level:connected ? "good" : "warn", icon:"mdi:access-point"},
    {
      name: "Camera and recorder",
      value: countLabel,
      level: activeCount ? "warn" : partial ? "neutral" : "good",
      icon: "mdi:bell-alert-outline",
    },
    {
      name: "Disk warnings",
      value: diskIssues ? `${diskIssues} active` : diskIds.every(id => this.alarmState(id) === "off") ? "Clear" : unknown,
      level: diskIssues ? "warn" : diskIds.every(id => this.alarmState(id) === "off") ? "good" : "neutral",
      icon: "mdi:alert-circle-outline",
    },
    {
      name: "Alarm inputs",
      value: inputCount ? `${inputCount} active` : !inventoryKnown ? "Unknown" : !inputTotal ? "None configured" :
        inputReports === inputTotal && !globalRefs.inputsIncomplete ? "Idle" : `${inputReports} of ${inputTotal} reported`,
      level: inputCount ? "warn" : "neutral",
      icon: "mdi:alarm-light-outline",
    },
  ];
  const alarmMetaRows = [
    ...(Number.isInteger(stream.alarm_messages_received) && Number.isInteger(stream.alarm_events_applied) ? [
      {name:"Messages received", value:String(stream.alarm_messages_received), level:"neutral", icon:"mdi:email-outline"},
      ...(Number.isInteger(stream.alarm_heartbeats) ? [
        {name:"Heartbeats", value:String(stream.alarm_heartbeats), level:"neutral", icon:"mdi:heart-pulse"},
        {name:"Last heartbeat", value:stream.alarm_last_heartbeat
          ? this.formatDateTimeLocal(stream.alarm_last_heartbeat).replace("T"," ") : "None yet",
          level:stream.alarm_last_heartbeat ? "good" : "neutral", icon:"mdi:clock-outline"},
      ] : []),
      {name:"Events applied", value:String(stream.alarm_events_applied), level:"neutral", icon:"mdi:check-circle-outline"},
      ...(Number.isInteger(stream.alarm_events_ignored) ? [
        {name:"Events ignored", value:String(stream.alarm_events_ignored), level:"neutral", icon:"mdi:filter-remove-outline"},
      ] : []),
    ] : []),
    {
      name: "Last event",
      value: stream.last_event_type ? lastType : connected ? "None yet" : "Unavailable",
      level: "neutral",
      icon: "mdi:history",
    },
    ...(stream.last_event_at ? [{name:"Last event time", value:this.formatDateTimeLocal(stream.last_event_at).replace("T"," "),
      level:"neutral", icon:"mdi:clock-outline"}] : []),
    {
      name: "Channel / input",
      value: String(lastChannel),
      level: "neutral",
      icon: "mdi:camera-outline",
    },
    {
      name: "State",
      value: lastState,
      level: /^active$/i.test(lastState) ? "warn" : /^inactive$/i.test(lastState) ? "good" : "neutral",
      icon: "mdi:state-machine",
    },
    {
      name: "Storage health",
      value: String(diskState || "-").replace(/^./, (m) => m.toUpperCase()),
      level: diskState === "Healthy" ? "good" : diskState === "Unknown" ? "neutral" : "warn",
      icon: "mdi:heart-pulse",
    },
  ];
  return {
    activeCount, partial, countLabel, explanation, stream,
    summary: connected && inventoryKnown && !ambiguous && (!globalRefs.inputsIncomplete || missing.length)
      ? (activeCount ? `${activeCount} active` : "No active alarms reported") + (partial ? " · " + pendingLabel : "")
      : countLabel,
    activeCameraEvents,
    alarmSummaryRows,
    alarmMetaRows,
    cameraAlarmRows,
    nvrAlarmRows,
  };
}

_renderAlarmMessages(stream) {
  if (!Number.isInteger(stream.alarm_messages_received)) return "";
  const history = Array.isArray(stream.alarm_recent_messages) ? stream.alarm_recent_messages.slice(0, 50) : [];
  const rows = history.filter(item => item && typeof item === "object"
    && !(String(item.type).toLowerCase() === "videoloss" && String(item.channel) === "0" && item.state === "inactive"));
  const heartbeats = Number.isInteger(stream.alarm_heartbeats) ? stream.alarm_heartbeats : history.length - rows.length;
  const count = Math.max(rows.length, stream.alarm_messages_received - heartbeats);
  const reasons = {
    applied: "Applied", unsupported_type: "Unrecognized type", invalid_state: "Missing or invalid state",
    invalid_input: "Missing or invalid input", unknown_channel: "Channel not found",
    uncertain_identity: "Camera identity unconfirmed", offline: "Camera offline"
  };
  const text = value => this.escapeHtml(String(value ?? "—"));
  const help = !Array.isArray(stream.alarm_recent_messages)
    ? "This bridge version provides counters only. Update the bridge to see new messages."
    : !rows.length && heartbeats ? "Only heartbeats received. The recorder is connected and has not reported an alarm state yet."
    : !rows.length ? "Waiting for the recorder to send a notification."
    : "Newest first, across all channels. Only applied reports update alarm states.";
  return `<details class="hc-alarm-log" data-expandable-key="alarm-messages" ${this._getPanelOpenState("alarm-messages", false) ? "open" : ""}>
    <summary>Recent messages${rows.length ? ` · ${rows.length} of ${count}` : ""}</summary>
    <p>${help}${heartbeats && rows.length ? " Heartbeats are counted separately." : ""} History resets when the recorder reconnects.</p>
    ${rows.length ? `<ol class="hc-message-list" aria-label="Recorder notifications">${rows.map(item => {
      const when = typeof item.received === "string" && item.received ? this.formatDateTimeLocal(item.received) : "";
      const result = Object.hasOwn(reasons, item.result) ? reasons[item.result] : "Not applied";
      const target = item.channel == null ? "" : ` · ${String(item.type).toLowerCase() === "io" ? "Input" : "CH"} ${text(item.channel)}`;
      return `<li><time>${when ? when.replace("T"," ") : "—"}</time>
        <strong>${text(item.type)}${target}</strong><span>${text(item.state)}${Number.isInteger(item.post) ? ` · Post ${item.post}` : ""}</span>
        <span class="${item.result === "applied" ? "hc-applied" : ""}">${result}</span></li>`;
    }).join("")}</ol>` : ""}
  </details>`;
}

renderAlarmDashboard(globalRefs, dvr = {}, refs = {}, storageSummary = {}) {
  const dashboard = this._buildAlarmDashboardData(globalRefs, dvr, refs, storageSummary);
  return `
    <div class="hik-panel hik-info-card hik-alarm-dashboard">
      <div class="hik-sub"><ha-icon icon="mdi:shield-home-outline"></ha-icon>Alarm Dashboard</div>
      ${this._renderAlarmMessages(dashboard.stream)}
      <div class="hik-alarm-columns">
        <div class="hik-alarm-block">
          <div class="hik-mini-title">Alarm summary</div>
          ${this.renderAlarmTable(dashboard.alarmSummaryRows, "No alarm summary available")}
        </div>
        <div class="hik-alarm-block">
          <div class="hik-mini-title">Event details</div>
          ${this.renderAlarmTable(dashboard.alarmMetaRows, "No event details available")}
        </div>
      </div>
      <div class="hik-alarm-columns">
        <div class="hik-alarm-block">
          <div class="hik-mini-title">Selected camera</div>
          ${this.renderAlarmTable(dashboard.cameraAlarmRows, dashboard.activeCameraEvents.length ? "" : "No camera alarm data")}
        </div>
        <div class="hik-alarm-block">
          <div class="hik-mini-title">NVR alarms</div>
          ${this.renderAlarmTable(dashboard.nvrAlarmRows, "No active NVR alarms")}
        </div>
      </div>
    </div>
  `;
}

_motionSummary(refs) {
  const sensor = this.getEntity(refs.motionToday);
  const attrs = sensor?.attributes;
  return !attrs?.restored && sensor?.state !== "unavailable" && Array.isArray(attrs?.motion_days)
    && attrs.motion_days.length ? attrs : null;
}

_soundSummary(id) {
  const sensor = this.getEntity(id);
  const attrs = sensor?.attributes;
  return !attrs?.restored && sensor?.state !== "unavailable" && Array.isArray(attrs?.sentinel_days)
    && attrs.sentinel_days.length ? attrs : null;
}

async _loadMotionDay(cam, day, offset = 0, sound = false) {
  const key = this._cameraKey(cam);
  if (!this.selectedCamera || this._cameraKey(this.selectedCamera) !== key) return;
  const refs = this.refsForChannel(cam);
  const days = sound ? this._soundSummary(refs.sentinelToday)?.sentinel_days : this._motionSummary(refs)?.motion_days;
  if (!refs.camera || !days?.some(row => row.date === day && row.count > 0)) return;
  const slot = sound ? "_soundPage" : "_motionPage";
  const page = this[slot] = {key, day, offset, loading:true, sound};
  this.render();
  try {
    const result = await this._hass.callWS({type:sound ? "ha_hikvision_bridge/sentinel_history" : "ha_hikvision_bridge/motion_history",
      entity_id:refs.camera, day, offset});
    if (result?.day !== day || result.offset !== offset || !Array.isArray(result.events)) throw new Error();
    page.total = result.total;
    page.retained = sound && Number.isInteger(result.retained) ? result.retained : result.total;
    page.counts = sound ? result.sound_counts : null;
    page.events = result.events.filter(e => Number.isSafeInteger(e?.time) && e.time > 0 &&
      Number.isSafeInteger(e.playback) && e.playback > 10 && e.playback < 8640000000000).slice(0,12);
  } catch {
    page.error = true;
  } finally {
    page.loading = false;
    if (this[slot] === page && this.selectedCamera && this._cameraKey(this.selectedCamera) === key) this.render();
  }
}

_playMotion(cam, page, index) {
  const current = this.selectedCamera;
  const event = page?.events?.[index];
  if (!event || page !== (page.sound ? this._soundPage : this._motionPage) || !current || this._cameraKey(current) !== page.key ||
      this._cameraKey(cam) !== page.key || this.config.show_playback_panel === false || this.getPlaybackState().requestBusy) return;
  const entity = this.getEntity(current.camera_entity);
  if (!entity || entity.attributes?.identity_uncertain || entity.attributes?.restored ||
      entity.state === "unavailable" || entity.attributes?.online === false) return;
  try { this._channelTarget(current); } catch { return; }
  this._videoAccessoryPanel = "";
  this._debugOverlayOpen = false;
  this._gridMode = false;
  this._controlsVisible = false;
  this._playbackOverlayVisible = true;
  return this._runPlayback(() => this.startPlayback(new Date((event.playback - 10) * 1000).toISOString()));
}

_soundCounts(counts) {
  const entries = Object.entries(counts || {}).filter(([,n])=>Number.isInteger(n) && n>0)
    .sort(([a,x],[b,y])=>y-x || a.localeCompare(b));
  if (!entries.length) return "";
  return `<div class="hc-sound-counts">${entries.map(([label,n])=>`<span>${this.escapeHtml(label.replaceAll("_"," "))} <b>${n}</b></span>`).join("")}</div>`;
}

_renderMotionHistory(refs, canPlay, sound = false) {
  const stats = sound ? this._soundSummary(refs.sentinelToday) : this._motionSummary(refs);
  if (!stats) return "";
  const days = (sound ? stats.sentinel_days : stats.motion_days).slice(0,30).filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row?.date)
    && Number.isFinite(Date.parse(row.date)));
  if (!days.length) return "";
  const today = days[0];
  const key = this._cameraKey(this.selectedCamera);
  const current = sound ? this._soundPage : this._motionPage;
  const page = current?.key === key && days.some(d=>d.date===current.day) ? current : null;
  const kind = sound ? "Sound" : "Motion";
  const selected = page && days.find(d=>d.date===page.day);
  const dayName = date => new Date(date+"T12:00:00Z").toLocaleDateString(undefined,
    {timeZone:"UTC",weekday:"short",day:"numeric",month:"short"});
  const peak = Math.max(1,...days.map(d=>Number(d.count)||0));
  const text = v => this.escapeHtml(String(v));
  const first = (new Date(days[days.length-1].date).getUTCDay()+6)%7;
  const counters = sound ? [] : this.cameras.map((camera,index) => {
    const id = this.findEntityForChannel(camera.channel,"motion_today",camera);
    const summary = this._motionSummary({motionToday:id});
    const value = summary?.motion_days[0]?.count;
    const name = text(camera.name || `Camera ${camera.channel}`);
    const warn = summary?.more_than_usual;
    return `<button type="button" class="hc-motion-counter" data-motion-camera="${index}"
      aria-pressed="${this._cameraKey(camera)===key}" ${!summary ? "disabled" : ""}
      title="${name}${warn ? " · More motion than usual" : ""}">
      <span>${name}</span><b>${warn ? "▲ " : ""}${Number.isInteger(value) ? value : "—"}</b></button>`;
  });
  const norm = Number.isFinite(stats.typical_by_now)
    ? `Usually ${text(stats.typical_by_now)} by now · ${text(stats.sample_days)} matching weekdays`
    : `Learning this weekday · ${text(stats.sample_days || 0)} of 3 days`;
  const button = (label, offset) => `<button type="button" class="hc-action" data-motion-offset="${offset}">${label}</button>`;
  let detail = "";
  if (page) {
    const heading = `<div class="hc-motion-head"><strong>${text(dayName(page.day))} · ${text(selected.count ?? "—")}</strong>
      <button type="button" class="hc-action" data-motion-close aria-label="Close ${kind.toLowerCase()} list">Close</button></div>`;
    detail = heading + (page.loading ? `<p role="status">Loading detections…</p>` :
      page.error ? `<p role="status">History unavailable. ${button("Retry",0)}</p>` :
      selected.count !== page.total ? `<p role="status">Detections updated. ${button("Refresh",0)}</p>` :
      `${sound && page.day !== today.date ? this._soundCounts(page.counts) : ""}
      <p>${canPlay ? "Play starts 10 seconds before "+kind.toLowerCase()+", if recorded." : "Recording playback unavailable."} Times use your device clock.</p>
      ${page.retained < page.total ? `<p>Showing the latest ${text(page.retained)} detections. Daily counts include all events.</p>` : ""}
      <div class="hc-motion-times">${page.events.map((event,index)=>{
        const label = this.formatDateTimeLocal(event.time*1000);
        const when = label.slice(0,10) === page.day ? label.slice(11) : label.replace("T"," ");
        const score = Number(event.confidence);
        const info = sound ? text(String(event.label || "Sound").replaceAll("_"," ")) +
          (Number.isFinite(score) && score>=0 && score<=1 ? " · "+Math.round(score*100)+"%" : "") : "";
        return `<button type="button" class="hc-action" data-motion-play="${index}" ${canPlay ? "" : "disabled"}
          aria-label="Play 10 seconds before ${text(when)}${info ? " · "+info : ""}"><ha-icon icon="mdi:play-circle-outline"></ha-icon>${text(when)}${info ? `<span>${info}</span>` : ""}</button>`;
      }).join("")}</div>
      <div class="hc-motion-head">${page.offset ? button("Newer",Math.max(0,page.offset-12)) : ""}
        <span>${page.offset+1}–${page.offset+page.events.length} of ${text(page.retained)}</span>
        ${page.offset+page.events.length < page.retained ? button("Older",page.offset+12) : ""}</div>`);
  }
  return `<section class="hc-motion" data-history="${sound ? "sound" : "motion"}" aria-label="${kind} history">
    <div class="hc-motion-head"><div><strong>${sound ? "Sounds" : kind} today · ${text(this.selectedCamera.name || "Selected camera")}</strong>
      <p>${norm}</p></div><strong class="hc-motion-total">${text(today.count ?? "—")}</strong></div>
    ${counters.length > 1 ? `<div class="hc-motion-counters" role="group" aria-label="Today by camera">${counters.join("")}</div>` : ""}
    ${sound ? this._soundCounts(stats.sound_counts) : ""}
    ${stats.more_than_usual ? `<div class="hc-warning" role="status">More ${sound ? "sounds" : "motion"} than usual · ${text(today.count)} today, typically ${text(stats.typical_by_now)} by now.</div>` : ""}
    ${stats.monitoring === false ? `<p class="hc-warning">${sound ? "This microphone is not currently listening." : "Monitoring interrupted. Counts may be incomplete."}</p>` : ""}
    <div class="hc-motion-head"><span>${text(dayName(days[days.length-1].date))} – ${text(dayName(today.date))}</span>
      <span>Last 30 days</span></div>
    <div class="hc-motion-days">${["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(v=>`<span>${v}</span>`).join("")}
    ${days.reverse().map((day,i)=>{
      const count = Number.isInteger(day.count) ? day.count : null;
      const label = `${dayName(day.date)} · ${count == null ? "No data" : count+(count===1 ? " detection" : " detections")}${!day.complete && count!=null ? " · Partial" : ""}`;
      return `<button type="button" data-motion-date="${day.date}" aria-label="${text(label)}" title="${text(label)}"
        aria-pressed="${page?.day===day.date}" ${day===today?'aria-current="date"':""} ${count ? "" : "disabled"}
        style="${!i?`grid-column:${first+1};`:""}--bar:${Math.round((count||0)/peak*100)}%">
        <span>${Number(day.date.slice(-2))}${count!=null && !day.complete ? "*" : ""}</span>
        <b>${count ?? "—"}</b></button>`;
    }).join("")}</div>
    <p>Select a day to review detections. * Partial day · — No data</p>${detail}
  </section>`;
}

renderAlarmOverlay(globalRefs, dvr = {}, refs = {}, storageSummary = {}, canPlay = false) {
  const dashboard = this._buildAlarmDashboardData(globalRefs, dvr, refs, storageSummary);
  const activeBadgeClass = dashboard.activeCount ? "is-alert" : dashboard.partial ? "is-warn" : "is-clear";
  return `
    <div class="hik-alarm-terminal-overlay" role="dialog" aria-label="Alarm dashboard overlay">
      <div class="hik-alarm-terminal-shell">
        <div class="hik-alarm-terminal-head">
          <div class="hik-alarm-terminal-title">
            <span class="hik-alarm-terminal-dot is-red"></span>
            <span class="hik-alarm-terminal-dot is-amber"></span>
            <span class="hik-alarm-terminal-dot is-green"></span>
              <span class="hik-alarm-terminal-heading">Alarms</span>
          </div>
          <div class="hik-alarm-terminal-actions">
            <span class="hik-alarm-terminal-badge ${activeBadgeClass}">${dashboard.countLabel}</span>
            <button type="button" class="hik-video-media-btn" id="hik-alarm-overlay-close" title="Close alarm dashboard" aria-label="Close alarm dashboard">
              <ha-icon icon="mdi:close"></ha-icon>
            </button>
          </div>
        </div>
          <div class="hik-alarm-terminal-body">
            ${dashboard.activeCount ? `<div class="hc-alert" role="status">
              ${this.escapeHtml(this._activeAlarmNames(dashboard))}</div>` : ""}
            ${dashboard.partial ? `<p class="hc-warning" role="status">${this.escapeHtml(dashboard.explanation)}</p>` : ""}
            ${this._renderMotionHistory(refs, canPlay)}
            ${this._renderAlarmMessages(dashboard.stream)}
            <div class="hik-alarm-terminal-grid">
            <div class="hik-alarm-terminal-card">
              <div class="hik-alarm-terminal-kicker">summary</div>
              ${this.renderAlarmTable(dashboard.alarmSummaryRows, "No alarm summary available")}
            </div>
            <div class="hik-alarm-terminal-card">
              <div class="hik-alarm-terminal-kicker">event details</div>
              ${this.renderAlarmTable(dashboard.alarmMetaRows, "No event details available")}
            </div>
            <div class="hik-alarm-terminal-card">
              <div class="hik-alarm-terminal-kicker">selected camera</div>
              ${this.renderAlarmTable(dashboard.cameraAlarmRows, dashboard.activeCameraEvents.length ? "" : "No camera alarm data")}
            </div>
            <div class="hik-alarm-terminal-card">
              <div class="hik-alarm-terminal-kicker">Recorder alarms</div>
              ${this.renderAlarmTable(dashboard.nvrAlarmRows, "No active NVR alarms")}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}


  renderStorageSystemOverlay(globalRefs = {}, dvr = {}, storage = {}, storageSummary = {}, nvrAlarmBadges = []) {
    if (this._videoAccessoryPanel !== "storage" || this.config.show_storage_info === false) return "";
    const overlayEntity = globalRefs.dvr || globalRefs.storage || "Auto-detect pending";
    const rawHealth = String(
      storageSummary.health
      || this.pickValue([storage, dvr], ["storage_health", "overall_health", "health_status", "health"], "unknown")
    );
    const overallHealthTone = /critical|fail|error|offline|fault|bad/i.test(rawHealth)
      ? "is-alert"
      : /^(healthy|ok|normal)$/i.test(rawHealth) ? "is-clear" : "is-warn";
    const alarmBadges = Array.isArray(nvrAlarmBadges) ? nvrAlarmBadges : [];
    const usage = (used, total) => total > 0 && used != null
      ? Math.max(0, Math.min(100, Math.round(used / total * 100))) : null;
    const usageText = value => value == null ? "Usage unknown" : `${value}% used`;
    const totalUsedPct = usage(storageSummary.usedRaw, storageSummary.totalRaw);
    const healthyDisks = Number(this.pickValue([dvr, storage], ["healthy_disks"], (storageSummary.hdds || []).filter((disk) => disk.health_color === "green").length || 0));
    const failedDisks = Number(this.pickValue([dvr, storage], ["failed_disks"], (storageSummary.hdds || []).filter((disk) => disk.health_color === "red").length || 0));
    const systemRows = [
      ["Entity", overlayEntity],
      ["Name", this.pickValue([dvr], ["device_name", "friendly_name", "dvr_name", "nvr_name"], "-")],
      ["Model", this.pickValue([dvr], ["model", "device_model", "system_model"], "-")],
      ["Vendor", this.pickValue([dvr], ["manufacturer", "vendor", "brand"], "Hikvision")],
      ["Firmware", this.pickValue([dvr], ["firmware_version", "firmware", "software_version"], "-")],
      ["Build", this.pickValue([dvr], ["build_number", "build"], "-")],
      ["Serial", this.pickValue([dvr], ["serial_number", "serial"], "-")],
      ["Alarm stream", {on: "Connected", off: "Disconnected", unavailable: "Unavailable"}[this.alarmState(globalRefs.alarmStream)]],
      ["Recorder alarms", alarmBadges.length ? String(alarmBadges.length) : "None observed"],
      ["Work mode", this.pickValue([dvr, storage], ["work_mode"], "-")],
    ];
    const storageRows = [
      ["Disk mode", storageSummary.diskMode || this.humanizeDiskMode(this.pickValue([dvr, storage], ["disk_mode"], "-"))],
      ["Disks", String(this.pickValue([dvr, storage], ["disk_count"], storageSummary.disks || 0))],
      ["Healthy", String(healthyDisks)],
      ["Failed", String(failedDisks)],
      ["Total capacity", storageSummary.total],
      ["Total used", storageSummary.used],
      ["Free capacity", storageSummary.free],
      ["Overall health", rawHealth || "-"],
    ];
    return `
      <div class="hik-storage-terminal-overlay" role="dialog" aria-modal="false" aria-label="NVR system info overlay">
        <div class="hik-storage-terminal-shell">
          <div class="hik-storage-terminal-head">
            <div class="hik-storage-terminal-title">
              <span class="hik-storage-terminal-dot is-red"></span>
              <span class="hik-storage-terminal-dot is-amber"></span>
              <span class="hik-storage-terminal-dot is-green"></span>
              <span class="hik-storage-terminal-heading">Recorder storage</span>
            </div>
            <div class="hik-storage-terminal-actions">
              <span class="hik-storage-terminal-badge ${overallHealthTone}">${this.escapeHtml(rawHealth || "Unknown")}</span>
              <button type="button" class="hik-video-media-btn" id="hik-storage-overlay-close" title="Close NVR system info" aria-label="Close NVR system info">
                <ha-icon icon="mdi:close"></ha-icon>
              </button>
            </div>
          </div>
          <div class="hik-storage-terminal-body">
            <div class="hik-storage-terminal-grid">
              ${this.config.show_dvr_info === false ? "" : `<div class="hik-storage-terminal-card">
                <div class="hik-storage-terminal-kicker">system identity</div>
                ${this.buildMetaGrid(systemRows)}
              </div>`}
              <div class="hik-storage-terminal-card">
                <div class="hik-storage-terminal-kicker">storage summary</div>
                ${this.buildMetaGrid(storageRows)}
                <div class="hik-storage-terminal-usage">
                  <div class="hik-storage-terminal-usage-head">
                    <span>Capacity usage</span>
                    <span>${usageText(totalUsedPct)}</span>
                  </div>
                  <div class="hik-storage-terminal-bar"><span style="width:${totalUsedPct ?? 0}%;"></span></div>
                </div>
              </div>
              <div class="hik-storage-terminal-card hik-storage-terminal-card-span">
                <div class="hik-storage-terminal-kicker">disk inventory</div>
                ${(storageSummary.hdds || []).length ? `
                  <div class="hik-storage-terminal-disklist">
                    ${(storageSummary.hdds || []).map((disk) => {
                      const diskPct = usage(disk.used_space_mb, disk.capacity_mb);
                      const diskTone = this.escapeHtml(disk.health_color || "yellow");
                      return `
                        <div class="hik-storage-terminal-disk ${diskTone}">
                          <div class="hik-storage-terminal-disk-head">
                            <div class="hik-storage-terminal-disk-title">
                              <span>${this.escapeHtml(disk.name || `HDD ${disk.id || "?"}`)}</span>
                              <span class="hik-health-chip ${diskTone}"><span class="hik-health-dot"></span>${this.escapeHtml(String(disk.status || "unknown").toUpperCase())}</span>
                            </div>
                            <div class="hik-storage-terminal-disk-meta">${this.escapeHtml(`${disk.type || "Disk"} · ${disk.capacity_text || "-"}`)}</div>
                          </div>
                          <div class="hik-storage-terminal-bar"><span style="width:${diskPct ?? 0}%;"></span></div>
                          <div class="hik-storage-terminal-disk-stats">
                            <span>Used ${this.escapeHtml(disk.used_text || "-")}</span>
                            <span>Free ${this.escapeHtml(disk.free_text || "-")}</span>
                            <span>${usageText(diskPct)}</span>
                          </div>
                        </div>
                      `;
                    }).join("")}
                  </div>
                ` : `<div class="hik-empty-note">No HDD data available</div>`}
              </div>
              <div class="hik-storage-terminal-card">
                <div class="hik-storage-terminal-kicker">nvr alarms</div>
                ${alarmBadges.length ? `
                  <div class="hik-storage-terminal-badges">
                    ${alarmBadges.map((badge) => `<span class="hik-pill ${badge.level || "warn"}"><ha-icon icon="${badge.icon}"></ha-icon>${this.escapeHtml(badge.label)}</span>`).join("")}
                  </div>
                ` : `<div class="hik-empty-note">No active NVR alarms observed</div>`}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }


  formatStorageSize(valueMb) {
    if (valueMb == null || valueMb === "") return "Unknown";
    const value = Number(valueMb);
    if (!Number.isFinite(value) || value < 0) return "-";
    if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(2)} TB`;
    if (value >= 1024) return `${(value / 1024).toFixed(1)} GB`;
    return `${Math.round(value)} MB`;
  }

  normalizeDiskHealth(status) {
    const value = String(status || "unknown").trim().toLowerCase();
    if (["ok", "normal", "healthy"].includes(value)) return "green";
    if (["warning", "warn", "degraded", "rebuilding", "initializing", "formatting"].includes(value)) return "yellow";
    if (["error", "failed", "offline", "abnormal", "fault", "bad"].includes(value)) return "red";
    return "unknown";
  }

  humanizeDiskMode(value) {
    const raw = String(value || "").trim();
    if (!raw) return "-";
    return raw
      .replace(/_/g, " ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^./, (m) => m.toUpperCase());
  }

  _storageCapabilities(storage = {}, dvr = {}, camAttrs = {}) {
    const storageInfoSupported = this.pickValue([storage, dvr, camAttrs], ["storage_info_supported"], null);
    const storageHddCapsSupported = this.pickValue([storage, dvr, camAttrs], ["storage_hdd_caps_supported"], null);
    const storagePresent = this.pickValue([storage, dvr, camAttrs], ["storage_present"], null);
    const playbackSupported = this.pickValue([camAttrs, storage, dvr], ["playback_supported"], null);
    return {
      storageInfoSupported: storageInfoSupported === null ? null : storageInfoSupported === true,
      storageHddCapsSupported: storageHddCapsSupported === null ? null : storageHddCapsSupported === true,
      storagePresent: storagePresent === null ? null : storagePresent === true,
      playbackSupported: playbackSupported === null ? null : playbackSupported === true,
    };
  }

  _hasStorageEvidence(storage = {}, dvr = {}, camAttrs = {}) {
    const attrs = [storage, dvr, camAttrs];
    const hdds = this.pickValue(attrs, ["hdds"], null);
    const diskCount = Number(this.pickValue(attrs, ["disk_count", "hdd_count", "drives", "storage_disks"], 0)) || 0;
    const totalCapacity = Number(this.pickValue(attrs, ["total_capacity_mb", "storage_total", "total_capacity", "capacity_total", "hdd_total", "disk_total"], 0)) || 0;
    const usedCapacity = Number(this.pickValue(attrs, ["used_capacity_mb", "storage_used", "used_capacity", "capacity_used", "hdd_used", "disk_used"], 0)) || 0;
    const freeCapacity = Number(this.pickValue(attrs, ["free_capacity_mb", "storage_free", "free_capacity", "capacity_free", "hdd_free", "disk_free"], 0)) || 0;
    return Boolean(
      (Array.isArray(hdds) && hdds.length > 0)
      || diskCount > 0
      || totalCapacity > 0
      || usedCapacity > 0
      || freeCapacity > 0
    );
  }

  _resolvePlaybackCapability(storage = {}, dvr = {}, camAttrs = {}) {
    const caps = this._storageCapabilities(storage, dvr, camAttrs);
    const storageDetected = this._hasStorageEvidence(storage, dvr, camAttrs) || caps.storagePresent === true;
    const playbackActive = this.pickValue([camAttrs], ["playback_active"], null) === true;
    const endpointSignalsMissing = caps.storageInfoSupported === false && caps.storageHddCapsSupported === false;

    let supported = null;
    let reason = "";

    if (playbackActive) {
      supported = true;
    } else if (storageDetected && caps.playbackSupported !== false) {
      supported = true;
    } else if (caps.playbackSupported === true) {
      supported = true;
    } else if (caps.storagePresent === false) {
      supported = false;
      reason = "No recording storage detected on this recorder.";
    } else if (caps.playbackSupported === false) {
      supported = false;
      reason = "Playback is reported as unavailable by the recorder.";
    } else if (endpointSignalsMissing) {
      supported = false;
      reason = "The recorder does not expose supported playback or storage capability signals.";
    } else {
      supported = false;
      reason = "Playback availability could not be confirmed.";
    }

    if (supported === true) reason = "";
    return {
      supported,
      reason,
      storageDetected,
      explicitFalseRecovered: caps.playbackSupported === false && storageDetected,
      controlsEnabled: supported === true && this.config.show_playback_panel !== false,
    };
  }

  _canShowStoragePanel(storage = {}, dvr = {}, camAttrs = {}) {
    const caps = this._storageCapabilities(storage, dvr, camAttrs);
    if (caps.storagePresent === false) return false;
    if (caps.storageInfoSupported === false && caps.storageHddCapsSupported === false) return false;
    return this.config.show_storage_info !== false;
  }

  _canShowPlaybackControls(storage = {}, dvr = {}, camAttrs = {}) {
    return this._resolvePlaybackCapability(storage, dvr, camAttrs).controlsEnabled;
  }

  _buildCapabilityNotices(camAttrs = {}, storage = {}, dvr = {}) {
    const notices = [];
    const caps = this._storageCapabilities(storage, dvr, camAttrs);
    const ptzCapabilityMode = String(camAttrs.ptz_capability_mode || "").trim();
    const ptzImplementation = String(camAttrs.ptz_implementation || "").trim();
    const ptzUnsupportedReason = String(camAttrs.ptz_unsupported_reason || "").trim();
    const ptzSupported = camAttrs.ptz_supported === true;

    if (!ptzSupported && (ptzCapabilityMode || ptzImplementation || ptzUnsupportedReason)) {
      notices.push({
        icon: 'mdi:axis-arrow-lock',
        title: 'PTZ controls hidden',
        text: ptzUnsupportedReason || "The recorder has not reported compatible movement controls for this camera.",
      });
    }

    if (caps.storagePresent === false || (caps.storageInfoSupported === false && caps.storageHddCapsSupported === false)) {
      let reason = 'Storage details are hidden because the device does not expose supported HDD information.';
      if (caps.storagePresent === false) reason = 'Storage details are hidden because no HDD or recording media is detected on this device.';
      notices.push({
        icon: 'mdi:harddisk-remove',
        title: 'Storage hidden',
        text: reason,
      });
    }

    return notices;
  }

  renderCapabilityBanner(camAttrs = {}, storage = {}, dvr = {}) {
    const notices = this._buildCapabilityNotices(camAttrs, storage, dvr);
    if (!notices.length) return '';
    return `
      <div class="hik-capability-banner">
        ${notices.map((notice) => `
          <div class="hik-capability-banner-item">
            <ha-icon icon="${notice.icon}"></ha-icon>
            <div>
              <b>${this.escapeHtml(notice.title || 'Capability note')}</b>
              <span>${this.escapeHtml(notice.text || '')}</span>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  }

  summarizeStorage(attrs = {}, stateObj = null) {
    const metric = value => value != null && value !== "" && Number.isFinite(Number(value)) && Number(value) >= 0
      ? Number(value) : null;
    const sourceHdds = Array.isArray(attrs.hdds) ? attrs.hdds : [];
    const hdds = sourceHdds.map((disk, index) => {
      const capacityMb = metric(disk.capacity_mb ?? disk.capacity);
      const free = metric(disk.free_space_mb ?? disk.freeSpace);
      const inconsistent = capacityMb != null && free != null && free > capacityMb;
      const freeMb = inconsistent ? null : free;
      const usedMb = inconsistent ? null : metric(disk.used_space_mb) ??
        (capacityMb != null && freeMb != null ? capacityMb - freeMb : null);
      const status = disk.status || "unknown";
      return {
        ...disk,
        id: disk.id || String(index + 1),
        name: disk.name || disk.hddName || `HDD ${index + 1}`,
        type: disk.type || disk.hddType || "Disk",
        status,
        health_color: this.normalizeDiskHealth(status),
        capacity_mb: capacityMb,
        free_space_mb: freeMb,
        used_space_mb: usedMb,
        capacity_text: this.formatStorageSize(capacityMb),
        free_text: this.formatStorageSize(freeMb),
        used_text: this.formatStorageSize(usedMb),
      };
    });
    const disks = Number(this.pickValue(attrs, ["disk_count", "hdd_count", "drives", "storage_disks"], hdds.length || 0)) || hdds.length;
    const total = (key, aliases) => {
      if (!hdds.length) return metric(this.pickValue(attrs, aliases, null));
      if (hdds.length !== disks || hdds.some(disk => disk[key] == null)) return null;
      return hdds.reduce((sum, disk) => sum + disk[key], 0);
    };
    const totalRaw = total("capacity_mb", ["total_capacity_mb", "storage_total", "total_capacity", "capacity_total", "hdd_total", "disk_total"]);
    let usedRaw = total("used_space_mb", ["used_capacity_mb", "storage_used", "capacity_used", "hdd_used", "disk_used"]);
    let freeRaw = total("free_space_mb", ["free_capacity_mb", "storage_free", "free_capacity", "capacity_free", "hdd_free", "disk_free"]);
    if (totalRaw != null && freeRaw != null && freeRaw > totalRaw) {
      freeRaw = usedRaw = null;
    }
    const failedDisks = Number(this.pickValue(attrs, ["failed_disks"], hdds.filter((disk) => disk.health_color === "red").length || 0)) || 0;
    const warningDisks = hdds.filter((disk) => disk.health_color === "yellow").length;
    const diskMode = this.humanizeDiskMode(this.pickValue(attrs, ["disk_mode"], "-"));
    const reported = String(attrs.storage_health || "").trim().toLowerCase();
    const complete = disks > 0 && hdds.length === disks && attrs.storage_info_supported !== false
      && hdds.every(disk => disk.health_color === "green");
    let health = "Unknown";
    if (failedDisks > 0 || hdds.some(disk => disk.health_color === "red")
        || this.normalizeDiskHealth(reported) === "red") health = "Critical";
    else if (this.normalizeDiskHealth(reported) === "yellow" || (!reported && warningDisks)) health = "Warning";
    else if (this.normalizeDiskHealth(reported) === "green" || (!reported && complete)) health = "Healthy";
    return {
      total: this.formatStorageSize(totalRaw),
      used: this.formatStorageSize(usedRaw),
      free: this.formatStorageSize(freeRaw),
      totalRaw,
      usedRaw,
      freeRaw,
      disks,
      diskMode,
      health,
      hdds,
      storageInfoSupported: attrs.storage_info_supported === true,
      storageHddCapsSupported: attrs.storage_hdd_caps_supported === true,
      storageExtraCapsSupported: attrs.storage_extra_caps_supported === true,
      storagePresent: attrs.storage_present === true,
      playbackSupported: attrs.playback_supported === true,
    };
  }


  _supportsTalkback() {
    if (!this.isConnected || !this._hass?.user?.is_admin || !this._hass.callWS ||
        this._hass.connection?.connected === false || this.getPlaybackState().requestBusy ||
        this.config.show_talkback === false || this._gridMode || this._playbackOverlayVisible) return false;
    const camera = this.getEntity(this.selectedCamera?.camera_entity);
    const a = camera?.attributes;
    return this._cameraAvailable(camera) && !!a.identity_revision && !a.playback_active &&
      a.talkback_supported === true && ["g.711ulaw","g.711alaw"].includes(a.talkback_codec);
  }

  _getTalkMode() {
    if (this._talkModeOverride) return this._talkModeOverride;
    return String(this.config.talk_mode || "hold").toLowerCase() === "toggle" ? "toggle" : "hold";
  }

  _currentVoiceTarget(tx) {
    const h = this._hass;
    const state = h?.states?.[tx.id];
    const a = state?.attributes;
    return h?.user?.is_admin && h.callWS && h.connection === tx.connection &&
      h.connection?.connected !== false && this._selectedKey === tx.key &&
      this._cameraAvailable(state) && !a.playback_active && a.talkback_supported === true &&
      a.identity_revision === tx.revision && a.talkback_codec === tx.codec;
  }

  _chooseTalkMode(mode) {
    if (this._talkRequested || this._talkHoldActive || !["hold","toggle"].includes(mode) ||
        mode === this._getTalkMode()) return;
    this._talkModeOverride = mode;
    this._queueRender();
  }

  _clampMeter(value, multiplier = 1) {
    return Math.max(0, Math.min(1, Number(value || 0) * multiplier));
  }

  _setMeterVisual(kind, level, peak) {
    const safeKind = kind === "mic" ? "mic" : "speaker";
    const meter = this.querySelector(`.hik-audio-meter-fill[data-meter="${safeKind}"]`);
    const marker = this.querySelector(`.hik-audio-meter-peak[data-meter="${safeKind}"]`);
    const percent = `${Math.round(this._clampMeter(level) * 100)}%`;
    const peakPercent = `${Math.round(this._clampMeter(peak) * 100)}%`;
    if (meter) meter.style.setProperty("--hik-audio-level", percent);
    if (marker) marker.style.setProperty("--hik-audio-peak", peakPercent);
    if (meter && safeKind === "speaker") {
      for (const [key,value] of [["level",percent],["peak",peakPercent]]) {
        const label = this.querySelector(`[data-speaker-reading="${key}"]`);
        if (label && label.textContent !== value) label.textContent = value;
      }
    }
  }

  _sampleAnalyserPeak(analyser) {
    if (!analyser) return 0;
    const data = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i += 1) {
      const value = Math.abs(data[i] - 128) / 128;
      if (value > peak) peak = value;
    }
    return peak;
  }

  _getVideoVolumeFraction() {
    return Math.max(0, Math.min(1, Number(this._volume || 0) / 100));
  }

  _getAudioBoostMultiplier() {
    return Math.max(1, Math.min(3, Number(this._audioBoost || 100) / 100));
  }

  _teardownAudioGraph() {
    this._stopSpeakerMeter();
    if (this._audioGraph?.source) {
      try { this._audioGraph.source.disconnect(); } catch (err) {}
    }
    if (this._audioGraph?.analyser) {
      try { this._audioGraph.analyser.disconnect(); } catch (err) {}
    }
    if (this._audioGraph?.gain) {
      try { this._audioGraph.gain.disconnect(); } catch (err) {}
    }
    if (this._audioGraph?.context) {
      try { this._audioGraph.context.close(); } catch (err) {}
    }
    this._audioGraph = null;
    this._audioGraphElement = null;
  }

  _teardownTalkAudioGraph() {
    if (this._micMeterRaf) {
      cancelAnimationFrame(this._micMeterRaf);
      this._micMeterRaf = null;
    }
    if (this._talkAudioGraph?.source) {
      try { this._talkAudioGraph.source.disconnect(); } catch (err) {}
    }
    if (this._talkAudioGraph?.analyser) {
      try { this._talkAudioGraph.analyser.disconnect(); } catch (err) {}
    }
    if (this._talkAudioGraph?.context) {
      try { this._talkAudioGraph.context.close(); } catch (err) {}
    }
    this._talkAudioGraph = null;
    this._micMeterLevel = 0;
    this._micMeterPeak = 0;
    this._setMeterVisual("mic", 0, 0);
  }

  _findNestedMediaElement(root) {
    if (!root) return null;
    if (typeof root.matches === "function" && (root.matches("video") || root.matches("audio"))) return root;
    if (typeof root.querySelector === "function") {
      const direct = root.querySelector("video, audio");
      if (direct) return direct;
    }
    const nodes = root.children ? Array.from(root.children) : [];
    for (const node of nodes) {
      if (node.shadowRoot) {
        const nested = this._findNestedMediaElement(node.shadowRoot);
        if (nested) return nested;
      }
      const nested = this._findNestedMediaElement(node);
      if (nested) return nested;
    }
    return null;
  }


  _scheduleMediaAudioSync(delay = 0) {
    if (this._gridMode) return;
    const runner = () => this._syncMediaAudio();
    if (delay > 0) {
      setTimeout(runner, delay);
      return;
    }
    requestAnimationFrame(runner);
  }

  _observeMediaElement(host) {
    if (this._mediaSyncObserver) {
      try { this._mediaSyncObserver.disconnect(); } catch (err) {}
    }
    this._mediaSyncObserver = null;
    if (this._gridMode) return;
    if (!host || typeof MutationObserver === "undefined") return;

    const sync = () => this._syncMediaAudio();
    this._mediaSyncObserver = new MutationObserver(() => sync());
    try {
      this._mediaSyncObserver.observe(host, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["src", "srcObject", "muted", "volume", "autoplay", "playsinline"]
      });
    } catch (err) {
      this._mediaSyncObserver = null;
      return;
    }

    this._scheduleMediaAudioSync(0);
    this._scheduleMediaAudioSync(150);
    this._scheduleMediaAudioSync(500);
    this._scheduleMediaAudioSync(1200);
  }


  _stopSpeakerMeter() {
    window.clearTimeout(this._speakerMeterTimer);
    this._speakerMeterTimer = null;
    this._audioMeterLevel = this._audioMeterPeak = 0;
    this._setMeterVisual("speaker", 0, 0);
  }

  _updateAudioMeter() {
    if (!this._audioGraph?.analyser || !this._speakerEnabled) return;
    try {
      const livePeak = this._sampleAnalyserPeak(this._audioGraph.analyser);
      this._audioMeterLevel = this._clampMeter(livePeak, 2.2);
      this._audioMeterPeak = Math.max(this._audioMeterLevel, this._audioMeterPeak * 0.93);
      this._setMeterVisual("speaker", this._audioMeterLevel, this._audioMeterPeak);
    } catch (err) {
      this._audioMeterLevel = 0;
      this._audioMeterPeak = 0;
      this._setMeterVisual("speaker", 0, 0);
    }
    this._speakerMeterTimer = window.setTimeout(() => this._updateAudioMeter(), 100);
  }

  _updateTalkAudioMeter() {
    if (!this._talkAudioGraph?.analyser) return;
    try {
      const livePeak = this._sampleAnalyserPeak(this._talkAudioGraph.analyser);
      this._micMeterLevel = this._clampMeter(livePeak, 2.4);
      this._micMeterPeak = Math.max(this._micMeterLevel, this._micMeterPeak * 0.9);
      this._setMeterVisual("mic", this._micMeterLevel, this._micMeterPeak);
    } catch (err) {
      this._micMeterLevel = 0;
      this._micMeterPeak = 0;
      this._setMeterVisual("mic", 0, 0);
    }
    this._micMeterRaf = requestAnimationFrame(() => this._updateTalkAudioMeter());
  }

  _ensureTalkAudioGraph(stream) {
    if (!stream?.getAudioTracks?.().length) {
      this._teardownTalkAudioGraph();
      return;
    }
    if (this._talkAudioGraph?.stream === stream) {
      this._syncTalkAudioGraphState();
      return;
    }
    this._teardownTalkAudioGraph();
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const context = new AudioCtx();
      const source = context.createMediaStreamSource(stream);
      const gain = context.createGain();
      const analyser = context.createAnalyser();
      const destination = context.createMediaStreamDestination();
      analyser.fftSize = 256;
      source.connect(gain);
      gain.connect(analyser);
      gain.connect(destination);
      this._talkAudioGraph = { context, source, gain, analyser, destination, stream };
      this._syncTalkAudioGraphState();
      if (context.state === "suspended") context.resume().catch(() => {});
      this._updateTalkAudioMeter();
    } catch (err) {
      this._teardownTalkAudioGraph();
    }
  }

  async _ensureAudioGraph(mediaElement) {
    if (this._audioGraphElement && this._audioGraphElement !== mediaElement) this._teardownAudioGraph();
    if (!this._speakerEnabled || !mediaElement?.captureStream ||
        (this._audioGraphElement === mediaElement && this._audioGraph)) {
      this._syncAudioGraphState(mediaElement);
      return;
    }
    this._teardownAudioGraph();
    try {
      const stream = mediaElement.captureStream();
      if (!stream || !stream.getAudioTracks().length) {
        this._applyAudioFallback(mediaElement);
        return;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        this._applyAudioFallback(mediaElement);
        return;
      }
      const context = new AudioCtx();
      const source = context.createMediaStreamSource(stream);
      const gain = context.createGain();
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      source.connect(gain);
      gain.connect(analyser);
      analyser.connect(context.destination);
      this._audioGraph = { context, source, gain, analyser };
      this._audioGraphElement = mediaElement;
      this._syncAudioGraphState(mediaElement);
    } catch (err) {
      this._teardownAudioGraph();
      this._applyAudioFallback(mediaElement);
    }
  }

  _applyAudioFallback(mediaElement) {
    if (!mediaElement) return;
    mediaElement.muted = !this._speakerEnabled || (this._talkRequested && this.config.mute_during_talk !== false);
    mediaElement.volume = this._getVideoVolumeFraction();
  }

  _syncAudioGraphState(mediaElement = this._audioGraphElement) {
    if (!this._audioGraph?.gain || !mediaElement) {
      this._applyAudioFallback(mediaElement);
      return;
    }
    const audible = this._speakerEnabled && !(this._talkRequested && this.config.mute_during_talk !== false);
    const gainValue = audible ? this._getVideoVolumeFraction() * this._getAudioBoostMultiplier() : 0;
    if (audible && this._speakerMeterTimer == null) this._updateAudioMeter();
    if (!audible && this._speakerMeterTimer != null) this._stopSpeakerMeter();
    this._audioGraph.gain.gain.value = gainValue;
    mediaElement.volume = 0;
    mediaElement.muted = true;
    this._pushAudioDebug("speaker_sync", {
      enabled: this._speakerEnabled,
      gain: Number(gainValue || 0),
      graphState: this._audioGraph?.context?.state || "none"
    });
    if (this._audioGraph.context?.state === "suspended" && this._speakerEnabled) {
      this._audioGraph.context.resume().catch(() => {});
    }
  }

  _routeSpeaker(media) {
    // Use one output path. Direct element audio is the fallback when
    // captureStream has no audio track or Web Audio is unavailable.
    this._ensureAudioGraph(media).catch(() => {});
    if (media && this._speakerEnabled && media.paused && !this._talkRequested) {
      try { media.play?.()?.catch?.(() => {}); } catch {}
    }
  }

  _syncMediaAudio() {
    if (this._gridMode || this._speakerSyncQueued) return;
    this._speakerSyncQueued = true;
    requestAnimationFrame(() => {
      this._speakerSyncQueued = false;
      if (this.isConnected === false || this._gridMode) return;
      const media = this._findNestedMediaElement(this.querySelector("#hikvision-video-host"));
      if (media) this._routeSpeaker(media);
    });
  }

  _setSpeakerEnabled(enabled) {
    this._speakerEnabled = Boolean(enabled);
    if (!this._gridMode) {
      const media = this._findNestedMediaElement(this.querySelector("#hikvision-video-host"));
      this._pushAudioDebug("speaker_toggle", {
        enabled:this._speakerEnabled, hasGraph:!!this._audioGraph, hasMedia:!!media
      });
      // Apply mute synchronously, even while the video element is being replaced.
      this._routeSpeaker(media || this._audioGraphElement);
    }
    this.render();
  }

  _setVolume(value) {
    this._volume = Math.max(0, Math.min(100, Number(value) || 0));
    if (!this._gridMode) this._syncAudioGraphState(this._audioGraphElement ||
      this._findNestedMediaElement(this.querySelector("#hikvision-video-host")));
    const label = this.querySelector(".hik-volume-value");
    if (label) label.textContent = `${Math.round(this._volume)}%`;
    for (const id of ["#hik-volume","#hik-volume-overlay"]) {
      const input = this.querySelector(id);
      if (input && Number(input.value) !== this._volume) input.value = this._volume;
    }
  }

  _setAudioBoost(value) {
    this._audioBoost = Math.max(100, Math.min(300, Number(value) || 100));
    this._syncAudioGraphState();
    const label = this.querySelector(".hik-boost-value");
    if (label) label.textContent = `${(this._audioBoost / 100).toFixed(1)}×`;
  }

  _setMicVolume(value) {
    this._micVolume = Math.max(0, Math.min(200, Number(value) || 100));
    this._syncTalkAudioGraphState();
    const label = this.querySelector(".hik-mic-volume-value");
    if (label) label.textContent = `${Math.round(this._micVolume)}%`;
  }

  _syncTalkAudioGraphState() {
    if (!this._talkAudioGraph?.gain) return;
    this._talkAudioGraph.gain.gain.value = Math.max(0, Number(this._micVolume || 100) / 100);
  }

  _endVoice(tx, reason = "") {
    if (tx !== this._voice) return;
    this._stopTalkbackDirect();
    if (reason) this._voiceError = {key:tx.key, reason};
    if (!this.isConnected) return;
    this._syncAudioGraphState(this._audioGraphElement || this._findNestedMediaElement(this.querySelector("#hikvision-video-host")));
    this._queueRender();
  }

  async _setTalkActive(enable) {
    if (!enable || !this._supportsTalkback()) {
      if (this._voice) this._endVoice(this._voice);
      else {
        this._talkRequested = this._talkLatched = false;
        this._detachTalkReleaseListeners();
      }
      return;
    }
    if (this._voice) return;
    const hass = this._hass, key = this._selectedKey;
    const id = this.selectedCamera.camera_entity;
    const attrs = this.getEntity(id).attributes;
    const tx = this._voice = {key, id, revision:attrs.identity_revision, connection:hass.connection, pending:0, codec:attrs.talkback_codec};
    this._voiceError = null;
    this._talkRequested = true;
    this._clearMiniCameraCycleTimer();
    const stop = reason => this._endVoice(tx,reason);
    // Listen on the window itself, never capture blur from child controls.
    tx.blur = () => stop("Talk stopped · window lost focus");
    tx.visibility = () => { if (document.hidden) stop("Talk stopped · tab hidden"); };
    window.addEventListener("blur",tx.blur);
    document.addEventListener("visibilitychange",tx.visibility);
    tx.timeout = window.setTimeout(() => stop("Talk ended after 60 seconds"),60000);
    let stage = "microphone";
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
        stop("Talk needs HTTPS and browser microphone support");
        return;
      }
      const target = {type:"ha_hikvision_bridge/talk",entity_id:id,revision:attrs.identity_revision,
        session:crypto.randomUUID()};
      tx.send = async (action,audio) => hass.callWS({...target,action,...(audio ? {audio} : {})});
      this._syncAudioGraphState(this._audioGraphElement || this._findNestedMediaElement(this.querySelector("#hikvision-video-host")));
      this._queueRender();
      tx.context = new AudioContext({sampleRate:8000});
      if (tx.context.sampleRate !== 8000) throw new Error("Unsupported microphone sample rate");
      const stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true},video:false});
      if (tx !== this._voice) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      this._talkStream = stream;
      stream.getAudioTracks()[0].onended = () => stop("Microphone disconnected · check your input device");
      stage = "processor";
      const module = URL.createObjectURL(new Blob([`
        class VoiceBlocks extends AudioWorkletProcessor {
          constructor() { super(); this.block = new Float32Array(1024); this.offset = 0; }
          process(inputs) {
            const samples = inputs[0]?.[0];
            if (samples) for (const sample of samples) {
              this.block[this.offset++] = sample;
              if (this.offset === this.block.length) {
                this.port.postMessage(this.block);
                this.offset = 0;
              }
            }
            return true;
          }
        }
        registerProcessor("hik-voice", VoiceBlocks);
      `],{type:"text/javascript"}));
      try { await tx.context.audioWorklet.addModule(module); }
      finally { URL.revokeObjectURL(module); }
      if (tx !== this._voice) return;
      await tx.context.resume();
      if (tx !== this._voice) return;
      stage = "recorder";
      const reply = await tx.send("start");
      if (tx !== this._voice) { await tx.send("stop"); return; }
      tx.opened = true;
      if (reply.codec !== tx.codec) return stop("Talk stopped · camera audio format changed");
      stage = "processor";
      tx.source = tx.context.createMediaStreamSource(stream);
      tx.node = new AudioWorkletNode(tx.context,"hik-voice",{channelCount:1,channelCountMode:"explicit"});
      tx.node.onprocessorerror = () => stop("Microphone processing failed");
      tx.node.port.onmessage = ({data}) => {
        if (tx !== this._voice) return;
        if (tx.connection?.connected === false) { stop("Talk connection lost"); return; }
        if (tx.pending >= 3) { stop("Talk stopped · connection too slow"); return; }
        tx.pending++;
        tx.send("audio",hikEncodeVoice(data,tx.codec)).catch(() => stop("Talk connection lost"))
          .finally(() => tx.pending--);
      };
      // The worklet writes no output samples. There is no local mic loopback.
      tx.source.connect(tx.node);
      tx.node.connect(tx.context.destination);
      this._talkActive = true;
      this._queueRender();
    } catch (err) {
      // Browser and recorder exception text may contain private device data.
      if (stage === "recorder") {
        stop(err?.code === "not_found" ? "Camera changed · select the camera again" :
          err?.code === "unauthorized" ? "Talk requires administrator access" :
          err?.code === "talk_mapping" ? "Could not verify the camera speaker route · check the recorder mapping" :
          err?.code === "talk_busy" ? "Speaker in use · end the other Talk session and retry" :
          err?.code === "talk_open" ? "Recorder rejected the speaker connection" :
          err?.code === "talk_upload" ? "Recorder refused the audio stream" :
          "Cannot open the camera speaker · check the recorder and other Talk sessions");
      } else if (stage === "processor") {
        stop("Microphone processing failed · check browser audio support");
      } else {
        stop(err?.name === "NotAllowedError" ? "Microphone permission denied · check site permissions" :
          err?.name === "NotFoundError" ? "No microphone found · connect an input device" :
          "Cannot open the microphone · check your input device and other apps");
      }
    }
  }

  _handleTalkButtonDown(ev) {
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    if (this._getTalkMode() === "toggle") return;
    if (ev?.button != null && ev.button !== 0) return;
    if (this._talkHoldActive) return;
    // Capture on the stable video container. Sensor updates can replace its buttons.
    this._attachTalkReleaseListeners(this.querySelector(".hik-video-block"), ev);
    this._talkHoldActive = true;
    this._setTalkActive(true).catch(() => {});
  }

  _handleTalkButtonUp(ev) {
    ev?.preventDefault?.();
    ev?.stopPropagation?.();
    if (this._getTalkMode() === "toggle") return;
    if (!this._talkHoldActive && !this._talkRequested && !this._talkActive) return;
    if (this._voice && (!this._talkActive || ev?.type === "pointercancel" ||
        ev?.type === "touchcancel" || ev?.type === "lostpointercapture")) {
      this._endVoice(this._voice, ev?.type === "pointerup" || ev?.type === "keyup" ||
        ev?.type === "mouseup" || ev?.type === "touchend"
          ? "Released before Mic live · hold longer or use Tap"
          : "Talk interrupted · try Tap if you cannot keep holding");
      return;
    }
    this._detachTalkReleaseListeners();
    this._setTalkActive(false).catch(() => {});
  }

  _bindHoldTalkButton(button) {
    if (!button) return;
    const down = (ev) => this._handleTalkButtonDown(ev);
    const suppress = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    };

    if (window.PointerEvent) {
      button.onpointerdown = down;
    } else {
      button.onmousedown = down;
      button.ontouchstart = down;
    }
    button.onclick = suppress;
    button.onkeydown = ev => {
      if (!ev.repeat && [" ", "Enter"].includes(ev.key)) down(ev);
    };
    button.oncontextmenu = suppress;
    button.style.touchAction = "none";
    button.style.userSelect = "none";
  }

  _handleTalkToggle(ev) {
    ev.preventDefault();
    if (this._getTalkMode() !== "toggle") return;
    this._talkLatched = !this._talkLatched;
    this._setTalkActive(this._talkLatched).catch(() => {});
  }


  _getAudioSentinelState(refs = {}) {
    const streamStatusEntity = refs.audioStreamStatus ? this.getEntity(refs.audioStreamStatus) : null;
    const labelEntity = refs.audioClassifierLabel ? this.getEntity(refs.audioClassifierLabel) : null;
    const confEntity = refs.audioClassifierConfidence ? this.getEntity(refs.audioClassifierConfidence) : null;
    const thresholdEntity = refs.audioClassifierThreshold ? this.getEntity(refs.audioClassifierThreshold) : null;
    const levelEntity = refs.audioLevel ? this.getEntity(refs.audioLevel) : null;
    const peakEntity = refs.audioPeak ? this.getEntity(refs.audioPeak) : null;
    const lastEventEntity = refs.audioLastEvent ? this.getEntity(refs.audioLastEvent) : null;
    const gunshotEntity = refs.audioGunshot ? this.getEntity(refs.audioGunshot) : null;
    const lastGunshotEntity = refs.audioLastGunshot ? this.getEntity(refs.audioLastGunshot) : null;
    const enabledEntity = refs.audioEnabled ? this.getEntity(refs.audioEnabled) : null;
    const classifierEnabledEntity = refs.audioClassifierEnabled ? this.getEntity(refs.audioClassifierEnabled) : null;
    const attrs = streamStatusEntity?.attributes || {};
    const streamStatus = String(streamStatusEntity?.state || attrs.native_stream_status || "unavailable");
    const last = Date.parse(attrs.native_stream_last_audio);
    const started = Date.parse(attrs.native_stream_started_at);
    // Frame and sample totals survive a restart. They cannot prove current input.
    const received = Number.isFinite(last) && (!Number.isFinite(started) || last >= started);
    const recent = received && Math.abs(Date.now() - last) <= 15000;
    const receiving = streamStatus === "running" && recent && attrs.enabled !== false;
    const classifierEnabled = typeof attrs.classifier_enabled === "boolean"
      ? attrs.classifier_enabled : classifierEnabledEntity?.state === "on";
    const fallback = attrs.classifier_runtime_backend === "signal_heuristic" &&
      attrs.classifier_runtime_status === "error";
    const inputStatus = streamStatus === "running" ?
      (attrs.enabled === false ? "Capture disabled" : receiving ? "Receiving audio" :
       received ? "No recent audio" : "Waiting for audio") :
      ({starting:"Starting", stopped:"Stopped", idle:"Idle", error:"Stream error"})[streamStatus] || "Status unavailable";
    const runtime = !classifierEnabled ? "Off" : !receiving ? "Waiting for audio" :
      fallback ? "Heuristic fallback" : attrs.classifier_runtime_status === "error" ? "Classifier error" :
      attrs.classifier_runtime_status === "running" ? "Classifying" :
      attrs.classifier_runtime_status !== "ready" ? "Waiting for analysis" :
      attrs.classifier_runtime_backend === "yamnet" ? "YAMNet" : "Heuristic";
    return {
      streamStatus, receiving, inputStatus, runtime, freshUntil:last + 15000,
      streamActive: ["running","starting"].includes(streamStatus) || attrs.native_stream_active === true,
      fallback: fallback && receiving && classifierEnabled,
      streamError: ["idle","stopped"].includes(streamStatus) ? "" : attrs.native_stream_error || "",
      streamProfile: attrs.native_stream_profile || "active",
      streamSource: attrs.native_stream_source || "-",
      framesIngested: Number(attrs.frames_ingested || 0),
      sampleCount: Number(attrs.sample_count || 0),
      lastAudio: attrs.native_stream_last_audio || "",
      label: labelEntity?.state && !["unknown","unavailable"].includes(labelEntity.state) ? labelEntity.state : "-",
      confidence: Number(confEntity?.state || 0),
      threshold: Number(thresholdEntity?.state || attrs.classifier_threshold || 0),
      level: Number(levelEntity?.state || 0),
      peak: Number(peakEntity?.state || 0),
      lastEvent: lastEventEntity?.state && lastEventEntity.state !== "unknown" ? lastEventEntity.state : "-",
      gunshotActive: gunshotEntity?.state === "on",
      lastGunshot: lastGunshotEntity?.state && lastGunshotEntity.state !== "unknown" ? lastGunshotEntity.state : "",
      enabled: enabledEntity?.state === "on",
      classifierEnabled,
      calibrationProfile: attrs.calibration_profile || "balanced",
      calibrationScore: Number(attrs.calibration_score || 0),
      classifierAccepted: receiving && classifierEnabled && (attrs.classifier_current ?? attrs.last_classifier_accepted) === true,
    };
  }

  _sentinelStatusTone(status = "") {
    const normalized = String(status || "").toLowerCase();
    if (normalized === "running") return "good";
    if (normalized === "starting") return "primary";
    if (normalized === "error") return "warn";
    return "neutral";
  }

  async _callAudioSentinelService(service, data = {}) {
    if (!this._hass) return;
    const cam = this.selectedCamera;
    if (!cam) return;
    const payload = { ...data, ...this._channelTarget(cam) };
    if (service === "audio_sentinel") {
      return this._hass.callService("ha_hikvision_bridge", service, {
        entry_id:payload.entry_id,
        ...(data.enabled == null ? {} : {enabled:data.enabled === true}),
        ...(data.sounds == null ? {} : {sounds:data.sounds}),
        ...(data.sound_profiles == null ? {} : {sound_profiles:data.sound_profiles}),
        ...(data.channels == null ? {} : {channels:data.channels})
      });
    }
    if (service === "audio_capture_clip") {
      const result = await this._hass.callService("ha_hikvision_bridge", service, payload, undefined, false, true);
      return result?.response ?? result;
    }
    return this._hass.callService("ha_hikvision_bridge", service, payload);
  }

  async _requestClipSummary() {
    const cam = this.selectedCamera;
    if (!cam) return;
    const key = this._cameraKey(cam);
    const request = this._clipSummary = { key, text: "Reading clip statistics…" };
    try {
      const summary = await this._callAudioSentinelService("audio_capture_clip");
      if (!Number.isFinite(summary?.seconds) || !Number.isFinite(summary?.samples)) {
        request.text = "No clip statistics returned.";
      } else {
        request.text = `${summary.seconds.toFixed(2)} s · ${summary.samples} samples · ${summary.frames} frames · ${summary.sample_rate} Hz`;
      }
    } catch {
      request.text = "Clip summary unavailable. Check administrator access and the recorder connection.";
    }
    if (this._clipSummary === request && this._selectedKey === key) this.render();
  }

  // The recorder publishes only its latest detection in state. Listen for events
  // too, so two cameras hearing sounds together can both show a caption.
  _listenForSounds(connection) {
    if (this._soundSubscription?.connection === connection) return;
    this._soundSubscription?.stop?.();
    this._soundSubscription = null;
    if (!connection?.subscribeEvents) return;
    const sub = this._soundSubscription = {connection};
    const receive = ({data, time_fired}) => {
      if (sub !== this._soundSubscription || !data?.sentinel) return;
      const camera = this.cameras.find(c => c.entry_id === data.entry_id && String(c.channel) === String(data.channel));
      if (camera && this._rememberSound(camera, data, Date.parse(time_fired))) this._queueRender(true);
    };
    connection.subscribeEvents(receive, "ha_hikvision_bridge_audio_detected").then(stop => {
      if (this._soundSubscription === sub) sub.stop = stop;
      else stop();
    }).catch(() => { /* State updates still supply the most recent detection. */ });
  }

  _rememberSound(cam, event, at) {
    const now = Date.now();
    if (!event?.label || !Number.isFinite(at) || at > now + 1000 || now - at >= 8000) return false;
    const key = this._cameraKey(cam);
    this._sounds ??= new Map();
    if (this._sounds.get(key)?.at >= at) return false;
    const label = String(event.label).replaceAll("_", " ").trim();
    const score = Number(event.confidence);
    this._sounds.set(key, {at, label:label.charAt(0).toUpperCase()+label.slice(1),
      confidence:Number.isFinite(score) && score >= 0 && score <= 1 ? Math.round(score * 100) + "%" : ""});
    return true;
  }

  _syncSounds(cameras, cam, refs) {
    const enabled = this.config.show_audio_sentinel !== false;
    this._listenForSounds(enabled && cam && this.isConnected ? this._hass.connection : null);
    window.clearTimeout(this._soundTimer);
    if (!enabled || !cam) {
      this._sounds?.clear();
      return;
    }
    const seen = new Set();
    for (const source of this._gridMode ? cameras : [cam]) {
      if (seen.has(source.entry_id)) continue;
      const id = source.entry_id === cam.entry_id ? refs.audioStreamStatus :
        this.findEntityForChannel(source.channel, "audio_stream_status", source);
      const status = this.getEntity(id)?.attributes;
      if (!status || typeof status.sentinel_enabled !== "boolean") continue;
      seen.add(source.entry_id);
      const last = status.sentinel_last;
      for (const target of cameras) {
        if (target.entry_id !== source.entry_id) continue;
        if (!status.sentinel_enabled || (Array.isArray(status.sentinel_channels) &&
            !status.sentinel_channels.includes(String(target.channel)))) this._sounds?.delete(this._cameraKey(target));
        else if (last && String(last.channel) === String(target.channel))
          this._rememberSound(target, last, Number(last.timestamp)*1000);
      }
    }
    if (!this._sounds?.size) return;
    const now = Date.now();
    let next = Infinity;
    for (const [key,sound] of this._sounds) {
      const remaining = sound.at + 8000 - now;
      if (remaining <= 0) this._sounds.delete(key);
      else next = Math.min(next,remaining);
    }
    if (this.isConnected && Number.isFinite(next)) this._soundTimer = window.setTimeout(() => {
      if (this.isConnected) this.render(true);
    }, next + 1);
  }

  _soundCaption(cam) {
    const sound = this._sounds?.get(this._cameraKey(cam));
    return sound ? `<div class="hc-sound" role="status"><ha-icon icon="mdi:waveform"></ha-icon>
      <strong>${this.escapeHtml(sound.label)}</strong><span>${sound.confidence}</span></div>` : "";
  }

  _microphones(status, channels, missing) {
    const selected = this.selectedCamera;
    if (!selected?.entry_id) return "";
    const listening = new Set(channels.map(String));
    const available = Array.isArray(status.sentinel_available) ? status.sentinel_available.map(String) : [];
    const inputs = new Map([...available,...listening,...missing.map(String)].map(ch => [ch,{}]));
    this.cameras.forEach((camera,index) => {
      if (camera.entry_id !== selected.entry_id) return;
      const ch = String(camera.channel);
      inputs.set(ch, {camera,index});
    });
    // Index just this recorder's audio sensors once. Camera IDs and channel
    // numbers can repeat across recorders, and video can be unavailable.
    for (const [id,entity] of this._renderPass?.audioEntries ?? Object.entries(this._hass.states)) {
      const {bridge_role:role,channel} = entity.attributes || {};
      if (!id.startsWith("sensor.") || channel == null ||
          !["audio_level","audio_peak","audio_native_stream_status","sentinel_today"].includes(role) ||
          this._entryForEntity(id) !== selected.entry_id) continue;
      const ch = String(channel);
      const row = inputs.get(ch) || {};
      row[role] = role in row ? null : id;
      inputs.set(ch,row);
    }
    const percent = id => {
      const value = this.getEntity(id)?.state;
      return value != null && String(value).trim() && Number.isFinite(Number(value))
        ? Math.max(0,Math.min(100,Math.round(Number(value)))) : null;
    };
    let expiry = Infinity;
    const rows = [...inputs].sort(([a],[b]) => a.localeCompare(b,undefined,{numeric:true})).map(([ch,row]) => {
      const {camera,index} = row;
      const source = this.getEntity(row.audio_native_stream_status);
      const last = Date.parse(source?.attributes?.native_stream_last_audio);
      const started = Date.parse(source?.attributes?.native_stream_started_at);
      const stale = Number.isFinite(last) && (last < started || Math.abs(Date.now()-last) >= 15000);
      const included = !Array.isArray(status.sentinel_channels) || status.sentinel_channels.map(String).includes(ch);
      const ready = included && status.sentinel_enabled && listening.has(ch) && source?.state === "running" && !stale && source.attributes?.enabled !== false;
      if (ready && Number.isFinite(last)) expiry = Math.min(expiry,last+15000);
      const level = ready ? percent(row.audio_level) : null;
      const peak = ready ? percent(row.audio_peak) : null;
      const individual = (!included || !status.sentinel_enabled) && ["starting","running","stopping"].includes(source?.state);
      const count = this._soundSummary(row.sentinel_today)?.sentinel_days[0]?.count;
      const state = individual ? "Individual session" : !included ? "Excluded" : !status.sentinel_enabled ? "Off" : source?.state === "error" ? "Stream error" :
        !source || source.state === "unavailable" ? "Unavailable" : stale ? "No recent audio" :
        !ready ? "Waiting" : level == null ? "Level unavailable" : "Listening";
      const name = this.escapeHtml(camera?.name || `Camera ${ch}`);
      const talking = String(status.talkback_channel ?? "") === ch;
      const current = ch === String(selected.channel);
      return `<button type="button" class="hc-mic" ${camera ? `data-cam="${index}" id="hc-mic-${index}" aria-pressed="${current}"` : "disabled"}
          title="${camera ? "View" : "Video unavailable ·"} ${name}">
        <span class="hc-mic-title"><b>${this.escapeHtml(ch.padStart(2,"0"))}</b> ${name}</span>
        ${talking ? '<span class="hc-warn">Talk live</span>' : ""}
        ${this._audioReading(`<span class="hc-meter" aria-hidden="true" style="--level:${level ?? 0}%">${peak == null ? "" : `<i style="left:${peak}%"></i>`}</span>
        <span class="hc-mic-readout"><span class="${!status.sentinel_enabled || !included ? "hc-secondary" : ready ? "hc-good" : "hc-warn"}">${state}</span>
          <strong>${level == null ? "—" : level+"%"}</strong></span>
        ${Number.isInteger(count) ? `<span class="hc-mic-readout">Sounds today <strong>${count}</strong></span>` : ""}`, "span")}
      </button>`;
    });
    if (this.isConnected && Number.isFinite(expiry)) this._meterTimer = window.setTimeout(() => {
      if (this.isConnected && this._videoAccessoryPanel === "audio_console") this._queueRender(true);
    }, Math.max(1,expiry-Date.now()+1));
    return `<div class="hc-mics" role="group" aria-label="Microphone levels">${rows.join("")}</div>`;
  }

  _renderMicPicker(draft, active) {
    const names = new Map(this.cameras.filter(cam => cam.entry_id === draft.entry)
      .map(cam => [String(cam.channel),cam.name]));
    const count = draft.all ? draft.available.length : draft.channels.size;
    return `<fieldset class="hc-mic-picker" ${draft.saving ? "disabled" : ""}>
      <legend>Choose microphones</legend>
      <div class="hc-row">
        <label><input type="checkbox" id="hc-mic-all" ${draft.all ? "checked" : ""}>All cameras, including new ones</label>
        <button class="hc-action" type="button" id="hc-mic-clear">Clear selection</button>
      </div>
      <div class="hc-mics">${draft.available.map((ch,i) =>
        `<label class="hc-mic-choice"><input type="checkbox" id="hc-mic-choice-${i}" data-mic-channel="${this.escapeHtml(ch)}"
          ${draft.all || draft.channels.has(ch) ? "checked" : ""}>
          <span>${this.escapeHtml(ch.padStart(2,"0"))} · ${this.escapeHtml(names.get(ch) || "Camera")}</span></label>`).join("")}</div>
      <div class="hc-secondary">Only checked channels will be monitored by Sentinel. Individual audio sessions stay independent.</div>
      ${draft.error ? '<div role="alert" class="hc-warn">Could not save. Check administrator access and available channels.</div>' : ""}
      <div class="hc-row"><strong role="status">${count} of ${draft.available.length} selected</strong>
        <div class="hc-pair">
          <button type="button" class="hc-action" id="hc-mic-cancel">Cancel</button>
          <button type="button" class="hc-action hc-primary" id="hc-mic-apply" ${count ? "" : "disabled"}>
            ${draft.saving ? "Saving…" : active ? "Apply selection" : "Start monitoring"}</button>
        </div>
      </div>
    </fieldset>`;
  }

  _bindMicPicker(status) {
    this.querySelector("#hc-mic-edit")?.addEventListener("click", () => {
      const available = [...new Set(status.sentinel_available.map(String))]
        .sort((a,b) => a.localeCompare(b,undefined,{numeric:true}));
      const all = status.sentinel_channels === "all";
      this._micDraft = {entry:this.selectedCamera.entry_id, available, all,
        channels:new Set(all ? available : available.filter(ch => status.sentinel_channels.map(String).includes(ch)))};
      this.render();
      this.querySelector("#hc-mic-all")?.focus({preventScroll:true});
    });
    const draft = this._micDraft;
    if (!draft || draft.saving) return;
    this.querySelector("#hc-mic-all")?.addEventListener("change", e => {
      draft.all = e.target.checked;
      draft.channels = new Set(draft.all ? draft.available : []);
      this.render();
    });
    this.querySelector("#hc-mic-clear")?.addEventListener("click", () => {
      draft.all = false;
      draft.channels.clear();
      this.render();
    });
    this.querySelectorAll("[data-mic-channel]").forEach(box => box.onchange = () => {
      draft.all = false;
      if (box.checked) draft.channels.add(box.dataset.micChannel);
      else draft.channels.delete(box.dataset.micChannel);
      this.render();
    });
    this.querySelector("#hc-mic-cancel")?.addEventListener("click", () => {
      this._micDraft = null;
      this.render();
      this.querySelector("#hc-mic-edit")?.focus({preventScroll:true});
    });
    this.querySelector("#hc-mic-apply")?.addEventListener("click", async () => {
      if (draft.saving || draft !== this._micDraft || draft.entry !== this.selectedCamera?.entry_id ||
          (!draft.all && !draft.channels.size)) return;
      draft.saving = true;
      draft.error = false;
      const request = this._callAudioSentinelService("audio_sentinel", {
        enabled:true, channels:draft.all ? "all" : [...draft.channels]
      });
      this.render();
      try {
        await request;
      } catch {
        draft.error = true;
      }
      if (draft !== this._micDraft) return;
      draft.saving = false;
      if (!draft.error) this._micDraft = null;
      this.render();
      this.querySelector("#hc-mic-edit")?.focus({preventScroll:true});
    });
  }

  _soundHistoryPanel(refs, canPlay) {
    const stats = this._soundSummary(refs.sentinelToday);
    const count = stats.sentinel_days[0]?.count;
    const open = this._soundHistoryOpen === this.selectedCamera?.entry_id;
    return `<div class="hc-sound-history">
      <div class="hc-row">${this._audioReading(`<strong>Sentinel detections today · ${Number.isInteger(count) ? count : "No data"}</strong>`)}
        <button type="button" class="hc-action" id="hc-sound-history" aria-expanded="${open}">
          <ha-icon icon="mdi:calendar-month-outline"></ha-icon>${open ? "Hide history" : "30-day history"}</button></div>
      ${open ? this._renderMotionHistory(refs,canPlay,true) : this._audioReading(this._soundCounts(stats.sound_counts))}
    </div>`;
  }

  _renderSoundPicker(draft) {
    const text = s => this.escapeHtml(String(s));
    const search = draft.search.trim().toLowerCase();
    const choices = draft.available.map((key,i)=>{
      const name = key.replaceAll("_"," ");
      return `<label class="hc-mic-choice" ${name.toLowerCase().includes(search) ? "" : "hidden"}>
        <input id="hc-sound-${i}" type="checkbox" data-sound="${text(key)}" ${draft.selected.has(key) ? "checked" : ""}>
        <span>${text(name)}</span></label>`;
    });
    return `<fieldset class="hc-sounds" ${draft.saving ? "disabled" : ""}>
      <legend>Choose sounds</legend>
      <p class="hc-secondary">${draft.camera ? text(draft.name)+" · Set a minimum confidence for each selected sound. Blank uses the camera threshold." :
        "Recorder defaults apply to microphones without a custom profile."} Saving does not start monitoring.</p>
      ${draft.camera ? `<div class="hc-pair"><button class="hc-action" id="hc-inherit">Use recorder settings</button>
        <button class="hc-action" id="hc-outdoors">Outdoor preset</button><button class="hc-action" id="hc-indoor">Indoor preset</button></div>` : ""}
      <div class="hc-row"><input type="search" id="hc-sound-search" aria-label="Search sounds" placeholder="Search sounds" value="${text(draft.search)}">
        <div class="hc-pair"><button type="button" class="hc-action" id="hc-sound-default">Restore defaults</button>
        <button type="button" class="hc-action" id="hc-sound-all">All sounds</button>
        <button type="button" class="hc-action" id="hc-sound-clear">Clear all</button></div>
      </div>
      <div class="hc-sound-list">${choices.join("")}</div>
      ${draft.camera ? `<div id="hc-thresholds">${this._thresholdFields(draft)}</div>
        <details><summary>Copy to other cameras</summary>
          <p>Saving replaces the profiles of checked cameras.</p>
          <div class="hc-pair">${draft.targets.map((cam,i)=>`<label><input type="checkbox" data-copy-profile="${i}" ${draft.copy.has(i)?"checked":""}> ${text(cam.name)}</label>`).join("")}</div>
        </details>` : ""}
      <p id="hc-no-sounds" ${draft.available.some(k=>k.replaceAll("_"," ").includes(search)) ? "hidden" : ""}>No matching sounds</p>
      ${draft.error ? '<div role="alert">Could not save sounds. Check administrator access and the bridge version.</div>' : ""}
      <div class="hc-row"><strong id="hc-sound-total" role="status">${draft.selected.size} of ${choices.length} selected</strong>
        <div class="hc-pair"><button type="button" class="hc-action" id="hc-sound-cancel">Cancel</button>
        <button type="button" class="hc-action hc-primary" id="hc-sound-apply" ${draft.selected.size ? "" : "disabled"}>${draft.saving ? "Saving…" : "Save sounds"}</button></div></div>
    </fieldset>`;
  }

  _thresholdFields(draft) {
    return `<div class="hc-fields">${[...draft.selected].sort().map(key=>`<label>${this.escapeHtml(key.replaceAll("_"," "))} %
      <input type="number" min="1" max="100" step="1" data-threshold="${this.escapeHtml(key)}"
        placeholder="${draft.base}%" value="${draft.thresholds[key] == null ? "" : Math.round(100*draft.thresholds[key])}"></label>`).join("")}</div>`;
  }

  _bindSoundPicker(status) {
    this.querySelector("#hc-sound-history")?.addEventListener("click",()=>{
      const entry = this.selectedCamera?.entry_id;
      this._soundHistoryOpen = this._soundHistoryOpen === entry ? null : entry;
      this._soundPage = null;
      this.render();
    });
    this.querySelector("#hc-sound-edit")?.addEventListener("click",()=>{
      const available = [...new Set(status.sentinel_sound_options)].filter(k=>typeof k==="string").sort();
      this._soundDraft = {entry:this.selectedCamera.entry_id, available, search:"",
        defaults:new Set(status.sentinel_sound_defaults), selected:new Set(status.sentinel_sounds)};
      this.render();
      this.querySelector("#hc-sound-search")?.focus({preventScroll:true});
    });
    this.querySelector("#hc-profile-edit")?.addEventListener("click",()=>{
      const cam = this.selectedCamera;
      const profile = status.sentinel_profile;
      this._soundDraft = {entry:cam.entry_id,camera:this._cameraKey(cam),name:cam.name,search:"",
        available:[...status.sentinel_sound_options].sort(),defaults:new Set(status.sentinel_sounds),
        selected:new Set(profile.sounds || status.sentinel_sounds),thresholds:{...profile.thresholds},
        base:Math.round(100*(status.classifier_threshold??0.7)),copy:new Set(),
        targets:this.cameras.filter(c=>c.entry_id===cam.entry_id && String(c.channel)!==String(cam.channel))};
      this.render();
    });
    const draft = this._soundDraft;
    if (!draft || draft.saving) return;
    const thresholds = this.querySelector("#hc-thresholds");
    if (thresholds) thresholds.oninput=e=>{
      const key=e.target.dataset.threshold;
      if (!key) return;
      if (!e.target.value) delete draft.thresholds[key];
      else draft.thresholds[key]=Number(e.target.value)/100;
    };
    this.querySelectorAll("[data-copy-profile]").forEach(el=>el.onchange=()=>{
      const i=Number(el.dataset.copyProfile);
      if (el.checked) draft.copy.add(i); else draft.copy.delete(i);
    });
    this.querySelector("#hc-inherit")?.addEventListener("click",()=>this._saveSounds(draft,true));
    for (const [id,keys] of [["outdoors",["birdsong","dog_bark","vehicle","speech","doorbell","horn"]],
                            ["indoor",["speech","knock","doorbell","dog_bark","cat_meow","music"]]]) {
      this.querySelector("#hc-"+id)?.addEventListener("click",()=>{
        draft.selected=new Set(keys.filter(k=>draft.available.includes(k)));
        draft.thresholds={};
        this.render();
      });
    }
    const boxes = [...this.querySelectorAll("[data-sound]")];
    const update = () => {
      this.querySelector("#hc-sound-total").textContent = draft.selected.size+" of "+draft.available.length+" selected";
      this.querySelector("#hc-sound-apply").disabled = !draft.selected.size;
      if (thresholds) thresholds.innerHTML=this._thresholdFields(draft);
    };
    this.querySelector("#hc-sound-search")?.addEventListener("input",e=>{
      draft.search = e.target.value;
      const search = draft.search.toLowerCase().trim();
      boxes.forEach(box=>box.closest("label").hidden = !box.dataset.sound.replaceAll("_"," ").includes(search));
      this.querySelector("#hc-no-sounds").hidden = boxes.some(box=>!box.closest("label").hidden);
    });
    for (const [id,values] of [["default",draft.defaults],["all",draft.available],["clear",[]]]) {
      this.querySelector("#hc-sound-"+id)?.addEventListener("click",()=>{
        draft.selected = new Set(values);
        if (id==="default") draft.thresholds={};
        boxes.forEach(box=>box.checked = draft.selected.has(box.dataset.sound));
        update();
      });
    }
    boxes.forEach(box=>box.onchange = ()=>{
      if (box.checked) draft.selected.add(box.dataset.sound);
      else draft.selected.delete(box.dataset.sound);
      update();
    });
    this.querySelector("#hc-sound-cancel")?.addEventListener("click",()=>{
      this._soundDraft = null;
      this.render();
    });
    this.querySelector("#hc-sound-apply")?.addEventListener("click",()=>this._saveSounds(draft));
  }

  async _saveSounds(draft,inherit=false) {
    if (draft !== this._soundDraft || draft.entry !== this.selectedCamera?.entry_id || draft.saving || (!inherit && !draft.selected.size)) return;
    const defaults = draft.selected.size === draft.defaults.size && [...draft.selected].every(key=>draft.defaults.has(key));
    let payload = {sounds:defaults ? "default" : [...draft.selected].sort()};
    if (draft.camera) {
      if (draft.camera!==this._cameraKey(this.selectedCamera)) return;
      const invalid = this.querySelector("[data-threshold]:invalid");
      if (!inherit && invalid) { invalid.reportValidity(); return; }
      const targets=[this.selectedCamera,...[...draft.copy].map(i=>draft.targets[i])];
      try { for (const cam of targets) this._channelTarget(cam); }
      catch { draft.error=true; this.render(); return; }
      const thresholds=Object.fromEntries(Object.entries(draft.thresholds).filter(([k])=>draft.selected.has(k)));
      const profile=inherit?"inherit":{sounds:[...draft.selected].sort(),thresholds};
      payload={sound_profiles:Object.fromEntries(targets.map(c=>[String(c.channel),profile]))};
    }
    draft.saving = true;
    draft.error = false;
    const saving = this._callAudioSentinelService("audio_sentinel",payload);
    this.render();
    try { await saving; }
    catch { draft.error = true; }
    if (this._soundDraft !== draft) return;
    draft.saving = false;
    if (!draft.error) this._soundDraft = null;
    this.render();
  }

  _renderRecorderAudio(status) {
    if (typeof status?.sentinel_enabled !== "boolean") return "";
    const active = status.sentinel_enabled;
    const selectable = Array.isArray(status.sentinel_available) &&
      (Array.isArray(status.sentinel_channels) || status.sentinel_channels === "all");
    const subset = Array.isArray(status.sentinel_channels);
    const draft = selectable && this._micDraft?.entry === this.selectedCamera?.entry_id ? this._micDraft : null;
    if (this._soundDraft && this._soundDraft.entry === this.selectedCamera?.entry_id)
      return `<section class="hc-sentinel hc-sheet">${this._renderSoundPicker(this._soundDraft)}</section>`;
    const channels = Array.isArray(status.sentinel_listening) ? status.sentinel_listening : [];
    const missing = Array.isArray(status.sentinel_missing) ? status.sentinel_missing : [];
    const last = status.sentinel_last || {};
    const total = Number(status.sentinel_total || 0);
    const stats = status.sentinel_diagnostics;
    const timings = active && stats?.timing_samples > 0 ? `
      <div class="hc-processing hc-secondary" aria-label="Sentinel processing times">
        <span>Analysed <b>${Number(stats.analysed)} / ${Number(stats.windows)}</b></span>
        <span>Model <b>${Number(stats.model_ms)} ms</b></span>
        <span>Worker wait <b>${Number(stats.executor_wait_ms)} ms</b></span>
        <span>Resume delay <b>${Number(stats.resume_ms)} ms</b></span>
        ${stats.step_ms > 0 ? `<span title="Time between starts of consecutive analysis windows">Analysis interval <b>${Number(stats.step_ms)} ms</b></span>` : ""}
      </div>` : "";
    const cleanup = status.sentinel_status === "cleanup_failed";
    const pending = this._audioAction?.pending && this._audioAction.service === "audio_sentinel" &&
      this._audioAction.key === this._selectedKey;
    const stopping = status.sentinel_status === "stopping" || (pending && this._audioAction.enabled === false);
    const problem = cleanup || status.sentinel_status === "model_error" || status.sentinel_status === "retrying";
    const title = cleanup ? "Microphone shutdown incomplete" : stopping ? "Stopping…" : !active ? "Off" : status.sentinel_status === "loading" ? "Loading sound model…" :
      status.sentinel_status === "model_error" ? "Model unavailable · retrying" :
      problem ? "Retrying analysis" : `${channels.length} of ${total} listening`;
    const score = Number(last.confidence);
    const confidence = Number.isFinite(score) && score >= 0 && score <= 1 ? ` · ${Math.round(score*100)}%` : "";
    const event = last.label ? `CH ${last.channel} · ${String(last.label).replaceAll("_"," ")}${confidence}` : "";
    const time = Number(last.timestamp) > 0 ? this.formatDateTimeLocal(Number(last.timestamp)*1000).replace("T"," ") : "";
    return `<section class="hc-sentinel hc-sheet" aria-label="Recorder Audio Sentinel">
      <div class="hc-row">
        <div class="hc-pair hc-sentinel-title"><ha-icon icon="mdi:waveform"></ha-icon><strong>Audio Sentinel</strong>
          ${this._audioReading(`<span role="status" class="hc-state ${problem || (active && missing.length) ? "hc-warn" : active ? "hc-good" : "hc-secondary"}">${title}</span>`, "span")}</div>
        ${draft ? "" : `<div class="hc-pair">
        ${selectable ? '<button type="button" class="hc-action" id="hc-mic-edit">Choose cameras</button>' : ""}
        ${Array.isArray(status.sentinel_sound_options) ? `<button type="button" class="hc-action" id="hc-sound-edit">Choose sounds · ${status.sentinel_sounds?.length ?? 0}</button>` : ""}
        ${status.sentinel_profile && Array.isArray(status.sentinel_sound_options) ? `<button class="hc-action" id="hc-profile-edit">Camera sounds · ${status.sentinel_profile.sounds?.length ?? "Inherited"}</button>`:""}
        <button type="button" class="hc-action ${active ? "" : "hc-primary"}" id="hc-sentinel-all" data-enabled="${active || cleanup}" ${stopping || pending ? "disabled" : ""}>
          <ha-icon icon="mdi:${active ? "stop-circle-outline" : "waveform"}"></ha-icon>
          <span>${stopping ? "Stopping…" : pending ? "Starting…" : cleanup && !active ? "Retry stop" : active ? "Stop Audio Sentinel" : subset ? "Enable selected cameras" : "Enable for all cameras"}</span></button>
        </div>`}
      </div>
      ${cleanup ? '<div class="hc-warn" role="alert">A microphone could still be active. Retry stopping Audio Sentinel.</div>' : ""}
      ${draft ? this._renderMicPicker(draft,active) : `
      ${this._audioReading(`<div class="hc-row hc-secondary">
        <span>${subset ? `${status.sentinel_channels.length} selected · ` : ""}${active ? "Select a microphone to view its camera. The marker shows peak level." :
          "Monitoring continues with the dashboard closed. Downloads a 15 MB model once. Audio stays local."}</span>
        ${active && missing.length ? `<span class="hc-warn">Waiting for ${missing.length === 1 ? "channel" : "channels"} ${this.escapeHtml(missing.join(", "))}</span>` : ""}
      </div>`)}
      ${this._microphones(status, channels, missing)}`}
      ${this._audioReading(active && status.sentinel_dropped > 0 ? `<div class="hc-warn">Skipped audio windows since start · ${Number(status.sentinel_dropped)}</div>` : "")}
      ${this._audioReading(timings)}
      ${this._audioReading(active || event ? `<div class="hc-row hc-heard"><span class="hc-pair"><ha-icon icon="mdi:waveform"></ha-icon>
        <span class="hc-secondary">Last detection</span><strong>${this.escapeHtml(event || "No sounds detected yet")}</strong></span>
        <span class="hc-secondary">${this.escapeHtml(time)}</span></div>` : "")}
    </section>`;
  }

  async _runAudioAction(service, data = {}) {
    const key = this._selectedKey;
    const request = this._audioAction = {key, service, enabled:data.enabled, pending:true, error:""};
    try {
      await this._callAudioSentinelService(service, data);
    } catch {
      // Service errors can contain private stream details.
      request.error = service === "audio_start_stream"
        ? "Could not start monitoring. Check the stream’s audio track, permissions and Home Assistant logs."
        : "Audio command failed. Check permissions and Home Assistant logs.";
    }
    request.pending = false;
    if (this._audioAction === request && this._selectedKey === key) this.render();
  }

  _toggleAudioStream(state, profile) {
    if (state.streamStatus === "stopping" || (this._audioAction?.pending && this._audioAction.key === this._selectedKey)) return;
    if (state.streamActive || ["running", "starting"].includes(state.streamStatus)) return this._runAudioAction("audio_stop_stream");
    return this._runAudioAction("audio_start_stream", {profile, classifier:state.classifierEnabled});
  }

  _renderAudioSentinelPanel(refs = {}) {
    if (this.config.show_audio_sentinel === false) return "";
    const state = this._getAudioSentinelState(refs);
    const confidencePct = Math.round(Math.max(0, Math.min(1, state.confidence || 0)) * 100);
    const thresholdPct = Math.round(Math.max(0, Math.min(1, state.threshold || 0)) * 100);
    const levelPct = Math.round(Math.max(0, Math.min(100, Number(state.level || 0))));
    const peakPct = Math.round(Math.max(0, Math.min(100, Number(state.peak || 0))));
    return `
      <div class="hik-audio-panel">
        <div class="hik-audio-head">
          <div class="hik-sub" style="margin:0;"><ha-icon icon="mdi:shield-wave"></ha-icon>NVR Audio Sentinel</div>
          <div class="hik-audio-pills">
            <span class="hik-pill ${this._sentinelStatusTone(state.streamStatus)}"><ha-icon icon="mdi:waveform"></ha-icon>${this.escapeHtml(state.streamStatus || "idle")}</span>
            <span class="hik-pill ${state.classifierEnabled ? "primary" : "neutral"}"><ha-icon icon="mdi:brain"></ha-icon>${state.classifierEnabled ? "Classifier on" : "Classifier off"}</span>
            <span class="hik-pill ${state.gunshotActive ? "warn" : "neutral"}"><ha-icon icon="mdi:bullseye"></ha-icon>${state.gunshotActive ? "Gunshot active" : "No gunshot"}</span>
          </div>
        </div>
        <div class="hik-info-grid">
          <div class="hik-panel hik-info-card">
            <div class="hik-sub"><ha-icon icon="mdi:connection"></ha-icon>Ingestion</div>
            ${this.buildMetaGrid([
              ["Native stream", state.streamStatus || "idle"],
              ["Profile", state.streamProfile || "active"],
              ["Source", state.streamSource || "-"],
              ["Frames", String(state.framesIngested || 0)],
              ["Samples", String(state.sampleCount || 0)],
              ["Last audio", state.lastAudio ? this.formatDateTimeLocal(state.lastAudio) : "-"],
            ])}
            ${state.streamError ? `<div class="hik-audio-note fill"><ha-icon icon="mdi:alert"></ha-icon><span>${this.escapeHtml(state.streamError)}</span></div>` : ""}
          </div>
          <div class="hik-panel hik-info-card">
            <div class="hik-sub"><ha-icon icon="mdi:radar"></ha-icon>Classifier</div>
            ${this.buildMetaGrid([
              ["Label", state.label || "-"],
              ["Confidence", `${confidencePct}%`],
              ["Threshold", `${thresholdPct}%`],
              ["Last event", state.lastEvent || "-"],
              ["Last gunshot", state.lastGunshot ? this.formatDateTimeLocal(state.lastGunshot) : "-"],
              ["Calibration", `${state.calibrationProfile || "balanced"} (${Math.round((state.calibrationScore || 0) * 100)}%)`],
            ])}
          </div>
          <div class="hik-panel hik-info-card">
            <div class="hik-sub"><ha-icon icon="mdi:tune-vertical"></ha-icon>Live Tuning</div>
            <div class="hik-select-group" style="margin-bottom:12px;">
              <div class="hik-select-wrap">
                <ha-icon icon="mdi:camera-switch"></ha-icon>
                <label for="hik-sentinel-profile" style="font-size:12px; opacity:0.8;">Tap stream</label>
              </div>
              <div class="hik-select-wrap">
                <select id="hik-sentinel-profile" class="hik-select">
                  <option value="active" ${String(state.streamProfile || "active") === "active" ? "selected" : ""}>Active stream</option>
                  <option value="main" ${String(state.streamProfile || "") === "main" ? "selected" : ""}>Main-stream</option>
                  <option value="sub" ${String(state.streamProfile || "") === "sub" ? "selected" : ""}>Sub-stream</option>
                </select>
              </div>
            </div>
            <label class="hik-audio-slider">
              <span>Classifier threshold <b class="hik-volume-value">${thresholdPct}%</b></span>
              <input id="hik-sentinel-threshold" type="range" min="10" max="99" step="1" value="${thresholdPct}">
            </label>
            <div class="hik-audio-meter-caption">Level ${levelPct}% · Peak ${peakPct}%</div>
            <div class="hik-status-row" style="margin-top:12px;">
              <button type="button" class="hik-btn ${state.streamStatus === "running" ? "warn" : ""}" id="hik-sentinel-stream-toggle">${state.streamStatus === "running" ? "Stop native tap" : "Start native tap"}</button>
              <button type="button" class="hik-btn" id="hik-sentinel-classifier-toggle">${state.classifierEnabled ? "Disable classifier" : "Enable classifier"}</button>
              <button type="button" class="hik-btn" id="hik-sentinel-recalibrate">Recalibrate</button>
              <button type="button" class="hik-btn" id="hik-sentinel-calibration-preset">${state.calibrationProfile === "quiet" ? "Quiet preset" : state.calibrationProfile === "noisy" ? "Noisy preset" : "Balanced preset"}</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }


_renderAudioConsoleOverlay(refs = {}, streamMode = "", playbackActive = false, canPlay = false) {
  if (this.config.show_audio_controls === false && this.config.show_audio_sentinel === false) return "";
  if (this._videoAccessoryPanel !== "audio_console") return "";
  const showSpeaker = this.config.show_audio_controls !== false;
  const showMonitor = this.config.show_audio_sentinel !== false;
  const muteDuringTalk = this.config.mute_during_talk !== false;
  const speakerActive = this._speakerEnabled && !(this._talkRequested && muteDuringTalk);
  const speakerIcon = speakerActive ? "mdi:volume-high" : "mdi:volume-off";
  const speakerLabel = !this._speakerEnabled ? "speaker off" : (this._talkRequested && muteDuringTalk ? "speaker muted during talk" : "speaker on");
  const sentinel = this._getAudioSentinelState(refs);
  const recorderAudio = this.getEntity(refs.audioStreamStatus)?.attributes;
  const managed = recorderAudio?.sentinel_enabled === true && (!Array.isArray(recorderAudio.sentinel_channels) ||
    recorderAudio.sentinel_channels.map(String).includes(String(this.selectedCamera?.channel)));
  if (showMonitor && sentinel.receiving && this.isConnected) {
    // A stalled stream may have no further state changes to trigger a render.
    this._audioFreshnessTimer = window.setTimeout(() => {
      if (this.isConnected && this._videoAccessoryPanel === "audio_console") this._queueRender(true);
    }, Math.max(1, sentinel.freshUntil - Date.now() + 1));
  }
  const confidencePct = Math.round(Math.max(0, Math.min(1, sentinel.confidence || 0)) * 100);
  const thresholdPct = Math.round(Math.max(0, Math.min(1, sentinel.threshold || 0)) * 100);
  const levelPct = Math.round(Math.max(0, Math.min(100, Number(sentinel.level || 0))));
  const peakPct = Math.round(Math.max(0, Math.min(100, Number(sentinel.peak || 0))));
  const streamActive = sentinel.streamActive;
  const busy = sentinel.streamStatus === "stopping" || (this._audioAction?.pending && this._audioAction.key === this._selectedKey);
  const cameraName = this.escapeHtml(this.selectedCamera?.name || "this camera");
  const canTalk = !playbackActive && this._supportsTalkback();
  const mode = this._getTalkMode();
  const talkLabel = mode === "toggle"
    ? (this._talkRequested ? "End talk" : "Start talk") : (this._talkRequested ? "Release to stop" : "Hold to talk");
  const talkError = this._voiceError && this._voiceError.key === this._selectedKey ? this._voiceError.reason : "";
  const talkStatus = this._talkRequested ? (this._talkActive ? "Mic live" : "Connecting microphone…") : "Mic off";
  const profile = !streamActive && this._audioProfile?.key === this._selectedKey ?
    this._audioProfile.value : sentinel.streamProfile;
  const commandError = this._audioAction?.key === this._selectedKey && this._audioAction.error;
  return `
    <div class="hik-storage-terminal-overlay hik-audio-console-overlay" role="dialog" aria-modal="false" aria-label="Audio console overlay">
      <div class="hik-storage-terminal-shell hik-audio-terminal-shell">
        <div class="hik-storage-terminal-head">
          <div class="hik-storage-terminal-title">
            <span class="hik-storage-terminal-dot is-red"></span>
            <span class="hik-storage-terminal-dot is-amber"></span>
            <span class="hik-storage-terminal-dot is-green"></span>
            <span class="hik-storage-terminal-heading">${showMonitor && recorderAudio?.sentinel_enabled != null ? "Microphones" : "Audio"}</span>
          </div>
          <div class="hik-storage-terminal-actions">
            ${showSpeaker ? `<span class="hik-storage-terminal-badge ${speakerActive ? "is-clear" : ""}">${this.escapeHtml(speakerLabel)}</span>` : ""}
            ${showMonitor ? this._audioReading(`<span role="status" class="hik-storage-terminal-badge ${sentinel.receiving ? "is-clear" : ""}">${this.escapeHtml(sentinel.inputStatus)}</span>`, "span") : ""}
            <button type="button" class="hik-video-media-btn" id="hik-audio-console-overlay-close" title="Close audio console" aria-label="Close audio console">
              <ha-icon icon="mdi:close"></ha-icon>
            </button>
          </div>
        </div>
        <div class="hik-storage-terminal-body hik-audio-terminal-body">
          ${showMonitor ? this._renderRecorderAudio(recorderAudio) : ""}
          ${this._speakerTargets().length ? this._uiButton("hc-sp-open","bullhorn-outline","Camera speakers") : ""}
          ${canTalk ? `<section class="hc-session hc-intercom" aria-label="Two-way audio">
            <div class="hc-row">
              <div class="hc-pair"><strong>Talk to ${cameraName}</strong>
                <span role="status" class="hc-state ${this._talkActive ? "hc-good" : "hc-secondary"}">${talkStatus}</span>
              </div>
              <div class="hc-talk-mode" role="group" aria-label="Talk mode for this card">
                ${["hold","toggle"].map(value => `<button type="button" class="hc-action" id="hc-mode-${value}"
                  aria-pressed="${mode === value}" ${this._talkRequested ? "disabled" : ""}>${value === "hold" ? "Hold" : "Tap"}</button>`).join("")}
              </div>
            </div>
            <div class="hc-row">
              <div class="hc-secondary">${mode === "toggle" ? "Tap once to start and again to stop." : "Hold until Mic live appears. Release to stop."}
                ${managed ? "Sentinel skips speech alerts here while you talk and for two seconds after. Other sounds stay enabled."
                  : "Talking leaves your monitoring settings unchanged."}</div>
              <button type="button" class="hc-action ${this._talkRequested ? "hc-stop-session" : "hc-primary"}" id="hc-sentinel-talk"
                aria-pressed="${!!this._talkRequested}"><ha-icon icon="mdi:${this._talkRequested && mode === "toggle" ? "stop-circle-outline" : "microphone"}"></ha-icon><span>${talkLabel}</span></button>
            </div>
          </section>` : ""}
          ${talkError ? `<div class="hc-row hc-warning hc-talk-error">
            <span role="alert">${this.escapeHtml(talkError)}</span>
            <button class="hc-action" type="button" id="hc-talk-dismiss">Dismiss</button></div>` : ""}
          ${showMonitor ? `<div class="hc-row hc-session">
            <div><strong>${cameraName} · ${managed ? "Audio Sentinel" : "Individual monitoring"}</strong>
            <div class="hc-secondary">${managed ? "Use Choose cameras to change which microphones Sentinel listens to." :
              "Only this camera. Independent of Sentinel and speaker playback."}</div></div>
            ${managed ? '<span class="hc-secondary">Managed by Audio Sentinel</span>' :
              `<button type="button" class="hc-action ${streamActive ? "hc-stop-session" : ""}" id="hik-sentinel-stream-toggle" ${busy ? "disabled" : ""}>
                <ha-icon icon="mdi:${streamActive ? "stop-circle-outline" : "microphone-outline"}"></ha-icon>
                ${busy ? "Updating…" : streamActive ? "Stop monitoring" : "Start monitoring"} · ${cameraName}</button>`}
          </div>
          ${commandError ? `<div role="alert" class="hc-warning">${this.escapeHtml(commandError)}</div>` : ""}` : ""}
          ${showMonitor && this._soundSummary(refs.sentinelToday) ? this._soundHistoryPanel(refs, canPlay) : ""}
          <div class="hik-storage-terminal-grid hik-audio-terminal-grid">
            ${showSpeaker ? `<div class="hik-storage-terminal-card hik-audio-terminal-card is-live">
              <div class="hik-storage-terminal-kicker">speaker output</div>
              <div class="hik-audio-meter-shell" title="Speaker level meter">
                <div class="hik-audio-meter-fill" data-meter="speaker"></div>
                <div class="hik-audio-meter-peak" data-meter="speaker"></div>
              </div>
              ${this.buildMetaGrid([
                ["State", speakerLabel],
                ["Level", "0%", "level"],
                ["Peak", "0%", "peak"],
                ["Volume", `${Math.round(this._volume)}%`],
                ["Boost", `${(this._audioBoost / 100).toFixed(1)}×`],
              ])}
              <div class="hik-audio-terminal-actions-row">
                <button type="button" class="hik-btn hik-audio-btn ${speakerActive ? "is-on" : ""}" id="hik-speaker-toggle">
                  <ha-icon icon="${speakerIcon}"></ha-icon>
                  <span>${this._speakerEnabled ? "Mute speaker" : "Enable speaker"}</span>
                </button>
              </div>
              <label class="hik-audio-slider">
                <span>Volume <b class="hik-volume-value">${Math.round(this._volume)}%</b></span>
                <input id="hik-volume" type="range" min="0" max="100" step="1" value="${Math.round(this._volume)}">
              </label>
              <label class="hik-audio-slider">
                <span>Boost <b class="hik-boost-value">${(this._audioBoost / 100).toFixed(1)}×</b></span>
                <input id="hik-audio-boost" type="range" min="100" max="300" step="10" value="${Math.round(this._audioBoost)}">
              </label>
            </div>` : ""}

            ${showMonitor ? `<div class="hik-storage-terminal-card hik-audio-terminal-card">
              <div class="hik-storage-terminal-kicker">Audio monitoring · Selected camera</div>
              ${this._audioReading(`${this.buildMetaGrid([
                ["Audio input", sentinel.inputStatus],
                ["Profile", sentinel.streamProfile || "active"],
                ["Source", sentinel.streamSource || "-"],
                ["Frames", String(sentinel.framesIngested || 0)],
                ["Samples", String(sentinel.sampleCount || 0)],
                ["Last audio", sentinel.lastAudio ? this.formatDateTimeLocal(sentinel.lastAudio) : "-"],
                ...(recorderAudio?.native_stream_warning_count > 0 ? [
                  ["Stream warnings", String(recorderAudio.native_stream_warning_count)],
                  ["Last warning", recorderAudio.native_stream_last_warning || "-"],
                  ["Warning time", recorderAudio.native_stream_last_warning_at ? this.formatDateTimeLocal(recorderAudio.native_stream_last_warning_at) : "-"],
                ] : []),
                ...(recorderAudio?.native_stream_dropped_chunks > 0 ? [["Dropped audio chunks", String(recorderAudio.native_stream_dropped_chunks)]] : []),
              ])}
              ${sentinel.streamError ? `<div class="hik-audio-note" role="status"><ha-icon icon="mdi:alert-outline"></ha-icon>
                <span>${sentinel.receiving ? "Audio is arriving. Last warning · " : ""}${this.escapeHtml(sentinel.streamError)}</span></div>` : ""}`)}
              ${this._audioReading(`<div class="hik-audio-note">${sentinel.receiving ? `Input level ${levelPct}% · Peak ${peakPct}%` :
                streamActive ? "Check that the selected stream has an audio track if samples do not arrive." :
                managed ? "Waiting for this camera’s audio stream." : "Start monitoring to read camera audio. The speaker can stay muted."}</div>`)}
              <div class="hik-audio-terminal-actions-row">
                <button type="button" class="hik-btn" id="hik-sentinel-recalibrate">Recalibrate</button>
                <button type="button" class="hik-btn" id="hik-sentinel-capture-clip">Clip summary</button>
              </div>
              ${this._clipSummary?.key === this._selectedKey ? `<div class="hik-audio-note" role="status">${this.escapeHtml(this._clipSummary.text)}</div>` : ""}
              <div class="hik-select-group" style="margin-top:12px;">
                <div class="hik-select-wrap">
                  <ha-icon icon="mdi:camera-switch"></ha-icon>
                  <label for="hik-sentinel-profile" style="font-size:12px; opacity:0.8;">Audio stream</label>
                </div>
                <div class="hik-select-wrap">
                  <select id="hik-sentinel-profile" class="hik-select" ${streamActive ? 'disabled title="Stop monitoring to change stream"' : ""}>
                    <option value="active" ${profile === "active" ? "selected" : ""}>Active stream</option>
                    <option value="main" ${profile === "main" ? "selected" : ""}>Main-stream</option>
                    <option value="sub" ${profile === "sub" ? "selected" : ""}>Sub-stream</option>
                  </select>
                </div>
              </div>
            </div>

            <div class="hik-storage-terminal-card hik-audio-terminal-card">
              <div class="hik-storage-terminal-kicker">classification control</div>
              ${this._audioReading(`<div class="hik-audio-terminal-pill-row">
                <span class="hik-storage-terminal-badge ${sentinel.classifierEnabled ? "is-clear" : ""}">${sentinel.classifierEnabled ? "classifier on" : "classifier off"}</span>
                ${sentinel.gunshotActive ? '<span class="hik-storage-terminal-badge is-alert">gunshot active</span>' : ""}
                ${sentinel.classifierEnabled ? `<span class="hik-storage-terminal-badge">${sentinel.runtime}</span>` : ""}
                ${sentinel.classifierAccepted ? '<span class="hik-storage-terminal-badge">Last result accepted</span>' : ""}
              </div>
              ${sentinel.fallback ? '<div class="hc-warning" role="status">YAMNet unavailable. Using the built-in audio classifier.</div>' : ""}
              ${this.buildMetaGrid([
                ["Last label", sentinel.label || "-"],
                ["Last confidence", sentinel.label === "-" ? "–" : `${confidencePct}%`],
                ["Threshold", `${thresholdPct}%`],
                ["Last event", sentinel.lastEvent || "-"],
                ["Last gunshot", sentinel.lastGunshot ? this.formatDateTimeLocal(sentinel.lastGunshot) : "-"],
                ["Calibration", `${sentinel.calibrationProfile || "balanced"} (${Math.round((sentinel.calibrationScore || 0) * 100)}%)`],
              ])}
              ${sentinel.label === "-" ? "" : `<label class="hc-confidence">Last confidence · ${confidencePct}%
                <meter min="0" max="100" value="${confidencePct}"></meter>
              </label>`}`)}
              <label class="hik-audio-slider">
                <span>Classifier threshold <output for="hik-sentinel-threshold">${thresholdPct}%</output></span>
                <input id="hik-sentinel-threshold" type="range" min="10" max="99" step="1" value="${thresholdPct}">
              </label>
              <div class="hik-audio-terminal-actions-row">
                ${managed ? "" : `<button type="button" class="hik-btn" id="hik-sentinel-classifier-toggle">${sentinel.classifierEnabled ? "Disable classifier" : "Enable classifier"}</button>`}
                <button type="button" class="hik-btn" id="hik-sentinel-calibration-preset">${sentinel.calibrationProfile === "quiet" ? "Quiet preset" : sentinel.calibrationProfile === "noisy" ? "Noisy preset" : "Balanced preset"}</button>
              </div>
            </div>` : ""}
          </div>
        </div>
      </div>
    </div>
  `;
}

  _renderAudioControls(streamMode, playbackActive = false) {
    if (this.config.show_audio_controls === false) return "";
    const talkAvailable = this._supportsTalkback();
    const muteDuringTalk = this.config.mute_during_talk !== false;
    const talkMode = this._getTalkMode();
    const speakerActive = this._speakerEnabled && !(this._talkRequested && muteDuringTalk);
    const speakerIcon = speakerActive ? "mdi:volume-high" : "mdi:volume-off";
    const speakerLabel = !this._speakerEnabled ? "Speaker off" : (this._talkRequested && muteDuringTalk ? "Speaker muted during talk" : "Speaker on");
    const talkLabel = talkMode === "toggle"
      ? (this._talkRequested ? "End talk" : "Start talk")
      : (this._talkRequested ? "Talking…" : "Hold to talk");
    const talkAttrs = talkMode === "toggle"
      ? 'id="hik-talk-toggle"'
      : 'id="hik-talk-hold"';
    const talkHandlers = talkMode === "toggle" ? "" : `data-hold-talk="true"`;
    const micState = !talkAvailable ? "Unavailable" : (this._talkRequested ? "Live" : "Ready");
    const speakerPercent = Math.round((this._audioMeterLevel || 0) * 100);
    const micPercent = Math.round((this._micMeterLevel || 0) * 100);
    return `
      <div class="hik-audio-panel">
        <div class="hik-audio-head">
          <div class="hik-sub" style="margin:0;"><ha-icon icon="mdi:volume-source"></ha-icon>Audio Console</div>
          <div class="hik-audio-pills">
            <span class="hik-pill ${speakerActive ? "good" : "neutral"}"><ha-icon icon="${speakerIcon}"></ha-icon>${speakerLabel}</span>
          <span class="hik-pill neutral"><ha-icon icon="mdi:lan"></ha-icon>Home Assistant audio</span>
            ${talkAvailable ? `<span class="hik-pill ${this._talkRequested ? "warn" : "neutral"}"><ha-icon icon="mdi:microphone${this._talkRequested ? '' : '-off'}"></ha-icon>${this._talkRequested ? "Mic live" : "Mic standby"}</span>` : ""}
          </div>
        </div>

        <div class="hik-audio-console-grid">
          <div class="hik-audio-meter-card ${speakerActive ? "active" : ""}">
            <div class="hik-audio-meter-head">
              <div class="hik-audio-meter-title"><ha-icon icon="${speakerIcon}"></ha-icon><span>Speaker</span></div>
              <span class="hik-audio-meter-value">${speakerPercent}%</span>
            </div>
            <div class="hik-audio-meter-shell" title="Speaker level meter">
              <div class="hik-audio-meter-fill" data-meter="speaker" style="--hik-audio-level:${speakerPercent}%;"></div>
              <div class="hik-audio-meter-peak" data-meter="speaker" style="--hik-audio-peak:${Math.round((this._audioMeterPeak || 0) * 100)}%;"></div>
            </div>
            <div class="hik-audio-meter-caption">Output monitor · volume ${Math.round(this._volume)}% · boost ${(this._audioBoost / 100).toFixed(1)}×</div>
          </div>

          <div class="hik-audio-meter-card ${this._talkRequested ? "live" : ""} ${!talkAvailable || playbackActive ? "disabled" : ""}">
            <div class="hik-audio-meter-head">
              <div class="hik-audio-meter-title"><ha-icon icon="mdi:microphone${this._talkRequested ? '' : '-outline'}"></ha-icon><span>Mic</span></div>
              <span class="hik-audio-meter-value">${micPercent}%</span>
            </div>
            <div class="hik-audio-meter-shell" title="Microphone level meter">
              <div class="hik-audio-meter-fill mic" data-meter="mic" style="--hik-audio-level:${micPercent}%;"></div>
              <div class="hik-audio-meter-peak" data-meter="mic" style="--hik-audio-peak:${Math.round((this._micMeterPeak || 0) * 100)}%;"></div>
            </div>
            <div class="hik-audio-meter-caption">${playbackActive ? "Talk disabled during playback" : (talkAvailable ? `Push-to-talk · ${micState.toLowerCase()}` : "Talkback is unavailable with Home Assistant camera playback.")}</div>
          </div>

          <div class="hik-audio-controls-card">
            <button type="button" class="hik-btn hik-audio-btn ${speakerActive ? "is-on" : ""}" id="hik-speaker-toggle">
              <ha-icon icon="${speakerIcon}"></ha-icon>
              <span>${this._speakerEnabled ? "Mute speaker" : "Enable speaker"}</span>
            </button>
            <label class="hik-audio-slider">
              <span>Volume <b class="hik-volume-value">${Math.round(this._volume)}%</b></span>
              <input id="hik-volume" type="range" min="0" max="100" step="1" value="${Math.round(this._volume)}">
            </label>
            <label class="hik-audio-slider">
              <span>Boost <b class="hik-boost-value">${(this._audioBoost / 100).toFixed(1)}×</b></span>
              <input id="hik-audio-boost" type="range" min="100" max="300" step="10" value="${Math.round(this._audioBoost)}">
            </label>
          </div>

          <div class="hik-audio-controls-card">
            ${talkAvailable && !playbackActive ? `
              <button type="button" class="hik-btn hik-audio-btn hik-talk-btn ${this._talkRequested ? "live" : ""}" ${talkAttrs} ${talkHandlers} aria-pressed="${this._talkRequested ? "true" : "false"}">
                <ha-icon icon="mdi:microphone"></ha-icon>
                <span>${talkLabel}</span>
              </button>
              <div class="hik-audio-note compact">
                <ha-icon icon="mdi:information-outline"></ha-icon>
                <span>${muteDuringTalk ? "Speaker auto-mutes during talk to help prevent feedback." : "Speaker stays active while talking."} Talk mode: ${talkMode}.</span>
              </div>
            ` : `
              <div class="hik-audio-note fill">
                <ha-icon icon="mdi:information-outline"></ha-icon>
                <span>${playbackActive ? "Talk is disabled during playback." : "Talkback is unavailable with Home Assistant camera playback."}</span>
              </div>
            `}
          </div>
        </div>
      </div>
    `;
  }

  _noteConnection(cam, label) {
    if (!cam) return;
    const log = this._connectionLog ??= [];
    log.unshift({time:Math.floor(Date.now()/1000), entry:cam.entry_id, entity:cam.camera_entity, label});
    log.length = Math.min(log.length,100);
  }

  _trackConnections(cameras) {
    const current = new Map(cameras.map(c=>[c.camera_entity,c]));
    if (this._connectedCameras) {
      for (const [id,cam] of this._connectedCameras) if (!current.has(id)) this._noteConnection(cam,"Unavailable");
      for (const [id,cam] of current) if (!this._connectedCameras.has(id)) this._noteConnection(cam,"Connected");
    }
    this._connectedCameras = current;
  }

  _sampleLivePlayer(video, now, watch) {
    if (video?.paused && !video.error && video.readyState >= 2 && !video.ended) {
      watch.lastProgress = now;
      return "Paused";
    }
    const frames = video?.getVideoPlaybackQuality?.().totalVideoFrames;
    const position = frames > 0 ? frames : video?.currentTime;
    if (video && !video.error && !video.ended && video.readyState >= 2 && Number.isFinite(position) &&
        (position !== watch.position || video !== watch.video)) {
      Object.assign(watch,{position,video,lastProgress:now});
      if (now - (watch.stableSince ??= now) >= 60000) watch.retries = watch.nextRetry = 0;
      return "Playing";
    }
    if (now - watch.lastProgress < 20000) return watch.status || "Connecting";
    watch.stableSince = null;
    return "Stalled";
  }

  _watchLivePlayer(host, signature) {
    window.clearTimeout(this._liveCheck);
    const watch = this._liveHealth?.signature === signature ? this._liveHealth : {signature,retries:0};
    this._liveHealth = watch;
    Object.assign(watch,{lastProgress:Date.now(),status:"Connecting",video:null,stableSince:null});
    const check = () => {
      if (!this.isConnected || this._videoSignature !== signature || !host.isConnected || this._gridMode) {
        this._liveCheck = null;
        return;
      }
      const now = Date.now();
      const cam = this.selectedCamera;
      const attrs = this.getEntity(cam?.camera_entity)?.attributes;
      if (document.hidden || !host.getClientRects().length || !attrs || attrs.playback_active ||
          !this._cameraAvailable(this.getEntity(cam?.camera_entity)) ||
          this.getPlaybackState().requestBusy || this.getPlaybackState().seekToken || this._pendingMoves?.size || this._talkRequested) {
        watch.lastProgress = now;
        watch.stableSince = null;
      } else {
        const previous = watch.status;
        watch.status = this._sampleLivePlayer(this._findNestedSelector(host,"video"),now,watch);
        if (watch.status === "Stalled" && this._fallbackFromHD()) return;
        if (watch.status === "Stalled" && watch.retries < 3 && now >= (watch.nextRetry || 0)) {
          watch.nextRetry = now + [30000,60000,120000][watch.retries++];
          this._noteConnection(cam,"Live retry " + watch.retries);
          this._videoSignature = null;
          this.render();
          return;
        }
        if (previous !== watch.status && (this._videoAccessoryPanel === "health" ||
            previous === "Stalled" || watch.status === "Stalled")) this.render();
      }
      if (signature === this._videoSignature && watch === this._liveHealth) this._liveCheck = window.setTimeout(check,5000);
    };
    this._liveCheck = window.setTimeout(check,5000);
  }

  _renderDigitalZoom() {
    if (!this.config.digital_zoom || this._gridMode) return "";
    const button=(name,icon,label)=>this._uiButton("hc-zoom-"+name,icon,label,{iconOnly:true});
    return `<div class="hc-magnify" role="group" aria-label="Digital zoom">
      ${this._zoom ? `${button("out","minus","Zoom out")}
        <button id="hc-zoom-reset" class="hc-action" aria-label="Reset digital zoom" title="Reset digital zoom">1×</button>
        ${button("in","plus","Zoom in")}${button("close","close","Exit digital zoom")}` :
        button("open","magnify-plus-outline","Digital zoom")}
    </div>`;
  }

  _bindDigitalZoom(available) {
    const host=this.querySelector("#hikvision-video-host");
    if (!host || !available) this._zoom=null;
    if (!host) return;
    const button=(name,fn)=>this.querySelector("#hc-zoom-"+name)?.addEventListener("click",fn);
    const close=()=>{this._zoom=null;this.render();};
    button("open",()=>{
      if (this._ptzHoldActive) return;
      this._zoom={key:this._selectedKey,scale:1,x:0,y:0,points:new Map()};
      this.render();
      this.querySelector("#hc-zoom-in")?.focus({preventScroll:true});
    });
    const z=this._zoom;
    if (!z && !host.classList?.contains("hc-zooming")) return;
    host.classList.toggle("hc-zooming",!!z);
    if (!z) {
      host.onwheel=host.onpointerdown=host.onpointermove=host.onpointerup=null;
      host.onpointercancel=host.onlostpointercapture=host.ondblclick=host.onkeydown=null;
      host.removeAttribute("tabindex");
      host.removeAttribute("aria-label");
      host.style.removeProperty("--hc-magnification");
      return;
    }
    // Store pan as fractions of the viewport so the crop survives resizing.
    const apply=(scale,x,y)=>{
      z.scale=Math.min(8,Math.max(1,scale));
      const bound=(z.scale-1)/2;
      z.x=Math.max(-bound,Math.min(bound,x));
      z.y=Math.max(-bound,Math.min(bound,y));
      host.style.setProperty("--hc-magnification",`translate(${z.x*100}%,${z.y*100}%) scale(${z.scale})`);
      const reset=this.querySelector("#hc-zoom-reset");
      if (reset) reset.textContent=(Math.round(z.scale*10)/10)+"×";
    };
    const adjust=(ratio,from={x:0,y:0},to=from)=>{
      const scale=Math.min(8,Math.max(1,z.scale*ratio));
      apply(scale,to.x-(from.x-z.x)*scale/z.scale,to.y-(from.y-z.y)*scale/z.scale);
    };
    const center=points=>{
      const box=host.getBoundingClientRect();
      const [a,b=a]=points;
      return {x:((a.x+b.x)/2-box.left)/(box.width||1)-.5,
        y:((a.y+b.y)/2-box.top)/(box.height||1)-.5,
        distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
    };
    button("in",()=>adjust(1.25));
    button("out",()=>adjust(.8));
    button("reset",()=>apply(1,0,0));
    button("close",close);
    host.tabIndex=0;
    host.setAttribute("aria-label","Digital zoom. Scroll or pinch to zoom, drag or use arrows to pan.");
    host.onwheel=e=>{
      if (e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      adjust(e.deltaY<0?1.15:1/1.15,center([e]));
    };
    host.onpointerdown=e=>{
      if (e.button!==0 || z.points.size>=2) return;
      e.preventDefault();
      host.setPointerCapture(e.pointerId);
      z.points.set(e.pointerId,{x:e.clientX,y:e.clientY});
    };
    host.onpointermove=e=>{
      if (!z.points.has(e.pointerId)) return;
      const before=center(z.points.values());
      z.points.set(e.pointerId,{x:e.clientX,y:e.clientY});
      const after=center(z.points.values());
      adjust(after.distance/before.distance,before,after);
    };
    host.onpointerup=host.onpointercancel=host.onlostpointercapture=e=>{z.points.delete(e.pointerId);};
    host.ondblclick=()=>apply(1,0,0);
    host.onkeydown=e=>{
      const dir={ArrowLeft:[1,0],ArrowRight:[-1,0],ArrowUp:[0,1],ArrowDown:[0,-1]}[e.key];
      if (dir) apply(z.scale,z.x+dir[0]*.1,z.y+dir[1]*.1);
      else if (e.key==="+" || e.key==="=") adjust(1.25);
      else if (e.key==="-") adjust(.8);
      else return;
      e.preventDefault();
    };
    apply(z.scale,z.x,z.y);
  }

  _cameraFit() {
    const cam=this.selectedCamera;
    const a=this.getEntity(cam?.camera_entity)?.attributes;
    const identity=a?.display_key || cam?.camera_serial || cam?.identity_revision;
    if (!cam) return {};
    const key="hikvision.fit."+JSON.stringify([this._hass?.user?.id,cam.entry_id,cam.channel,cam.camera_entity,identity]);
    if (this._fitChoice?.key !== key) {
      this._fitChoice={key};
      this._fitChoice.temporary=!identity;
      if (!identity) return this._fitChoice;
      try {
        const value=window.localStorage.getItem(key);
        if (value) this._fitChoice.value=hikVideoFit(value);
      } catch { /* Use the card default when browser storage is blocked. */ }
    }
    return this._fitChoice;
  }

  _setCameraFit(value) {
    const choice=this._cameraFit();
    choice.value=value==="default" ? null : hikVideoFit(value);
    if (!choice.key || choice.temporary) return;
    try {
      if (choice.value) window.localStorage.setItem(choice.key,choice.value);
      else window.localStorage.removeItem(choice.key);
      choice.unsaved=false;
    } catch { choice.unsaved=true; }
  }

  _videoFit() {
    return hikVideoFit(this._cameraFit().value ?? this.config.video_fit);
  }

  _applyVideoFit(host) {
    const fit = HIK_VIDEO_FIT[this._videoFit()];
    const config = this._videoCardConfig;
    if (config?.type === "picture-entity" && config.fit_mode !== fit) {
      this._videoCardConfig = {...config, fit_mode:fit};
      this._videoCard?.setConfig?.(this._videoCardConfig);
    }
    const canvas = host?.querySelector?.("canvas[aria-label='Paused recording']");
    if (canvas) canvas.style.objectFit = fit;
  }

  _stopStreamReadings() {
    if (this._streamReadings) window.clearTimeout(this._streamReadings.timer);
    this._streamReadings = null;
  }

  // Read only the current player's counters while video diagnostics are visible.
  // Never open another stream or retain the browser's full WebRTC report.
  async _videoSample(video) {
    const peer = video.getRootNode?.().host?._peerConnection;
    if (peer?.getStats) {
      try {
        const reports = await peer.getStats();
        for (const stat of reports.values()) {
          if (stat.type !== "inbound-rtp" || (stat.kind || stat.mediaType) !== "video") continue;
          return {source:peer, connection:"WebRTC", id:stat.id, time:stat.timestamp, bytes:stat.bytesReceived,
            frames:stat.framesDecoded, fps:stat.framesPerSecond};
        }
      } catch { /* Some HA players only expose the video element. */ }
    }
    const quality = video.getVideoPlaybackQuality?.();
    return {source:video.srcObject || video.currentSrc, time:performance.now(),
      frames:quality ? quality.totalVideoFrames - (quality.droppedVideoFrames || 0) : video.webkitDecodedFrameCount,
      bytes:video.webkitVideoDecodedByteCount || undefined};
  }

  _videoRates(sample, previous) {
    const elapsed = sample.time - previous?.time;
    const comparable = sample.source === previous?.source && sample.id === previous?.id &&
      elapsed > 0 && elapsed < 10000;
    const delta = key => comparable && Number.isFinite(sample[key]) && sample[key] >= previous[key]
      ? (sample[key] - previous[key]) / elapsed : null;
    const frames = delta("frames"), bytes = delta("bytes");
    const fps = Number.isFinite(sample.fps) ? sample.fps : frames == null ? null : frames * 1000;
    return {fps:fps == null ? "—" : Math.round(fps*10)/10 + " FPS",
      bitrate:bytes == null ? "—" : Math.round(bytes*8) + " kbps"};
  }

  _watchStreamReadings() {
    const panel = this.querySelector("[data-stream-readings], [data-quality-overlay]");
    if (!panel || !this.isConnected || this._gridMode) return this._stopStreamReadings();
    const key = this._videoSignature;
    const current = this._streamReadings;
    const paint = values => {
      for (const name of ["resolution","fps","bitrate"]) {
        const slot = this.querySelector(`[data-stream-value="${name}"]`);
        if (slot) slot.textContent = values[name] || "—";
      }
      const connection=this.querySelector('[data-stream-value="connection"]');
      if (connection) connection.textContent=values.connection || "Unconfirmed";
      const badge=this.querySelector("[data-quality-overlay]");
      if (badge) {
        const health=this._liveHealth;
        const status=health && health.signature===key ? health.status : "";
        const label=status && status!=="Playing" && status!=="Connecting" ? status :
          values.resolution ? "Live" : "Connecting";
        badge.dataset.state=label;
        badge.textContent=[label,values.connection,values.resolution?.split(" · ")[0],values.fps,values.bitrate]
          .filter(v=>v && v!=="—").join(" · ");
      }
    };
    if (current && current.key === key) {
      if (current.panel !== panel) {
        current.panel = panel;
        paint(current.values);
      }
      return;
    }
    this._stopStreamReadings();
    const watch = this._streamReadings = {panel,key,values:{}};
    const active = () => this._streamReadings === watch && this.isConnected && key === this._videoSignature;
    const tick = async () => {
      if (!active()) return;
      const host = this.querySelector("#hikvision-video-host");
      const video = this._findNestedSelector(host,"video");
      const values = {};
      let sample;
      try {
        if (video?.readyState >= 2 && !video.error && !video.ended) {
          values.resolution = hikResolution(video.videoWidth,video.videoHeight);
          if (!video.paused) {
            sample = await this._videoSample(video);
            if (!active()) return;
            values.connection=sample.connection;
            Object.assign(values,this._videoRates(sample,watch.video === video ? watch.sample : null));
          }
        }
      } catch { /* Missing metrics must not interrupt playback. */ }
      if (!active()) return;
      if (video === this._findNestedSelector(host,"video")) {
        Object.assign(watch,{video,sample,values});
        paint(values);
      }
      watch.timer = window.setTimeout(tick,1500);
    };
    tick();
  }

  _freezeRecording(host) {
    // Keep only the decoded frame in this player. No image export, persistent
    // storage or background video connection is needed while paused.
    const video = this._findNestedSelector(host, "video");
    if (!video?.videoWidth || !video.videoHeight || video.readyState < 2 || video.error) return null;
    try {
      const frame = document.createElement("canvas");
      const scale = Math.min(1, 1920 / video.videoWidth, 1080 / video.videoHeight);
      frame.width = Math.max(1, Math.round(video.videoWidth * scale));
      frame.height = Math.max(1, Math.round(video.videoHeight * scale));
      frame.setAttribute("aria-label", "Paused recording");
      frame.style.objectFit = HIK_VIDEO_FIT[this._videoFit()];
      const outer = host.getBoundingClientRect();
      const box = video.getBoundingClientRect();
      if (outer.width && outer.height && box.width && box.height) {
        const style = getComputedStyle(video);
        const player = video.getRootNode().host;
        // HA's WebRTC and HLS players cap the video height against the viewport.
        // A percentage of the box measured at pause would preserve that cap
        // after exiting fullscreen, or miss it when entering fullscreen.
        const responsive = player?.matches("ha-web-rtc-player, ha-hls-player") &&
          Math.abs(box.width - outer.width) < 1 && Math.abs(box.top - outer.top) < 1;
        Object.assign(frame.style, {
          position: "absolute",
          left: `${100 * (box.left - outer.left) / outer.width}%`,
          top: `${100 * (box.top - outer.top) / outer.height}%`,
          width: `${100 * box.width / outer.width}%`,
          height: responsive ? "auto" : `${100 * box.height / outer.height}%`,
          ...(responsive ? {
            aspectRatio: style.aspectRatio === "auto" ? `${video.videoWidth} / ${video.videoHeight}` : style.aspectRatio,
            maxHeight: "var(--video-max-height, calc(100vh - 97px))",
          } : {}),
          objectFit: style.objectFit,
          objectPosition: style.objectPosition,
        });
      }
      frame.getContext("2d").drawImage(video, 0, 0, frame.width, frame.height);
      return frame;
    } catch {
      return null;
    }
  }

  renderVideo(cameraEntityId, streamMode, playbackMode = false, playbackPaused = false, playbackTime = "", pending = false) {
    if (this._gridMode) {
      if (this._videoCard || this._videoSignature) this._cleanupVideoCard();
      this._videoSignature = null;
      return;
    }
    const host = this.querySelector("#hikvision-video-host");
    if (!host) return;

    this._applyVideoFit(host);
    const requestedMode = String(streamMode || this.config.video_mode || "rtsp_direct").toLowerCase();
    const useSnapshot = !playbackMode && requestedMode === "snapshot";
    const source = {
      entity: cameraEntityId || "",
      camera: this._selectedKey,
      recording: playbackMode ? playbackTime : "",
      mode: playbackMode ? "playback" : requestedMode,
    };
    const signature = JSON.stringify({...source, paused: playbackPaused ? 1 : 0});
    // Resume can require a recorder round trip. Do not reconnect the old
    // recording or discard its still frame while waiting for confirmation.
    if (playbackMode && pending && !playbackPaused &&
        this._videoSignature === JSON.stringify({...source, paused:1}) && host.querySelector?.("canvas")) return;

    if (this._lastRenderedVideoSignature !== signature) {
      this._lastRenderedVideoSignature = signature;
      this._pushDebug("video", playbackMode ? "info" : "debug", "video_render_requested", playbackMode ? "Rendering playback video path" : "Rendering live video path", {
        camera_entity: cameraEntityId || "",
        requested_mode: requestedMode,
        playback_mode: playbackMode,
        provider: "homeassistant",
        use_snapshot: useSnapshot,
      }, "frontend");
    }

    if (playbackPaused) {
      if (this._videoSignature !== signature) {
        const frame = playbackMode && this._videoSignature === JSON.stringify({...source, paused:0})
          ? this._freezeRecording(host) : null;
        this._cleanupVideoCard();
        this._pushDebug("video", "info", "playback_paused", "Playback paused", { camera_entity: cameraEntityId || "" }, "frontend");
        if (frame) host.replaceChildren(frame);
        else host.innerHTML = '<div class="hik-empty" role="status">Paused · No decoded frame available</div>';
        this._videoSignature = signature;
      }
      return;
    }

    if (!cameraEntityId || !this.getEntity(cameraEntityId)) {
      if (this._videoSignature !== "missing-camera") {
        this._cleanupVideoCard();
        this._pushDebug("video", "error", "missing_camera_entity", "No camera entity available for video render", { camera_entity: cameraEntityId || "" }, "frontend");
        host.innerHTML = `<div class="hik-empty">No camera entity available</div>`;
        this._videoSignature = "missing-camera";
      }
      return;
    }

    if (this._videoSignature === signature && this._videoCard) {
      // HA may have mounted the player while the card was still detached.
      if (!playbackMode && !useSnapshot && this.isConnected && this._liveCheck == null)
        this._watchLivePlayer(host,signature);
      this._videoCard.hass = this._hass;
      if (this._videoCard.parentNode !== host) {
        host.innerHTML = "";
        host.appendChild(this._videoCard);
      }
      return;
    }

    if (this._videoMount?.signature === signature && this._videoMount.host === host) {
      if (!playbackMode && !useSnapshot && this.isConnected && this._liveCheck == null)
        this._watchLivePlayer(host,signature);
      return this._videoMount.promise;
    }
    this._cleanupVideoCard();
    host.innerHTML = `<div class="hik-empty hc-loading" role="status">${playbackMode ? "Loading recording…" : "Connecting to camera…"}</div>`;
    this._videoSignature = signature;

    if (!playbackMode && !useSnapshot && this.isConnected) this._watchLivePlayer(host,signature);
    const mount = this._videoMount = { signature, host };
    const active = () => this._videoMount === mount && this._videoSignature === signature &&
      this.querySelector("#hikvision-video-host") === host;
    mount.promise = Promise.resolve().then(() => window.loadCardHelpers()).then(async (helpers) => {
      if (!active()) return;
      try {
        const config = {
          type: "picture-entity",
          entity: cameraEntityId,
          camera_view: useSnapshot ? "auto" : "live",
          aspect_ratio: "16:9",
          fit_mode: HIK_VIDEO_FIT[this._videoFit()],
          show_name: false,
          show_state: false,
        };
        const videoCard = await helpers.createCardElement(config);
        if (!active()) {
          if (typeof videoCard.remove === "function") videoCard.remove();
          return;
        }
        videoCard.hass = this._hass;
        host.innerHTML = "";
        host.appendChild(videoCard);
        this._videoCard = videoCard;
        this._videoCardConfig = config;
        this._applyVideoFit(host);
        this._pushDebug("video", "info", "video_card_ready", "Video card created successfully", { camera_entity: cameraEntityId || "", snapshot_mode: useSnapshot }, "frontend");
        this._observeMediaElement(host);
        this._syncMediaAudio();
      } catch (err) {
        if (!active()) return;
        if (this._fallbackFromHD()) return;
        this._pushDebug("video", "error", "video_card_failed", "Unable to create live video card", { error: String(err?.message || err) }, "frontend");
        host.innerHTML = `<div class="hik-empty" role="alert">Unable to create live video card <button type="button" class="hc-action" data-video-retry>Retry</button></div>`;
      }
    }).catch((err) => {
      if (!active()) return;
      if (this._fallbackFromHD()) return;
      this._pushDebug("video", "error", "card_helpers_failed", "Unable to load card helpers", { error: String(err?.message || err || "unknown") }, "frontend");
      host.innerHTML = `<div class="hik-empty" role="alert">Unable to load card helpers <button type="button" class="hc-action" data-video-retry>Retry</button></div>`;
    }).finally(() => {
      if (this._videoMount === mount) this._videoMount = null;
    });
    return mount.promise;
  }

  _applyConfiguredStreamPreferences(refs = {}, camAttrs = {}, streamAttrs = {}, playbackActive = false) {
    if (!this._hass || playbackActive || !refs?.camera) return;
    if (this.selectedCamera?.camera_entity !== refs.camera ||
        !this._cameraAvailable(this.getEntity(refs.camera))) return;
    const desiredMode = this._normalizeConfiguredStreamMode(this.config?.stream_mode);
    const desiredChannel = this._getConfiguredStreamChannel();
    if (desiredMode === "auto" && desiredChannel === "auto") return;

    const entityId = String(refs.camera || "");
    if (!entityId) return;
    const state = this._configuredStreamPreferenceState || (this._configuredStreamPreferenceState = {});
    const currentMode = String(camAttrs?.stream_mode || streamAttrs?.stream_mode || "").toLowerCase();
    const currentChannel = this._normalizeConfiguredStreamChannel(camAttrs?.stream_profile || streamAttrs?.stream_profile || "");

    const maybeApply = (kind, desired, current, service, payloadKey) => {
      // Apply YAML once per camera identity. Later manual selections and
      // changes from other viewers must not start a profile-switch loop.
      const key = JSON.stringify([entityId,camAttrs.identity_revision,kind]);
      if (!desired || desired === "auto" || state[key] === desired) return;
      state[key] = desired;
      if (current === desired) return;
      this._pushDebug("service", "info", `configured_${kind}_requested`, `Applying configured ${kind.replace(/_/g, " ")}`, {
        entity_id: entityId,
        desired,
        current,
      }, "frontend");
      Promise.resolve(this._hass.callService("ha_hikvision_bridge", service, {
        entity_id: entityId,
        [payloadKey]: desired,
      })).catch((err) => {
        this._pushDebug("service", "warn", `configured_${kind}_failed`, `Configured ${kind.replace(/_/g, " ")} apply failed`, {
          entity_id: entityId,
          desired,
          error: String(err?.message || err || "unknown"),
        }, "frontend");
      });
    };

    maybeApply("stream_mode", desiredMode, currentMode, "set_stream_mode", "mode");
    maybeApply("stream_channel", desiredChannel, currentChannel, "set_stream_profile", "profile");
  }

  _cleanupGridVideoCards() {
    this._clearChannelZero();
    this._gridMount = null;
    this._gridAudioKey = null;
    if (this._gridAudioTimer) clearTimeout(this._gridAudioTimer);
    this._gridAudioTimer = null;
    if (this._gridFocusTransitionTimer) {
      clearTimeout(this._gridFocusTransitionTimer);
      this._gridFocusTransitionTimer = null;
    }
    this._gridPendingFocusChannel = null;
    if (!(this._gridVideoCards instanceof Map)) {
      this._gridVideoCards = new Map();
      return;
    }
    this._gridVideoCards.forEach((card) => {
      try {
        if (typeof card?.remove === "function") card.remove();
        else if (card?.parentNode) card.parentNode.removeChild(card);
      } catch (err) {}
    });
    this._gridVideoCards.clear();
  }

  _getMotionActiveChannels() {
    const active = [];
    for (const cam of this.cameras || []) {
      if (this._cameraHasMotion(cam)) active.push(this._cameraKey(cam));
    }
    return active;
  }

  _getPriorityMotionChannel(activeChannels = []) {
    if (!Array.isArray(activeChannels) || !activeChannels.length) return "";
    return String(activeChannels[activeChannels.length - 1] || "");
  }

  _updateGridAudioFocus() {
    if (!this._gridMode || !(this._gridVideoCards instanceof Map)) return;
    let waiting = false;
    let primary = null;
    this._gridVideoCards.forEach((card, channel) => {
      const media = this._findNestedMediaElement(card);
      if (!media) {
        waiting = true;
      } else if (channel === this._gridAudioKey && this._speakerEnabled) {
        primary = media;
      } else {
        try {
          media.muted = true;
          media.volume = 0;
        } catch (err) {}
      }
    });
    // Silence the previous tile before starting any new audio.
    if (primary) {
      try {
        primary.volume = this._getVideoVolumeFraction();
        primary.muted = false;
        primary.play?.()?.catch?.(() => {});
      } catch (err) {}
    }
    return waiting;
  }

  _resolveGridFocusChannel() {
    const now = Date.now();
    if (this._gridManualFocusUntil > now && this._gridFocusChannel != null) return String(this._gridFocusChannel);
    const active = this._getMotionActiveChannels();
    if (active.length) {
      const next = this._getPriorityMotionChannel(active);
      if (next && String(next) !== String(this._gridFocusChannel || "")) {
        this._gridPendingFocusChannel = String(next);
        if (!this._gridFocusTransitionTimer) {
          this._gridFocusTransitionTimer = setTimeout(() => {
            this._gridFocusChannel = String(this._gridPendingFocusChannel || this._gridFocusChannel || next);
            this._gridPendingFocusChannel = null;
            this._gridMotionFocusUntil = Date.now() + 12000;
            this._gridFocusTransitionTimer = null;
            this.render();
            setTimeout(() => this._updateGridAudioFocus(), 0);
          }, 1200);
        }
      } else if (next) {
        this._gridFocusChannel = String(next);
        this._gridMotionFocusUntil = now + 12000;
      }
      return String(this._gridFocusChannel || next || "");
    }
    if (this._gridFocusTransitionTimer || this._gridMotionFocusUntil > now) return String(this._gridFocusChannel || "");
    const selected = this.selectedCamera;
    return selected ? this._cameraKey(selected) : "";
  }

  _channelZeroPlan(cameras) {
    if (this.config.grid_source !== "channel_zero") return null;
    const entry = cameras[0]?.entry_id;
    if (!entry || cameras.some(cam => cam.entry_id !== entry)) {
      return {reason:"Channel Zero needs one recorder"};
    }
    if (cameras.some(cam => this.getEntity(cam.camera_entity)?.attributes?.playback_active)) {
      return {reason:"Individual feeds during playback"};
    }
    if (this._zeroFallback) return {reason:this._zeroFallback};
    const sources = Object.entries(this._hass?.states || {}).filter(([id, state]) => {
      const registry = this._hass.entities?.[id];
      return id.startsWith("camera.") && state?.attributes?.bridge_role === "channel_zero" &&
        state.attributes.entry_id === entry && !state.attributes.restored && state.attributes.online !== false &&
        !["unavailable","unknown"].includes(state.state) &&
        (!registry?.platform || registry.platform === "ha_hikvision_bridge") &&
        (!registry?.config_entry_id || registry.config_entry_id === entry);
    });
    if (sources.length !== 1) return {reason:"Channel Zero unavailable · Check bridge options"};
    const raw = String(this.config.channel_zero_layout || "").trim();
    // Keep empty positions fixed. Never shift tile targets after a camera drops out.
    let rows;
    if (raw) {
      rows = raw.split("/").map(row => row.split(",").map(id => id.trim()));
      if (rows.length > 8 || rows[0].length > 8 || rows.some(row => row.length !== rows[0].length ||
          row.some(id => !/^(0|[1-9]\d{0,2})$/.test(id)))) {
        return {reason:"Check Channel Zero layout"};
      }
    } else {
      const missing = this._unavailableCameras().filter(cam => this._entryForEntity(cam.camera_entity) === entry && cam.channel);
      const highest = Math.max(...[...cameras, ...missing].map(cam => Number(cam.channel)));
      if (!Number.isInteger(highest) || highest < 1 || highest > 64) return {reason:"Set Channel Zero layout"};
      const side = Math.max(2, Math.ceil(Math.sqrt(highest)));
      rows = Array.from({length:side}, (_, r) => Array.from({length:side}, (_, c) => String(r * side + c + 1)));
    }
    const positions = rows.flat();
    const mapped = positions.filter(id => id !== "0");
    if (!mapped.length || new Set(mapped).size !== mapped.length ||
        !cameras.some(cam => mapped.includes(String(cam.channel)))) return {reason:"Check Channel Zero layout"};
    return {entity:sources[0][0], positions, columns:rows[0].length, rows:rows.length};
  }

  _renderChannelZero(plan, cameras) {
    const cells = plan.positions.map(id => {
      const cam = id !== "0" && cameras.find(item => String(item.channel) === id);
      if (!cam) return "<span></span>";
      const name = this.escapeHtml(cam.name || "Camera " + id);
      return `<button type="button" data-zero-camera="${this.escapeHtml(this._cameraKey(cam))}"
        aria-label="Open channel ${id} · ${name}" title="${name}"><span>${id}</span></button>`;
    }).join("");
    return `<div id="hik-channel-zero" class="hc-zero" data-source="${this.escapeHtml(plan.entity)}">
      <div class="hc-grid-title">Channel Zero · One live stream
        <button type="button" data-grid-switch>Individual streams</button>
      </div>
      <div class="hc-zero-frame">
        <div class="hik-grid-media-host"></div>
        <div class="hc-zero-cells" role="group" aria-label="Open a camera from Channel Zero"
          style="grid-template-columns:repeat(${plan.columns},1fr);grid-template-rows:repeat(${plan.rows},1fr)">${cells}</div>
      </div>
    </div>`;
  }

  _mountChannelZero(entity) {
    const host = this.querySelector("#hik-channel-zero .hik-grid-media-host");
    if (!host) return;
    if (this._zeroPlayer?.host === host && this._zeroPlayer.entity === entity) {
      if (this._zeroPlayer.card) this._zeroPlayer.card.hass = this._hass;
      return;
    }
    this._cleanupGridVideoCards();
    const player = this._zeroPlayer = {host,entity};
    const active = () => this._gridMode && this._zeroPlayer === player && this._zeroPlan?.entity === entity;
    const fail = () => {
      if (!active()) return;
      this._zeroFallback = "Channel Zero video unavailable";
      this._pushDebug("video","warn","channel_zero_failed",this._zeroFallback);
      this.render();
    };
    player.timer = setTimeout(fail, 20000);
    return Promise.resolve().then(() => window.loadCardHelpers()).then(async helpers => {
      if (!active()) return;
      const card = await helpers.createCardElement({
        type:"picture-entity", entity, camera_view:"live", show_name:false, show_state:false,
        tap_action:{action:"none"}, hold_action:{action:"none"}
      });
      if (!active()) { card.remove?.(); return; }
      player.card = card;
      card.hass = this._hass;
      host.appendChild(card);
      const check = () => {
        if (!active()) return;
        const media = this._findNestedMediaElement(host);
        if (media) {
          media.muted = true;
          if (media.error) return fail();
          if (player.media !== media) {
            player.media = media;
            media.addEventListener("error", () => {
              if (player.media === media && this._findNestedMediaElement(host) === media) fail();
            }, {once:true});
          }
          if (media.readyState >= 2 && media.videoWidth > 0 && !media.paused) {
            clearTimeout(player.timer);
            return;
          }
        }
        player.poll = setTimeout(check, 400);
      };
      check();
    }).catch(fail);
  }

  _clearChannelZero() {
    const player = this._zeroPlayer;
    this._zeroPlayer = null;
    if (!player) return;
    clearTimeout(player.timer);
    clearTimeout(player.poll);
    player.card?.remove?.();
  }

  _renderGridView() {
    const cameras = this.cameras || [];
    const plan = this._zeroPlan = this._channelZeroPlan(cameras);
    if (plan?.entity) return this._renderChannelZero(plan, cameras);
    const focusedChannel = this._resolveGridFocusChannel();
    const focusCam = cameras.find(cam => this._cameraKey(cam) === focusedChannel) || cameras[0] || null;
    // An expired or unavailable motion target may differ from the stored override.
    this._gridAudioKey = focusCam ? this._cameraKey(focusCam) : null;
    this._updateGridAudioFocus();
    const cols = cameras.length <= 4 ? 2 : [5,6,9].includes(cameras.length) ? 3 : 4;
    const renderTile = (gridCam, focused = false) => {
      const motionEntity = this.getEntity(this.findEntityForChannel(gridCam.channel, "motion", gridCam));
      const onlineEntity = this.getEntity(this.findEntityForChannel(gridCam.channel, "online", gridCam));
      const motionActive = motionEntity?.state === "on";
      const attrs = this.getEntity(gridCam.camera_entity)?.attributes;
      const online = this._connectivity(attrs,onlineEntity);
      const recording = attrs?.playback_active === true;
      const name = this.escapeHtml(gridCam.name || `Camera ${gridCam.channel}`);
      const channel = this.escapeHtml(String(gridCam.channel).padStart(2, "0"));
      const label = `CH ${channel} · ${name}${recording ? ", Recording playback" : ""}${motionActive ? ", Motion" : ""}${online === null ? ", Connectivity unknown" : online ? "" : ", Offline"}`;
      return `
        <div class="hik-grid-tile ${focused ? "focused" : "secondary"} ${motionActive ? "motion" : ""}" data-grid-focus="${this.escapeHtml(this._cameraKey(gridCam))}" title="${label}" aria-label="${label}" aria-pressed="${focused}" role="button" tabindex="0">
          <div class="hik-grid-media-host" id="hik-grid-host-${this.escapeHtml(this._cameraKey(gridCam))}"></div>
          ${recording ? '<span class="hc-grid-recorded">Playback</span>' : online ? this._soundCaption(gridCam) : ""}
          <div class="hc-tile-label"><strong>${channel}</strong><span>${name}</span>
            ${focused && this._gridManualFocusUntil > Date.now() ? '<ha-icon icon="mdi:lock" title="Locked"></ha-icon>' : ""}
            ${motionActive ? '<ha-icon icon="mdi:motion-sensor"></ha-icon>' : ""}
            ${online === null ? '<ha-icon icon="mdi:help-circle-outline" title="Connectivity unknown"></ha-icon>' :
              !online ? '<ha-icon icon="mdi:lan-disconnect"></ha-icon>' : ""}</div>
        </div>`;
    };
    return `
      <div class="hik-grid-view" id="hik-grid-view" style="--grid-cols:${cols}">
        <div class="hc-grid-title">Grid view · ${cameras.length} cameras
          ${plan?.reason ? `<span role="status">${this.escapeHtml(plan.reason)}</span>` : ""}
          ${this._zeroFallback && plan ? '<button type="button" data-grid-switch>Retry Channel Zero</button>' : ""}
        </div>
        ${cameras.map(gridCam => renderTile(gridCam,gridCam === focusCam)).join("")}
      </div>`;
  }

  _mountGridStreams() {
    if (!this._gridMode || !this._hass) {
      this._cleanupGridVideoCards();
      return;
    }
    if (this._zeroPlan?.entity) return this._mountChannelZero(this._zeroPlan.entity);
    this._clearChannelZero();
    const mount = this._gridMount = Symbol("grid");
    const active = () => this._gridMode && this._gridMount === mount;
    return Promise.resolve().then(() => window.loadCardHelpers()).then(async (helpers) => {
      if (!active()) return;
      const cameras = this.cameras || [];
      const keep = new Set();
      for (const gridCam of cameras) {
        const channel = this._cameraKey(gridCam);
        keep.add(channel);
        const selector = `#hik-grid-host-${CSS.escape(channel)}`;
        const host = this.querySelector(selector);
        if (!host) continue;
        const existing = this._gridVideoCards.get(channel);
        if (existing) {
          existing.hass = this._hass;
          if (existing.parentNode !== host) {
            host.innerHTML = "";
            host.appendChild(existing);
          }
          continue;
        }
        try {
          const card = await helpers.createCardElement({
            type: "picture-entity",
            entity: gridCam.camera_entity,
            camera_view: "live",
            show_name: false,
            show_state: false,
          });
          if (!active() || this.querySelector(selector) !== host) {
            card.remove?.();
            return;
          }
          card.hass = this._hass;
          card.style.display = "block";
          card.style.width = "100%";
          card.style.height = "100%";
          host.innerHTML = "";
          host.appendChild(card);
          this._gridVideoCards.set(channel, card);
        } catch (err) {
          if (!active() || this.querySelector(selector) !== host) return;
          host.innerHTML = `<div class="hik-empty">Unable to load camera</div>`;
        }
      }
      Array.from(this._gridVideoCards.keys()).forEach((key) => {
        if (!keep.has(String(key))) {
          const card = this._gridVideoCards.get(key);
          try {
            if (typeof card?.remove === "function") card.remove();
            else if (card?.parentNode) card.parentNode.removeChild(card);
          } catch (err) {}
          this._gridVideoCards.delete(key);
        }
      });
      if (this._gridAudioTimer) clearTimeout(this._gridAudioTimer);
      const sync = (remaining) => {
        if (!active()) return;
        this._gridAudioTimer = null;
        if (this._updateGridAudioFocus() && remaining > 0) {
          this._gridAudioTimer = setTimeout(() => sync(remaining - 1), 250);
        }
      };
      sync(20);
    }).catch(() => {
      if (!active()) return;
      const title = this.querySelector(".hc-grid-title");
      if (title) title.textContent = "Unable to load camera players. Reopen grid view to retry.";
    });
  }


  _resolveVersionInfo(info = {}, camAttrs = {}, dvr = {}, storage = {}) {
    const frontend = HIKVISION_BRIDGE_CARD_FRONTEND_VERSION;
    const backend = this.pickValue(
      [dvr, storage, camAttrs, info],
      [
        "backend_version",
        "integration_version",
        "bridge_version",
        "version",
        "component_version",
        "sw_version",
        "software_version"
      ],
      ""
    );
    return {
      frontend: String(frontend || "-").trim() || "-",
      backend: String(backend || "").trim() || "-",
    };
  }

  _panelToggleLabel(panelKey = "", isOpen = false) {
    const panelNames = {
      stream_mode: "Stream Mode Panel",
      storage: "NVR System Info Panel",
      alarm: "Alarm Dashboard Panel",
      audio_console: "Audio Console Panel",
      stream_info: "Stream Info Panel",
      camera_info: "Camera Info Panel",
      playback: "Playback Controls",
      debug: "Debug Dashboard Panel",
    };
    const panelName = panelNames[String(panelKey || "")] || "Panel";
    return `${isOpen ? "Hide" : "Show"} ${panelName}`;
  }

  _uiButton(id, icon, label, options = {}) {
    const name = this.escapeHtml(label);
    const current = options.active == null ? "" : ` aria-pressed="${!!options.active}"`;
    return `<button type="button" class="hc-action ${options.style || ""}" id="${id}"
      title="${name}" aria-label="${name}"${current} ${options.disabled ? "disabled" : ""}>
      <ha-icon aria-hidden="true" icon="mdi:${icon}"></ha-icon>${options.iconOnly ? "" : `<span>${name}</span>`}</button>`;
  }

  _renderControls(cam, speed, online, placement, open = true) {
    const key = this._cameraKey(cam);
    const state = this.getPTZState(cam);
    const pending = !!this._refocus || !!this._pendingMoves.get(key)?.size;
    const uncertain = this._positionUnknown.has(key);
    const locked = this._returningHome || !online;
    const cannotReturn = locked || uncertain || !(state.pan || state.tilt || state.zoom);
    const action = (...args) => this._uiButton(...args);
    const arrow = (name, pan, tilt) => `<button type="button" class="ptz-btn hc-${name}" id="hc-pan-${name}"
      data-pan="${pan}" data-tilt="${tilt}" title="Move ${name}" aria-label="Move ${name}" ${locked ? "disabled" : ""}>
      <ha-icon icon="mdi:chevron-${name}"></ha-icon></button>`;
    const lens = (service, direction, label, icon) => `<button type="button" class="lens-btn"
      id="hc-${service}-${direction}" data-service="${service}" data-direction="${direction}"
      title="${label}" aria-label="${label}" ${locked ? "disabled" : ""}><ha-icon icon="mdi:${icon}"></ha-icon></button>`;
    const presets = (Array.isArray(cam.presets) ? cam.presets : []).map(item => {
      const id = Number(item?.id ?? item?.preset ?? item?.number ?? item);
      if (!Number.isInteger(id) || id < 1) return "";
      return `<button class="preset-btn" type="button" data-preset="${id}" ${locked ? "disabled" : ""}>${this.escapeHtml(item?.name || item?.label || `Preset ${id}`)}</button>`;
    }).join("");
    const pad = `<div class="hik-video-ptz-overlay hc-video-controls ${locked ? "is-disabled" : "is-ready"}" role="group" aria-label="PTZ video overlay" ${open ? "" : "hidden"}>
        <div class="hc-pad-wrap">
          <div class="hc-pad" role="group" aria-label="Pan and tilt">
            ${arrow("up",0,1)}${arrow("left",-1,0)}
            ${action("hik-center-overlay","home-import-outline","Return home",{iconOnly:true,disabled:cannotReturn})}
            ${arrow("right",1,0)}${arrow("down",0,-1)}
          </div>
          <div class="hc-zoom">${lens("zoom",1,"Zoom in","plus")}<span>Zoom</span>${lens("zoom",-1,"Zoom out","minus")}</div>
        </div>
      </div>`;
    const settings = `<section class="hc-sheet hc-controls" aria-label="Camera controls">
      <div class="hc-row"><strong>Camera controls</strong>
       <span role="status" class="hc-secondary" data-hc-motion>${locked ? (online === null ? "Connectivity unknown" : online ? "Returning…" : "Offline") : pending ? "Moving…" :
        uncertain ? "Check position" : this.config.show_position_info === false ? "" :
        `Pan ${state.pan} · Tilt ${state.tilt} · Zoom ${state.zoom}`}</span></div>
      <div class="hc-control-body speed-${this.escapeHtml(placement)}">
        <div class="hc-settings">
          <label class="hc-range"><span class="hc-row">Speed <output for="hik-speed">${speed}</output></span>
          <input type="range" id="hik-speed" min="1" max="100" value="${speed}"></label>
          <div class="hc-pair">
          ${action("hik-set-home","home-plus-outline","Set home",{disabled:locked || pending || uncertain})}
          ${action("hik-return-home","home-import-outline","Return home",{disabled:cannotReturn})}
          </div>
        </div>
      </div>
      ${presets ? `<div class="hc-presets">${presets}</div>` : ""}
      <details class="hc-advanced" ${this._lensOpen ? "open" : ""}><summary>Focus and iris</summary>
        <div class="hc-row"><div class="hc-pair">${lens("focus",-1,"Focus near","minus")}Focus${lens("focus",1,"Focus far","plus")}</div>
          <div class="hc-pair">${lens("iris",-1,"Close iris","minus")}Iris${lens("iris",1,"Open iris","plus")}</div>
          ${action("hik-refocus-overlay","focus-auto","Refocus",{disabled:locked || pending})}
        </div>
      </details>
    </section>`;
    return {pad, settings};
  }

  _setRecentTime(minutes) {
    const state = this.getPlaybackState();
    if (state.requestBusy || ![5,15,60].includes(minutes)) return;
    const instant = Math.floor(Date.now()/1000)*1000 - minutes*60000;
    state.quickInstant = new Date(instant).toISOString();
    state.currentTime = state.pendingTime = this.formatDateTimeLocal(instant);
    state.seekToken = null;
    this.render();
  }

  _recordingStatus(state, active, video = null) {
    if (state.requestBusy) return state.returningLive ? "Returning to live…" :
      active ? "Seeking…" : "Searching for recording…";
    if (state.seekToken?.settled) return active ? "Seeking…" : "Waiting for recorder…";
    if (!active) return "No recording playing";
    if (state.paused) return "Paused";
    if (!video) return "Loading recording…";
    if (video.error) return "Recording unavailable";
    if (video.ended) return "Recording ended";
    if (video.seeking) return "Seeking…";
    if (video.readyState < 2 || !video.videoWidth) return "Buffering…";
    if (video.paused) return "Paused";
    return video.readyState >= 3 ? "Playing recording" : "Buffering…";
  }

  _startRecordingMedia(state, video, manual = false) {
    // HA can mount a fully decoded but paused video after a recording seek.
    // Try once per source and leave a direct user gesture for autoplay blocks.
    if (!video || state.paused || state.requestBusy || state.seekToken ||
        video.error || video.ended || video.seeking || video.readyState < 2 ||
        !video.videoWidth || typeof video.play !== "function") return;
    this._recordingStarts ??= new WeakMap();
    const source = video.currentSrc || "";
    if (!manual && this._recordingStarts.get(video) === source) return;
    this._recordingStarts.set(video,source);
    if (!video.paused) return;
    if (!this._speakerEnabled) video.muted = true;
    try {
      video.play()?.catch?.(() => {}); // The watcher checks actual playback on each tick.
    } catch {}
  }

  _watchRecording(state, active) {
    window.clearTimeout(this._playbackWatch);
    if (!this.isConnected || this._gridMode || !(active || state.seekToken || state.requestBusy)) return;
    const key = this._selectedKey;
    const start = this._playbackTickerText().replace("T"," ");
    const refresh = () => {
      if (!this.isConnected || this._selectedKey !== key || this._gridMode) return;
      const host = this.querySelector("#hikvision-video-host, #hc-playback-empty");
      if (!host) return;
      if (state.seekToken?.settled && Date.now() - state.seekToken.sent > 15000) {
        state.seekToken = null;
        state.requestError = "The recorder did not confirm that time. Try a different start time.";
        this.render();
        return;
      }
      const video = active ? this._findNestedSelector(host,"video") : null;
      const slider = this.querySelector("#hc-timeline");
      if (active && !state.requestBusy && !state.seekToken) {
        const attrs = this.getEntity(this.selectedCamera?.camera_entity)?.attributes || {};
        this._startRecordingMedia(state,video);
        const position = this._recordingPosition(state,attrs,video);
        const daySlider = this.querySelector("#hc-day-seek");
        if (daySlider && position!=null && position/1000>=Number(daySlider.min) && position/1000<=Number(daySlider.max)
            && !daySlider.matches(":focus, :active")) {
          daySlider.value = String(Math.floor(position/1000));
          this.querySelector("#hc-strip-position").textContent = new Date(position).toLocaleTimeString();
        }
        if (slider && position != null && !slider.matches(":focus, :active")) {
          slider.value = String(position);
          const stamp = this.formatDateTimeLocal(position).replace("T"," ");
          slider.setAttribute("aria-valuetext",stamp);
          const label = this.querySelector('output[for="hc-timeline"]');
          if (label && label.textContent !== stamp) label.textContent = stamp;
        }
      }
      let text = this._recordingStatus(state,active,video);
      if (active && !video && host.querySelector("[data-video-retry]")) text = "Recording unavailable";
      const set = (selector,value) => {
        const el = this.querySelector(selector);
        if (el && el.textContent !== value) el.textContent = value;
      };
      const startVideo = this.querySelector("#hc-start-recording-video");
      const pause = this.querySelector("#hik-playback-pause-overlay");
      const needsGesture = text === "Paused" && !state.paused;
      if (startVideo) startVideo.hidden = !needsGesture;
      if (pause) pause.hidden = needsGesture;
      set("[data-playback-status]",needsGesture ? "Video paused · press Play video" : text);
      if (active) set(".hc-feed.recorded",text + (start ? " · Start " + start : ""));
      if (!state.paused) this._playbackWatch = window.setTimeout(refresh,500);
    };
    refresh();
  }

  _renderRecording(attrs, state, choices, active) {
    const start = Date.parse(attrs.playback_clip_start_time);
    const end = Date.parse(attrs.playback_clip_end_time);
    const selected = (state.paused ? state.pausedAt : null) ?? Date.parse(attrs.playback_requested_time || attrs.playback_clip_start_time || state.currentTime);
    const timeline = active && Number.isFinite(start) && Number.isFinite(end) && end - start >= 1000;
    const cursor = Math.max(start, Math.min(end - 1000, Number.isFinite(selected) ? selected : start));
    const clock = n => this.escapeHtml(this.formatDateTimeLocal(n).replace("T", " "));
    const jump = this.formatPlaybackPreset(Number(state.preset || 1) * this._getPlaybackRate());
    const busy = !!state.requestBusy;
    const error = state.requestError || attrs.playback_error;
    const action = (...args) => this._uiButton(...args);
    return `<section class="hc-sheet hc-play" aria-label="Playback controls">
      <div class="hc-row"><strong>Playback</strong>
        <span role="status" class="hc-play-status" data-playback-status>${this._recordingStatus(state,active)}</span></div>
      ${!active && !busy && !state.seekToken ? `<div class="hc-secondary">Choose a start time or a recent shortcut, then press Play.</div>` : ""}
      ${state.pendingTime && (busy || state.seekToken || active) ? `<div class="hc-secondary">${busy || state.seekToken ? "Requested" : "Selected"} · ${this.escapeHtml(state.pendingTime.replace("T"," "))}</div>` : ""}
      ${error ? `<div role="alert" class="hc-warning">${this.escapeHtml(String(error))}</div>` : ""}
      ${timeline ? `<div class="hc-range">
        <label class="hc-row" for="hc-timeline">Recording window <output for="hc-timeline">${clock(cursor)}</output></label>
        <input type="range" id="hc-timeline" min="${start}" max="${end-1000}" step="1000" value="${cursor}" aria-valuetext="${clock(cursor)}" ${busy ? "disabled" : ""}>
        <div class="hc-row hc-secondary"><span>${clock(start)}</span><span>${clock(end)}</span></div>
      </div>` : ""}
      <div class="hc-recent" role="group" aria-label="Set start time">
        ${[5,15,60].map(n => `<button type="button" class="hc-action" id="hc-ago-${n}" data-ago="${n}" ${busy ? "disabled" : ""}>${n === 60 ? "1 hr" : n + " min"} ago</button>`).join("")}
      </div>
      <div class="hc-fields">
        <label>Start time<input id="hik-playback-time-overlay" type="datetime-local" step="1" value="${this.escapeHtml(state.currentTime || "")}"></label>
        <label>Jump<select id="hik-playback-preset-overlay">${choices.map(v=>`<option value="${v}" ${Number(state.preset)===v?"selected":""}>${this.escapeHtml(this.formatPlaybackPreset(v))}</option>`).join("")}</select></label>
        <label>Multiplier<select aria-label="Jump multiplier" id="hik-playback-rate-overlay">${[1,2,5,10,20].map(v=>`<option value="${v}" ${this._getPlaybackRate()===v?"selected":""}>${v}×</option>`).join("")}</select></label>
      </div>
      <div class="hc-transport">
        ${action("hik-playback-back-overlay","rewind","−"+jump,{disabled:busy})}
        ${active ? state.paused ? action("hik-playback-resume-overlay","play","Resume",{disabled:busy}) : action("hik-playback-pause-overlay","pause","Pause",{disabled:busy}) : ""}
        ${active && !state.paused ? '<button type="button" class="hc-action hc-primary" id="hc-start-recording-video" hidden>Play video</button>' : ""}
        ${action("hik-playback-forward-overlay","fast-forward","+"+jump,{disabled:busy})}
        ${action("hik-playback-start-overlay","play-circle-outline",active ? "Go to time" : "Play",{disabled:busy,style:active ? "" : "hc-primary"})}
        ${action("hik-playback-stop-overlay","cctv","Return to live",{style:active ? "hc-primary" : ""})}
      </div>
      ${this._renderDayStrip(attrs,state)}
    </section>`;
  }

  _runPlayback(action, returningLive = false) {
    const state = this.getPlaybackState();
    state.returningLive = returningLive;
    const request = state.requestBusy = Symbol("playback");
    state.requestError = "";
    let result;
    try { result = action(); } catch (err) { result = Promise.reject(err); }
    if (!state.seekToken) this.render();
    return Promise.resolve(result).catch(() => {
      if (state.requestBusy === request) state.requestError = "Playback request failed. Check the time and recorder connection.";
    }).finally(() => {
      if (state.requestBusy === request) {
        state.requestBusy = null;
        this.render();
      }
    });
  }


  _activeAlarmNames(dashboard) {
    return [...dashboard.cameraAlarmRows, ...dashboard.nvrAlarmRows]
      .filter(row => row.value === "Active").map(row => row.name).join(" · ");
  }

  _healthRows(versions, refs, globals) {
    const usable = id => {
      const e = this.getEntity(id);
      return e && !e.attributes?.restored && !["unknown","unavailable"].includes(e.state) ? e.attributes : {};
    };
    const dvr = usable(globals.dvr), storage = usable(globals.storage);
    const cam = this.selectedCamera;
    const microphones = usable(refs.audioStreamStatus);
    const diag = this._diagnosis?.key === this._cameraKey(cam) ? this._diagnosis : null;
    const online = this.cameras.filter(c=>c.entry_id===cam.entry_id).length;
    const missing = this._unavailableCameras().filter(c=>this._entryForEntity(c.camera_entity)===cam.entry_id);
    const elapsed = dvr.last_poll ? Math.max(0,Math.round(Date.now()/1000-dvr.last_poll)) : null;
    const alarm = this.alarmState(globals.alarmStream);
    const count = microphones.sentinel_listening?.length;
    const total = microphones.sentinel_total;
    const windows = microphones.sentinel_diagnostics?.windows;
    const skipped = windows ? 100 * microphones.sentinel_dropped / windows : NaN;
    const age = Date.now()-Date.parse(microphones.native_stream_last_audio);
    const active = microphones.native_stream_active;
    const offset = diag?.clock;
    const live = this._liveHealth;
    const player = live?.signature && live.signature === this._videoSignature ? live.status : null;
    const state = microphones.sentinel_status;
    const rows = [];
    const row = (label,value,warn=false)=>rows.push({label,value:value ?? "Unknown",warn});
    row("Cameras online",`${online} / ${online+missing.length}`,!!missing.length);
    row("Live player",player || "Not tested",player==="Stalled");
    row("Device response",Number.isFinite(dvr.device_info_ms) ? dvr.device_info_ms+" ms" : null);
    row("Last successful poll",elapsed==null ? null : elapsed+" s ago",elapsed>90);
    row("Alarm stream",alarm==="on" ? "Connected" : alarm==="off" ? "Disconnected" : null,alarm==="off");
    row("Storage",["healthy","ok","normal","warning","critical","error","degraded","failed"].includes(storage.storage_health)
      ? storage.storage_health : null,!!storage.failed_disks || ["warning","critical","error","degraded","failed"].includes(storage.storage_health));
    row("Audio input",active ? (age>=-5000 && age<15000 ? "Receiving" : "Waiting for audio") :
      active===false ? "Off" : null,!!active && !(age>=-5000 && age<15000));
    row("Sentinel",microphones.sentinel_enabled && Number.isInteger(total) ? `${count || 0} / ${total} listening` :
      microphones.sentinel_enabled===false ? "Off" : null,!!microphones.sentinel_enabled && count<total);
    row("Model",({running:"Ready",model_error:"Unavailable",loading:"Loading",off:"Off",retrying:"Retrying",cleanup_failed:"Stop failed"})[state],
      ["model_error","retrying","cleanup_failed"].includes(state));
    row("Analysis skipped",Number.isFinite(skipped) ? skipped.toFixed(2)+"%" : "No samples",skipped>5);
    row("Recorder clock",Number.isFinite(offset) ? (offset>0?"+":"")+offset+" s" : diag?.done || diag?.error ? "Unavailable" : "Not tested",
      !!diag?.error || (!!diag?.done && !Number.isFinite(offset)) || Math.abs(offset)>5);
    row("Recording search",diag?.search || (diag?.error?"Unavailable":"Not tested"),!!diag?.error || diag?.search==="Unavailable");
    row("Dashboard API",dvr.dashboard_api===1 ? "Compatible" : "Check bridge version",dvr.dashboard_api!==1);
    return rows;
  }

  _renderHealth(versions, refs, globals) {
    const text = value=>this.escapeHtml(String(value));
    const rows = this._healthRows(versions, refs, globals);
    const cam = this.selectedCamera;
    const diag = this._diagnosis?.key===this._cameraKey(cam) ? this._diagnosis : null;
    const recent = (this._connectionLog || []).filter(item=>item.entry===cam.entry_id);
    const issues = rows.filter(r=>r.warn).length;
    return `<section class="hc-sheet hc-health" aria-label="System health">
      <div class="hc-row"><strong>System health</strong><span class="hc-state ${issues?"hc-warn":"hc-secondary"}">${issues?issues+" need attention":"No warnings reported"}</span>
        <button class="hc-action" id="hc-health-close">Back</button></div>
      <p class="hc-secondary">${text(cam.name)} · Card ${text(versions.frontend)} · Bridge ${text(versions.backend)}</p>
      <div class="hc-health-grid">${rows.map(r=>`<div><small>${r.label}</small><strong class="${r.warn?"hc-warn":""}">${text(r.value)}</strong></div>`).join("")}</div>
      <p class="hc-secondary">Checks the recorder clock and the last hour of recordings for this camera. Video and audio use current readings. No streams are started.</p>
      <div class="hc-pair"><button class="hc-action hc-primary" id="hc-run-check" ${diag?.busy?"disabled":""}>${diag?.busy?"Checking…":"Run diagnostics"}</button>
        <button class="hc-action" id="hc-export-check">Download sanitized report</button></div>
      <p role="status">${diag?.error?"Checks unavailable. Check administrator access and bridge version.":diag?.done?"Last run "+text(new Date(diag.done).toLocaleTimeString()):""}</p>
      <strong>Connection history · this session</strong>
      <ol class="hc-activity">${recent.slice(0,20).map(item=>`<li>${text(new Date(item.time*1000).toLocaleTimeString())} · ${text(this.getEntity(item.entity)?.attributes?.friendly_name || item.entity)} · ${item.label}</li>`).join("") || "<li>No changes recorded</li>"}</ol>
    </section>`;
  }

  async _runDiagnostics() {
    const entity = this.selectedCamera.camera_entity;
    if (this._diagnosis?.busy) return;
    const check = this._diagnosis = {key:this._cameraKey(this.selectedCamera),busy:true};
    this.render();
    try {
      const data = await this._hass.callWS({type:"ha_hikvision_bridge/diagnostics",entity_id:entity});
      check.clock = Number.isFinite(data.clock_seconds) ? data.clock_seconds : null;
      check.search = ["Clips found","No clips in the last hour"].includes(data.search) ? data.search : "Unavailable";
      check.done = Date.now();
    } catch { check.error = true; }
    check.busy = false;
    if (this.isConnected && this._diagnosis===check) this.render();
  }

  _bindHealth(versions,refs,globals) {
    const click = (id,fn)=>this.querySelector("#hc-"+id)?.addEventListener("click",fn);
    click("health",()=>this._toggleVideoAccessoryPanel("health"));
    click("health-close",()=>this._toggleVideoAccessoryPanel("more"));
    click("run-check",()=>this._runDiagnostics());
    click("export-check",()=>{
      const report = {card:versions.frontend, bridge:/^\d+\.\d+\.\d+(?:b\d+)?$/.test(versions.backend) ? versions.backend : "Unknown",
        checks:this._healthRows(versions,refs,globals)};
      this.downloadDebugText(JSON.stringify(report,null,2),"bridge-health");
    });
  }

  _haDay(ms=Date.now()) {
    const fmt = new Intl.DateTimeFormat("sv-SE",{timeZone:this._hass.config?.time_zone,
      year:"numeric",month:"2-digit",day:"2-digit"});
    return fmt.format(ms);
  }

  async _loadActivity(day, recordings=false) {
    const cam = this.selectedCamera;
    if (!cam || !/^\d{4}-\d\d-\d\d$/.test(day)) return;
    const slot = recordings ? "_dayStrip" : "_activity";
    const scope = recordings ? this._cameraKey(cam) : cam.entry_id;
    const data = this[slot] = {scope,day,loading:true,rows:[],failed:0,limited:false,unknown:0};
    const cameras = recordings ? [cam] : this.cameras.filter(c=>c.entry_id===scope);
    const push = (camera,kind,event,label)=>{
      if (!Number.isSafeInteger(event.time) || event.time<=0 || event.time>=8640000000000) return;
      const key = this._cameraKey(camera);
      const playback = event.playback;
      const valid = Number.isSafeInteger(playback) && playback>60 && playback<8640000000000;
      data.rows.push({key,kind,label,time:event.time,confidence:event.confidence,
        playback:valid ? playback : null, id:JSON.stringify([key,kind,event.time,label])});
    };
    if (!recordings) {
      this._eventFilter = {key:"",kind:"",confidence:0,offset:0,group:true};
      const byEntity = new Map(cameras.map(c=>[c.camera_entity,c]));
      for (const change of this._connectionLog || []) {
        const camera = byEntity.get(change.entity);
        if (camera && this._haDay(change.time*1000)===day) push(camera,"System",change,change.label);
      }
      const stream = this.getEntity(this.findGlobalEntities().alarmStream);
      if (this.config.show_alarm_dashboard!==false && stream?.state==="on") {
        for (const message of stream.attributes.alarm_recent_messages || []) {
          const time = Math.floor(Date.parse(message.received)/1000);
          if (!time || message.result!=="applied" || this._haDay(time*1000)!==day) continue;
          const recorder = /^(disk|hd|io|alarmin)/i.test(message.type);
          const camera = recorder ? {entry_id:scope,channel:"recorder"} :
            cameras.find(c=>String(c.channel)===String(message.channel));
          if (camera) push(camera,"Alarm",{time},String(message.type)+" · "+message.state);
        }
      }
    }
    this.render();
    const pending = cameras.slice();
    const read = async ()=>{
      while (pending.length && this[slot]===data) {
        const camera = pending.shift();
        try {
          const result = await this._hass.callWS({type:"ha_hikvision_bridge/dashboard",
            entity_id:camera.camera_entity,day,recordings});
          if (result?.day!==day) throw new Error();
          if (recordings) {
            data.windows = result.windows;
            data.partial = result.partial;
            data.start = result.start;
            data.end = result.end;
            data.failed = Number(!!result.search_failed);
          }
          if (!result.motion && !result.sentinel) data.unknown++;
          for (const [field,kind] of [["motion","Motion"],["sentinel","Sound"]]) {
            if ((kind==="Motion" ? this.config.show_alarm_dashboard : this.config.show_audio_sentinel)===false) continue;
            const history = result[field];
            if (!Array.isArray(history?.events)) continue;
            if (history.total>history.events.length) data.limited = true;
            for (const event of history.events) push(camera,kind,event,
              kind==="Sound" ? String(event.label).replaceAll("_"," ") : "Motion");
          }
        } catch { data.failed++; }
      }
    };
    await Promise.all([read(),read()]);
    if (this[slot]!==data) return;
    data.rows.sort((a,b)=>b.time-a.time);
    data.loading = false;
    if (this.isConnected) this.render();
  }

  _incidents(rows,filter) {
    const groups = [], recent = new Map();
    for (const row of rows) {
      if ((filter.key && row.key!==filter.key) || (filter.kind==="Saved" ? !this._savedEvents?.has(row.id) :
        filter.kind && row.kind!==filter.kind) || (row.kind==="Sound" && row.confidence*100<filter.confidence)) continue;
      let group = recent.get(row.key);
      if (!filter.group || !group || group[0].time-row.time>10) {
        group = [];
        groups.push(group);
        recent.set(row.key,group);
      }
      group.push(row);
    }
    return groups;
  }

  _eventNames() {
    const entry = this.selectedCamera.entry_id;
    const names = new Map(this.cameras.filter(c=>c.entry_id===entry).map(c=>[this._cameraKey(c),c.name || "CH "+c.channel]));
    names.set(this._cameraKey({entry_id:entry,channel:"recorder"}),"Recorder");
    return names;
  }

  _eventGroups() {
    const names = this._eventNames();
    return this._incidents(this._activity.rows.filter(r=>names.has(r.key)),this._eventFilter);
  }

  _renderEvents() {
    const data = this._activity;
    if (!data || data.scope!==this.selectedCamera.entry_id) return '<button class="hc-action" id="hc-events">Load events for this recorder</button>';
    const f = this._eventFilter, names = this._eventNames();
    const text = s=>this.escapeHtml(String(s));
    const option = (k,v,selected)=>`<option value="${text(k)}" ${k===selected?"selected":""}>${text(v)}</option>`;
    const groups = data.loading ? [] : this._eventGroups();
    const buttons = this._shownEvents = [];
    const rows = groups.slice(f.offset,f.offset+12).map(group=>{
      const head=group[0];
      const play = group.findLast(r=>r.playback);
      const index = buttons.push({group,play})-1;
      const saved = group.some(r=>this._savedEvents?.has(r.id));
      return `<li><div class="hc-row"><strong>${text(names.get(head.key))}</strong>
        <span>${new Date(head.time*1000).toLocaleTimeString()}</span></div>
        <div class="hc-row"><span>${group.map(r=>text(r.label)+(r.kind==="Sound"?" "+Math.round(100*r.confidence)+"%":"")).join(" · ")}</span>
        <div class="hc-pair"><button class="hc-action" data-save-event="${index}" aria-pressed="${saved}">${saved?"Saved":"Save"}</button>
        ${play && this.config.show_playback_panel!==false ? `<button class="hc-action" data-open-event="${index}">▶ Play</button>`:""}</div></div></li>`;
    }).join("");
    return `<section class="hc-sheet" aria-label="Event centre">
      <div class="hc-row"><strong>Event centre · ${groups.length} ${f.group?"groups":"events"}</strong>
      <div class="hc-pair"><button class="hc-action" id="hc-refresh-events" ${data.loading?"disabled":""}>Refresh</button>
      <button class="hc-action" id="hc-event-back">Back</button></div></div>
      <div class="hc-fields">
        <label>Day in Home Assistant<input type="date" id="hc-event-day" max="${this._haDay()}" value="${data.day}"></label>
        <label>Camera<select data-filter="key">${option("","All cameras",f.key)}${[...names].map(([k,v])=>option(k,v,f.key)).join("")}</select></label>
        <label>Type<select data-filter="kind">${["","Motion","Sound","Alarm","System","Saved"].map(k=>option(k,k||"All events",f.kind)).join("")}</select></label>
        <label>Minimum sound confidence<select data-filter="confidence">${[0,50,60,70,80,90,95].map(v=>option(v,v+"%",f.confidence)).join("")}</select></label>
      </div>
      <div class="hc-row"><label><input type="checkbox" data-filter="group" ${f.group?"checked":""}> Group within 10 s</label>
        <button class="hc-action" id="hc-export-events" ${groups.length?"":"disabled"}>Export CSV</button></div>
      <p class="hc-secondary">Times use your browser clock. Alarms use recent recorder messages. Connections and bookmarks last for this session. Play changes the camera source for other viewers.</p>
      ${data.failed?`<p role="alert">${data.failed} camera histories unavailable. Check permissions and bridge version.</p>`:""}
      ${data.limited?"<p>Latest 512 events per type per camera. Full counts remain in history.</p>":""}
      ${data.unknown?"<p>Some cameras have no history for this day.</p>":""}
      <ol class="hc-activity">${rows || `<li role="status">${data.loading?"Loading events…":"No matching events"}</li>`}</ol>
      <div class="hc-row"><button class="hc-action" data-page-events="-12" ${f.offset?"":"disabled"}>Newer</button>
        <button class="hc-action" data-page-events="12" ${groups.length>f.offset+12?"":"disabled"}>Older</button></div></section>`;
  }

  _playEvent(row,lead=10) {
    if (!row?.playback || this.config.show_playback_panel===false || this.getPlaybackState().requestBusy) return;
    const index = this.cameras.findIndex(c=>this._cameraKey(c)===row.key);
    if (index<0) return;
    const cam = this.cameras[index];
    const attrs = this.getEntity(cam.camera_entity)?.attributes;
    const globals=this.findGlobalEntities();
    if (!attrs || !this._cameraAvailable(this.getEntity(cam.camera_entity)) ||
        !this._canShowPlaybackControls(this.getEntity(globals.storage)?.attributes,this.getEntity(globals.dvr)?.attributes,attrs)) return;
    try { this._channelTarget(cam); } catch { return; }
    if (this._cameraKey(this.selectedCamera)!==row.key) this.selectCamera(index);
    if (!this.selectedCamera || this._cameraKey(this.selectedCamera)!==row.key || this.getPlaybackState().requestBusy) return;
    this._videoAccessoryPanel = "";
    this._gridMode = this._controlsVisible = false;
    this._playbackOverlayVisible = true;
    return this._runPlayback(()=>this.startPlayback(new Date((row.playback-lead)*1000).toISOString()));
  }

  _bindEvents() {
    const click=(id,fn)=>this.querySelector("#hc-"+id)?.addEventListener("click",fn);
    click("events",()=>{
      this._videoAccessoryPanel="events";
      this._loadActivity(this._haDay());
    });
    click("event-back",()=>this._toggleVideoAccessoryPanel("more"));
    click("refresh-events",()=>this._loadActivity(this._activity.day));
    this.querySelector("#hc-event-day")?.addEventListener("change",e=>this._loadActivity(e.target.value));
    const f = this._eventFilter;
    this.querySelectorAll("[data-filter]").forEach(el=>el.onchange=()=>{
      f[el.dataset.filter] = el.type==="checkbox" ? el.checked : el.dataset.filter==="confidence" ? Number(el.value) : el.value;
      f.offset=0;
      this.render();
    });
    this.querySelectorAll("[data-page-events]").forEach(el=>el.onclick=()=>{
      f.offset=Math.max(0,f.offset+Number(el.dataset.pageEvents));
      this.render();
    });
    this.querySelectorAll("[data-open-event]").forEach(el=>el.onclick=()=>this._playEvent(this._shownEvents[el.dataset.openEvent]?.play,this._leadSeconds));
    this.querySelectorAll("[data-save-event]").forEach(el=>el.onclick=()=>{
      const group = this._shownEvents[el.dataset.saveEvent].group;
      const saved = this._savedEvents ??= new Set();
      const remove = group.some(r=>saved.has(r.id));
      for (const r of group) remove ? saved.delete(r.id) : saved.add(r.id);
      this.render();
    });
    click("export-events",()=>{
      const names=this._eventNames();
      const quote = v=>'"'+String(v).replace(/^[\s]*[=+@-]/,"'$&").replaceAll('"','""')+'"';
      const rows = this._eventGroups().flat().map(r=>[new Date(r.time*1000).toISOString(),names.get(r.key),r.kind,r.label,r.confidence??""].map(quote).join(","));
      this.downloadDebugText(["UTC,Camera,Type,Event,Confidence",...rows].join("\r\n"),"bridge-events","csv");
    });
  }

  _renderDayStrip(attrs,state) {
    const day = this._dayStrip;
    const active = day?.scope===this._cameraKey(this.selectedCamera);
    const when = Date.parse(attrs.playback_requested_time || state.currentTime);
    const date = active ? day.day : this._haDay(Number.isFinite(when) ? when : Date.now());
    const controls = `<div class="hc-row"><label>Recording day · HA time <input type="date" id="hc-strip-date" value="${date}" max="${this._haDay()}" ${active && day.loading?"disabled":""}></label>
      <button class="hc-action" id="hc-load-strip" ${active && day.loading?"disabled":""}>${active && day.loading?"Searching…":active?"Refresh timeline":"Load timeline"}</button></div>`;
    if (!active || day.loading) return controls;
    if (day.failed || !Array.isArray(day.windows) || !(day.end>day.start)) return controls+'<p role="status">Recording search unavailable. Check the date, bridge version and recorder access.</p>';
    const range = day.end-day.start;
    const span = Math.min(range,day.zoom || range);
    const focus = day.focus ?? (Number.isFinite(when) && when/1000>=day.start && when/1000<day.end ? when/1000 : day.start);
    const start = Math.floor(Math.max(day.start,Math.min(day.end-span,focus-span/2)));
    const end = start+span;
    const percent = t=>100*(t-start)/span;
    const clock = t=>new Date(t*1000).toLocaleTimeString();
    const options = (choices,current)=>choices.map(([n,label])=>`<option value="${n}" ${n===current?"selected":""}>${label}</option>`).join("");
    const events = day.rows.filter(r=>r.playback && r.playback>=day.start && r.playback<day.end).sort((a,b)=>a.playback-b.playback);
    day.markers = events;
    const bands = day.windows.filter(([a,b])=>b>start && a<end).map(([a,b])=>
      `<i title="${clock(a)} – ${clock(b)}" style="left:${percent(Math.max(a,start))}%;width:${100*(Math.min(b,end)-Math.max(a,start))/span}%"></i>`).join("");
    const markers = events.map((r,i)=>{
      if (r.playback<start || r.playback>=end) return "";
      const title = this.escapeHtml(clock(r.playback)+" · "+r.label);
      return `<button class="${r.kind==="Motion"?"motion":"audio"}" data-marker="${i}" title="${title}" aria-label="${title}" style="left:clamp(8px,${percent(r.playback)}%,100% - 8px)"></button>`;
    }).join("");
    const selected = Math.min(end-1,Math.max(start,focus));
    return `${controls}
      <div class="hc-pair"><label>Zoom <select id="hc-zoom-day">${options([[0,"Day"],[21600,"6 hours"],[3600,"1 hour"],[600,"10 min"],[60,"1 min"]],day.zoom||0)}</select></label>
      <label>Start before event <select id="hc-event-lead">${options([[0,"0 s"],[5,"5 s"],[10,"10 s"],[30,"30 s"],[60,"60 s"]],this._leadSeconds??10)}</select></label></div>
      <div class="hc-strip" role="group" aria-label="Recordings and events">${bands}${markers}</div>
      <div class="hc-secondary">Green · recorded &nbsp; Blue · motion &nbsp; Amber · sound &nbsp; · &nbsp; ${events.length} events</div>
      ${day.partial || day.limited ? '<p class="hc-warn">Partial results. Zooming does not load additional events.</p>' : ""}
      ${!day.windows.length && !day.partial ? "<p>No recordings reported for this day.</p>":""}
      <label class="hc-row" for="hc-day-seek">Seek by browser time <output id="hc-strip-position">${clock(selected)}</output></label>
      <input type="range" id="hc-day-seek" min="${start}" max="${end-1}" value="${Math.floor(selected)}" ${state.requestBusy?"disabled":""}>
      <div class="hc-row hc-secondary"><span>${clock(start)}</span><span>${clock(end-1)}</span></div>
      <div class="hc-pair"><button class="hc-action" data-next-event="-1" ${events.length?"":"disabled"}>Previous event</button>
      <button class="hc-action" data-next-event="1" ${events.length?"":"disabled"}>Next event</button></div>
      <div role="status" id="hc-strip-message">${this.escapeHtml(day.message || "")}</div>`;
  }

  _bindStrip() {
    const el=id=>this.querySelector("#hc-"+id);
    const date=el("strip-date");
    if (!date) return;
    el("load-strip").onclick=()=>this._loadActivity(date.value,true);
    date.onchange=()=>this._loadActivity(date.value,true);
    const strip=el("day-seek");
    if (!strip) return;
    const day=this._dayStrip;
    const seek=row=>{
      day.focus=row.playback;
      day.anchor=row;
      day.message="";
      return this._playEvent(row,this._leadSeconds);
    };
    el("zoom-day").onchange=e=>{
      day.zoom=Number(e.target.value);
      day.focus=Number(strip.value);
      this.render();
    };
    el("event-lead").onchange=e=>this._leadSeconds=Number(e.target.value);
    strip.oninput=()=>el("strip-position").textContent=new Date(Number(strip.value)*1000).toLocaleTimeString();
    strip.onchange=()=>{
      day.focus=Number(strip.value);
      day.anchor=null;
      day.message="";
      if (!day.windows.some(([a,b])=>day.focus>=a && day.focus<b)) {
        day.message=day.partial ? "Recording availability unknown here. Use Go to time to search." : "No recording reported at this time.";
        this.render();
        return;
      }
      this._playEvent({key:day.scope,playback:day.focus},0);
    };
    this.querySelectorAll("[data-marker]").forEach(btn=>btn.onclick=()=>seek(day.markers[btn.dataset.marker]));
    this.querySelectorAll("[data-next-event]").forEach(btn=>btn.onclick=()=>{
      const direction=Number(btn.dataset.nextEvent);
      const index=day.markers.indexOf(day.anchor);
      const row = index>=0 ? day.markers[index+direction] : direction>0 ?
        day.markers.find(r=>r.playback>=Number(strip.value)) : day.markers.findLast(r=>r.playback<=Number(strip.value));
      if (row) seek(row);
      else el("strip-message").textContent=direction>0?"Last event reached":"First event reached";
    });
  }

  _speakerTargets() {
    if (!this._renderPass) return this._withStateIndex(()=>this._speakerTargets());
    const entry = this.selectedCamera?.entry_id;
    if (!entry || this.config.show_talkback === false) return [];
    const cams = new Map(this.cameras.filter(cam => cam.entry_id === entry)
      .map(cam => [String(cam.channel), cam]));
    const rows = [];
    for (const [id,state] of this._renderPass.speakers) {
      if (!id.startsWith("media_player.")) continue;
      const a = state.attributes || {}, camera = cams.get(String(a.channel));
      const platform = this._hass.entities?.[id]?.platform;
      if (a.bridge_role !== "camera_speaker" || a.entry_id !== entry || !camera ||
          !a.identity_revision || a.identity_revision !== camera.identity_revision ||
          (platform && platform !== "ha_hikvision_bridge") || a.restored ||
          ["unavailable","unknown"].includes(state.state)) continue;
      rows.push({id, name:camera.name, channel:camera.channel, state:state.state, a,
        groupKey:JSON.stringify([id,entry,camera.channel,a.speaker_key||a.identity_revision]),
        key:JSON.stringify([id,entry,camera.channel,a.identity_revision])});
    }
    return rows.sort((a,b)=>Number(a.channel)-Number(b.channel));
  }

  _speakerDraft() {
    const key = "hikvision.speakers." + JSON.stringify([this._hass.user?.id, this.selectedCamera?.entry_id]);
    if (this._announcements?.key === key) return this._announcements;
    const d = this._announcements = {key, selected:new Set(), message:"", groupName:"", voice:"",
      groups:[], messages:[], busy:false, notice:""};
    try {
      const saved = JSON.parse(window.localStorage.getItem(key));
      d.messages = (saved?.messages || []).filter(v=>typeof v === "string" && v.length<=300).slice(0,12);
      d.groups = (saved?.groups || []).filter(g=>typeof g?.name === "string" && Array.isArray(g.targets)).slice(0,12);
    } catch { /* Storage is optional. */ }
    return d;
  }

  _saveSpeakers(d) {
    try {
      window.localStorage.setItem(d.key, JSON.stringify({messages:d.messages,groups:d.groups}));
      d.notice = "Saved on this browser";
    } catch { d.notice = "Browser storage unavailable · changes last only for this session"; }
    this._queueRender();
  }

  _speakerVoices() {
    return (this._renderPass?.voices ?? Object.entries(this._hass.states)).filter(([id,state]) => id.startsWith("tts.") &&
      state.state !== "unavailable" && !state.attributes?.restored);
  }

  _renderSpeakers() {
    const rows = this._speakerTargets(), voices = this._speakerVoices(), d = this._speakerDraft();
    const esc = v=>this.escapeHtml(v);
    const button = (id,icon,label,options)=>this._uiButton("hc-sp-"+id,icon,label,options);
    const count = rows.filter(row=>d.selected.has(row.key)).length;
    if (!d.voice && voices.length === 1) d.voice = voices[0][0];
    return `<section class="hc-sheet hc-speakers" aria-label="Camera speakers">
      <div class="hc-row"><div class="hc-pair"><ha-icon icon="mdi:bullhorn-outline"></ha-icon>
        <strong>Camera speakers</strong><span class="hc-secondary">${count} of ${rows.length} selected</span></div>
        ${button("back","chevron-left","Back")}</div>
      ${!rows.length ? '<div class="hc-warning">No compatible camera speakers are available on this recorder.</div>' : `
      <div class="hc-secondary">Select speakers for an announcement. Test plays a short chime on one camera.</div>
      <div class="hc-speaker-list">${rows.map((r,i)=>{
        const level = Math.round(100 * (r.a.volume_level ?? 0.5));
        const status = r.a.talk_active ? "Live Talk" : r.state === "playing" ? "Playing" :
          r.state === "buffering" ? "Preparing" : r.a.announcement_error ? "Last announcement failed" : "Idle";
        const queued = Number(r.a.queued) || 0;
        return `<div class="hc-output">
          <button class="hc-action" type="button" id="hc-sp-select-${i}" aria-pressed="${d.selected.has(r.key)}">
            <ha-icon icon="mdi:${d.selected.has(r.key)?"checkbox-marked-circle":"speaker"}"></ha-icon>
            <span>${esc(r.name)}</span></button>
          <div class="hc-row"><span class="hc-secondary">${status}${queued ? " · "+queued+" queued":""}</span>
            <output for="hc-sp-volume-${i}">${level}%</output></div>
          <input type="range" id="hc-sp-volume-${i}" min="0" max="100" value="${level}" aria-label="${esc(r.name)} announcement volume">
          <div class="hc-row">${button("test-"+i,"music-note","Test",{disabled:d.busy || r.a.talk_active || r.state !== "idle" || queued>0})}
            ${button("stop-"+i,"stop","Stop",{disabled:r.state==="idle" && !queued})}</div>
          ${r.a.announcement_error ? `<span role="alert" class="hc-warning">${esc(r.a.announcement_error)}</span>` : ""}
        </div>`;
      }).join("")}</div>
      <div class="hc-row"><div class="hc-pair">${button("all","select-all","Select all")}
        ${button("none","select-off","Clear")}</div>
        ${button("stop","stop-circle-outline","Stop selected",{disabled:!count})}</div>
      <div class="hc-pair hc-speaker-save"><input type="text" id="hc-sp-name" maxlength="36" placeholder="Group name" aria-label="Group name">
        ${button("save-group","account-multiple-plus-outline","Save group",{disabled:!count})}</div>
      ${this._speakerSaved(d.groups,"group")}
      <div class="hc-row"><strong>Announcement</strong><span class="hc-secondary">One speaker at a time · Live Talk takes priority</span></div>
      <label>Text-to-speech engine<select id="hc-sp-voice">
        <option value="">${voices.length ? "Choose a voice" : "Set up a text-to-speech provider in Home Assistant"}</option>
        ${voices.map(([id,s])=>`<option value="${esc(id)}" ${d.voice===id?"selected":""}>${esc(s.attributes?.friendly_name||id)}</option>`).join("")}
      </select></label>
      <textarea rows="3" maxlength="300" id="hc-sp-message" placeholder="Type a short message…" aria-label="Announcement"></textarea>
      <div class="hc-row">${button("save","bookmark-outline","Save message")}
        ${button("speak","bullhorn-outline","Announce to "+count,{style:"hc-primary",disabled:!count || d.busy || !voices.some(([id])=>id===d.voice)})}</div>
      <div class="hc-secondary">Saved messages and groups stay in this browser. Selecting one never plays audio.</div>
      ${this._speakerSaved(d.messages,"message")}`}
      <div role="status">${esc(d.notice)}</div>
    </section>`;
  }

  _speakerSaved(items, type) {
    return items.map((item,i)=>`<div class="hc-pair hc-sp-saved">
      <button class="hc-action" id="hc-sp-use-${type}-${i}" type="button"><ha-icon icon="mdi:${type==="group"?"speaker-multiple":"message-text-outline"}"></ha-icon>
        ${this.escapeHtml(type==="group"?item.name:item)}</button>
      <button class="hc-action" id="hc-sp-remove-${type}-${i}" type="button" aria-label="Remove saved ${type} ${i+1}"><ha-icon icon="mdi:close"></ha-icon></button>
    </div>`).join("");
  }

  async _sendSpeakerCommand(d, keys, action, volume) {
    const rows = this._speakerTargets().filter(row=>keys.has(row.key));
    const ids = rows.map(row=>row.id);
    const notify = text=>{d.notice=text; this._queueRender();};
    if (d !== this._speakerDraft() || !ids.length || ids.length !== keys.size)
      return notify("Speaker selection changed. Select the cameras again.");
    if (action === "speak" && (!d.message.trim() || !this._speakerVoices().some(([id])=>id===d.voice)))
      return notify("Choose a voice and enter a message.");
    const plays = action==="speak" || action==="test";
    if (plays && d.busy) return;
    if (plays) d.busy = true;
    notify(plays ? "Sending…" : "Updating…");
    try {
      if (action === "speak") {
        await this._hass.callService("tts","speak",{entity_id:d.voice,media_player_entity_id:ids,message:d.message.trim(),cache:false});
      } else if (action === "test") {
        await this._hass.callService("media_player","play_media",{entity_id:ids,media_content_id:"hikvision://speaker-test",media_content_type:"music"});
      } else if (action === "volume") {
        await this._hass.callService("media_player","volume_set",{entity_id:ids,volume_level:volume});
      } else if (action === "stop") {
        await this._hass.callService("media_player","media_stop",{entity_id:ids});
      }
      notify(plays ? "Sent to "+rows.map(r=>r.name).join(", ") : action==="stop" ? "Stop requested" : "Announcement volume updated");
    } catch { notify("Command failed. Check speaker availability and Home Assistant permissions."); }
    finally { if (plays) d.busy = false; }
  }

  _bindSpeakers() {
    const find = id=>this.querySelector("#hc-sp-"+id);
    const click = (id,fn)=>find(id)?.addEventListener("click",fn);
    click("open",()=>this._toggleVideoAccessoryPanel("speakers"));
    if (!find("back")) return;
    const d = this._speakerDraft(), rows = this._speakerTargets();
    const update = (text="")=>{d.notice=text;this._queueRender();};
    click("back",()=>this._toggleVideoAccessoryPanel("more"));
    rows.forEach((row,i)=>{
      const key = row.key;
      click("select-"+i,()=>{if(!d.selected.delete(key)) d.selected.add(key);update();});
      click("test-"+i,()=>this._sendSpeakerCommand(d,new Set([key]),"test"));
      click("stop-"+i,()=>this._sendSpeakerCommand(d,new Set([key]),"stop"));
      const level = find("volume-"+i);
      level.oninput = ()=>{this.querySelector('output[for="'+level.id+'"]').textContent=level.value+"%";};
      level.onchange = ()=>this._sendSpeakerCommand(d,new Set([key]),"volume",Number(level.value)/100);
    });
    if (!rows.length) return;
    click("all",()=>{d.selected=new Set(rows.map(r=>r.key));update();});
    click("none",()=>{d.selected.clear();update();});
    for(const [id,field] of [["name","groupName"],["message","message"]]){
      const input=find(id);
      input.value=d[field];
      input.oninput=()=>{d[field]=input.value;};
    }
    find("voice").onchange=e=>{d.voice=e.target.value;update();};
    click("speak",()=>this._sendSpeakerCommand(d,d.selected,"speak"));
    click("stop",()=>this._sendSpeakerCommand(d,d.selected,"stop"));
    click("save",()=>{
      const text=d.message.trim();
      if(!text) return update("Enter a message to save.");
      if(!d.messages.includes(text) && d.messages.length>=12) return update("Remove a saved message first.");
      d.messages=[text,...d.messages.filter(v=>v!==text)];
      this._saveSpeakers(d);
    });
    click("save-group",()=>{
      const name=d.groupName.trim();
      if(!name || !d.selected.size) return update("Enter a group name and select speakers.");
      if(d.groups.some(g=>g.name===name)) return update("Choose a different group name.");
      if(d.groups.length>=12) return update("Remove a group first.");
      const targets=rows.filter(r=>d.selected.has(r.key)).map(r=>r.groupKey);
      if(targets.length!==d.selected.size) return update("Speaker selection changed. Select the cameras again.");
      d.groups.push({name,targets});
      find("name").value=d.groupName="";
      this._saveSpeakers(d);
    });
    for(const [type,list] of [["group",d.groups],["message",d.messages]]) list.forEach((item,i)=>{
      click("use-"+type+"-"+i,()=>{
        if(type==="group"){
          const targets=item.targets.map(key=>rows.find(r=>r.groupKey===key));
          if(!targets.length || targets.some(r=>!r)){
            d.selected.clear();
            return update("Group unavailable. Check for offline or replaced cameras.");
          }
          d.selected=new Set(targets.map(r=>r.key));
        } else find("message").value=d.message=item;
        update();
      });
      click("remove-"+type+"-"+i,()=>{list.splice(i,1);this._saveSpeakers(d);});
    });
  }

  _qualityRows(profile) {
    const rows=this.cameras.map(cam=>{
      const a=this.getEntity(cam.camera_entity)?.attributes || {};
      const p=profile==="active" ? a.stream_profile : profile;
      const s=a.stream_settings?.[p] || (p===a.stream_profile ? {
        width:a.stream_width,height:a.stream_height,max_frame_rate:a.stream_max_frame_rate,
        bitrate_mode:a.stream_bitrate_mode,constant_bitrate:a.stream_bitrate,video_codec:a.stream_video_codec
      } : {});
      const fps=Number(s.max_frame_rate)/100;
      const rate=Number(s.constant_bitrate);
      return {cam,profile:p,values:[hikResolution(s.width,s.height),
        fps>0 ? fps+" FPS" : String(s.max_frame_rate)==="0" ? "Auto" : "—",
        rate>0 ? rate+" kbps"+(s.bitrate_mode==="VBR"?" cap":"") : "—",
        s.bitrate_mode || "—",s.video_codec || "—"]};
    });
    // Compute a majority per metric, ignoring unknown settings and ties.
    const groups=new Map();
    for (const row of rows) {
      const key=JSON.stringify([row.cam.entry_id,row.profile]);
      if (!groups.has(key)) groups.set(key,row.values.map(()=>({counts:new Map(),total:0,max:0})));
      const metrics=groups.get(key);
      row.values.forEach((value,i)=>{
        if (value==="—") return;
        const metric=metrics[i], count=(metric.counts.get(value)||0)+1;
        metric.total++;
        metric.counts.set(value,count);
        if (count>metric.max) { metric.max=count; metric.common=value; }
      });
    }
    for (const row of rows) {
      const metrics=groups.get(JSON.stringify([row.cam.entry_id,row.profile]));
      row.different=row.values.map((value,i)=>value!=="—" &&
        metrics[i].max>metrics[i].total/2 && metrics[i].common!==value);
    }
    return rows;
  }

  _renderQuality() {
    const esc=v=>this.escapeHtml(String(v));
    const profile=this._qualityProfile || "sub";
    const rows=this._qualityRows(profile);
    const offline=this._unavailableCameras();
    const labels=["Resolution","Max FPS","Bitrate","Mode","Codec"];
    const differences=rows.filter(r=>r.different.some(Boolean)).length;
    return `<section class="hc-sheet hc-quality" aria-label="Stream quality">
      <div class="hc-row"><strong>Stream quality</strong>${this._uiButton("hc-quality-back","chevron-left","Back")}</div>
      <div class="hc-row"><div class="hc-pair">${[["sub","Sub"],["main","Main"],["active","Active"]].map(([id,label])=>
        this._uiButton("hc-quality-"+id,"video-outline",label,{active:profile===id})).join("")}</div>
        <span class="hc-secondary">${rows.length} available · ${offline.length} unavailable</span></div>
      <p class="hc-secondary">Recorder settings · ${differences ? (differences===1 ? "1 camera differs" : differences+" cameras differ")+" from the majority for this profile on the same recorder." :
        "Differences from a majority are highlighted."} No additional streams are opened.</p>
      <div class="hc-compare"><div class="hc-compare-head"><b>Camera</b>${labels.map(l=>`<b>${l}</b>`).join("")}</div>
        ${rows.map(({cam,values,different,profile:p},i)=>`<div class="hc-compare-row">
          <button type="button" class="hc-action" data-quality-camera="${i}">${esc(cam.channel)} · ${esc(cam.name)}${profile==="active" ? " · "+esc(p || "—") : ""}</button>
          ${values.map((v,j)=>`<span class="${different[j]?"hc-warn":""}"><small>${labels[j]}</small>${different[j]?'<span title="Differs from majority">● </span>':""}${esc(v)}</span>`).join("")}
        </div>`).join("")}
        ${offline.map(c=>`<div class="hc-row"><span>${esc(c.name)}</span><span class="hc-secondary">${esc(c.reason)}</span></div>`).join("")}
      </div>
      <p class="hc-secondary">Select a camera to view its stream details. A dash means no setting was reported.</p>
    </section>`;
  }

  _bindQuality() {
    const on=(key,fn)=>this.querySelector("#hc-quality-"+key)?.addEventListener("click",fn);
    on("open",()=>this._toggleVideoAccessoryPanel("quality"));
    on("back",()=>this._toggleVideoAccessoryPanel("more"));
    for (const profile of ["main","sub","active"]) on(profile,()=>{this._qualityProfile=profile;this.render();});
    on("toggle",()=>{this._qualityOverride=!(this._qualityOverride ?? this.config.show_quality_overlay);this.render();});
    this.querySelectorAll("[data-quality-camera]").forEach(button=>{
      const cam=this.cameras[Number(button.dataset.qualityCamera)];
      button.onclick=()=>{
        if (!cam) return;
        if (this._gridMode) {
          this._gridMode=false;
          this._cleanupGridVideoCards();
        }
        this._selectKnownCamera(cam);
        if (this._selectedKey===this._cameraKey(cam)) this._toggleVideoAccessoryPanel("stream_info");
      };
    });
  }

  _renderMore(versions, dvr, storageEnabled, mode, profile, active) {
    const tool = (key, icon, label) => this._uiButton(`hik-overlay-${key}-toggle`, icon, label);
    return `<section class="hc-sheet" aria-label="More tools">
      <div class="hc-tools">
        ${this._uiButton("hc-health","heart-pulse","System health")}
        ${this.config.show_stream_info !== false ? this._uiButton("hc-quality-open","chart-box-outline","Stream quality") : ""}
        ${this._speakerTargets().length ? this._uiButton("hc-sp-open","bullhorn-outline","Camera speakers") : ""}
        ${this.config.show_alarm_dashboard !== false || this.config.show_audio_sentinel !== false ? this._uiButton("hc-events","timeline-clock-outline","Event centre") : ""}
        ${this.config.show_audio_controls !== false || this.config.show_audio_sentinel !== false ? tool("audio-console","waveform","Audio") : ""}
        ${storageEnabled ? tool("storage","harddisk","Storage") : ""}
        ${this.config.show_camera_info !== false ? tool("camera-info","cctv","Camera details") : ""}
        ${this.config.show_stream_mode_info !== false ? tool("stream-mode","video-switch-outline","Stream mode") : ""}
        ${this.config.show_stream_info !== false ? tool("stream-info","information-outline","Stream details") : ""}
        ${this.config.debug?.enabled ? tool("debug","bug-outline","Debug log") : ""}
      </div>
      ${!active && !this._gridMode ? `<div class="hc-fields">
        <label>Mode<select id="streamMode-overlay">
          ${[["snapshot","Snapshot"],["rtsp_direct","RTSP (Direct)"],["webrtc_direct","WebRTC (Direct)"],["rtsp","RTSP (ISAPI)"],["webrtc","WebRTC (ISAPI)"]].map(([value,name]) =>
            `<option value="${value}" ${mode === value ? "selected" : ""}>${name}</option>`).join("")}
        </select></label>
        <label>Profile<select id="streamProfile-overlay">
          <option value="main" ${profile === "main" ? "selected" : ""}>Main-stream</option>
          <option value="sub" ${profile === "sub" ? "selected" : ""}>Sub-stream</option>
        </select></label>
      </div>` : ""}
      <details class="hc-diagnostics" ${this._diagnosticsOpen ? "open" : ""}><summary>Diagnostics</summary>
        ${this.buildMetaGrid([
          ["Card version",versions.frontend || "Unknown"], ["Integration",versions.backend || "Unknown"],
          ...(this.config.show_dvr_info === false ? [] : [["Recorder",dvr.device_name || dvr.model || "Unknown"], ["Firmware",dvr.firmware_version || "Unknown"]])
        ])}
      </details>
    </section>`;
  }

  // Values here contain only generated, escaped readouts. Keep interactive
  // controls outside these slots so their focus and handlers survive updates.
  _audioReading(html, tag = "div") {
    const readings = this._renderPass?.readings;
    if (!readings) return html;
    const i = readings.push(html) - 1;
    return `<${tag} style="display:contents" data-audio-reading="${i}"></${tag}>`;
  }

  // Preserve the accessibility tree as readings change. These slots contain
  // generated readouts only. Parse in an inert template so unchanged custom
  // elements (especially HA icons) are never disconnected or re-created.
  _updateReading(slot, html) {
    if (!slot.firstChild || !html) {
      slot.innerHTML = html;
      return;
    }
    const template = this._readingTemplate ??= document.createElement("template");
    template.innerHTML = html;
    const sync = (parent, fresh) => {
      if (parent.childNodes.length !== fresh.childNodes.length) {
        parent.replaceChildren(...fresh.childNodes);
        return;
      }
      for (let i = 0; i < parent.childNodes.length; i++) {
        const old = parent.childNodes[i], next = fresh.childNodes[i];
        if (old.nodeName !== next.nodeName) {
          old.replaceWith(next.cloneNode(true));
        } else if (next.nodeType === 3) {
          if (old.data !== next.data) old.data = next.data;
        } else if (next.nodeType === 1) {
          for (const name of old.getAttributeNames()) {
            if (!next.hasAttribute(name)) old.removeAttribute(name);
          }
          for (const attr of next.attributes) {
            if (old.getAttribute(attr.name) !== attr.value) old.setAttribute(attr.name, attr.value);
          }
          if (next.localName !== "ha-icon") sync(old, next);
        }
      }
    };
    sync(slot, template.content);
    template.content.replaceChildren();
  }

  render(fromHass = false) {
    if (!this._hass) return;
    if (this._releaseAudioPress) {
      this._audioDeferred = true;
      return;
    }
    window.clearTimeout(this._audioRefresh);
    this._audioRefresh = null;
    const readings = typeof document !== "undefined" && !this._gridMode ? [] : null;
    this._withStateIndex(() => this._renderDashboard(fromHass), readings);
  }

  _withStateIndex(callback, readings = null) {
    // The HA state collection can contain thousands of unrelated entities.
    // Scope lookup caches to one synchronous pass, never to a camera session.
    const channels = new Map(), cameraEntries = [], audioEntries = [], speakers = [], voices = [];
    const entries = [];
    const states = this._hass?.states || {};
    for (const id in states) {
      if (!Object.hasOwn(states,id)) continue;
      if (id.startsWith("tts.")) {
        voices.push([id,states[id]]);
        continue;
      }
      if (id.startsWith("media_player.")) {
        if (states[id]?.attributes?.bridge_role === "camera_speaker") speakers.push([id,states[id]]);
        continue;
      }
      if (!(id.startsWith("camera.") || id.startsWith("sensor.") || id.startsWith("binary_sensor."))) continue;
      const pair = [id,states[id]];
      entries.push(pair);
      if (id.startsWith("camera.")) cameraEntries.push(pair);
      const channel = pair[1]?.attributes?.channel;
      if (channel == null) continue;
      if (pair[1].attributes.bridge_role && pair[0].startsWith("sensor.")) audioEntries.push(pair);
      const key = String(channel);
      if (!channels.has(key)) channels.set(key, []);
      channels.get(key).push(pair);
    }
    const outer = this._renderPass;
    this._renderPass = {channels, entries, cameraEntries, audioEntries, readings, speakers, voices};
    try {
      return callback();
    } finally {
      this._renderPass = outer;
    }
  }

  _renderDashboard(fromHass) {
    if (this._debugOverlayDrag || this._debugOverlayResize) {
      this._debugOverlayPendingRender = true;
      return;
    }
    if (!this._hass) return;
    window.clearTimeout(this._meterTimer);
    window.clearTimeout(this._audioFreshnessTimer);
    const focused = this.getRootNode?.()?.activeElement;
    const focusId = this.contains?.(focused) ? focused?.id : "";
    const searchCursor = ["hc-debug-search","hc-find","hc-sound-search","hc-sp-message","hc-sp-name"].includes(focusId) ? focused.selectionStart : null;
    const messageOffset = this.querySelector(".hc-message-list")?.scrollTop || 0;
    const listOffset = this.querySelector(".hc-options")?.scrollTop || 0;
    const chipOffset = this.querySelector(".hc-cameras")?.scrollLeft || 0;
    const cameras = this.cameras || [];
    if (this._gridMode && cameras.length < 2) {
      this._gridMode = false;
      this._gridFocusChannel = null;
      this._gridMotionFocusUntil = 0;
      this._cleanupGridVideoCards();
    }
    const cam = this.selectedCamera;
    const refs = cam ? this.refsForChannel(cam) : {};
    if (this._voice && (!cam || !this._currentVoiceTarget(this._voice) || this._voice.id !== refs.camera ||
        this._voice.key !== this._cameraKey(cam) || !this._supportsTalkback()))
      this._endVoice(this._voice, "Talk stopped · camera or connection changed");
    this._selectedEntity = refs.camera;
    this._audioStatusEntity = refs.audioStreamStatus;
    if (this._soundDraft && (this._videoAccessoryPanel !== "audio_console" || this._soundDraft.entry !== cam?.entry_id ||
        (this._soundDraft.camera && (!cam || this._soundDraft.camera!==this._cameraKey(cam))) ||
        this.config.show_audio_sentinel === false || this._isMiniCardMode())) this._soundDraft = null;
    if (this._micDraft && (this._videoAccessoryPanel !== "audio_console" || this._micDraft.entry !== cam?.entry_id ||
        this.config.show_audio_sentinel === false || this._isMiniCardMode())) this._micDraft = null;
    this._syncSounds(cameras, cam, refs);
    this._trackDebugCameras(cameras);
    this._trackConnections(cameras);
    if (!cam) {
      this._renderedView = null;
      window.clearTimeout(this._playbackWatch);
      this._releaseDebug();
      this.stopMove();
      this._cancelRefocus();
      this._clearMiniCameraCycleTimer();
      this._videoSignature = null;
      if (this._videoCard || this._videoMount) this._cleanupVideoCard();
      this._cleanupGridVideoCards();
      this._pickerOpen = false;
      this._pickerQuery = "";
      this._lastStripKey = null;
      const missing = this._unavailableCameras();
      const message = cameras.length ? "Selected camera unavailable. Waiting for it to return, or choose another camera." :
        missing.some(c => c.reason === "Not loaded") ? "Home Assistant has saved cameras that did not load. Check Camera errors in Settings → System → Logs." :
        this._selectedKey ? "Cameras temporarily unavailable. Waiting for Home Assistant to restore the camera feeds. Check the recorder connection if this continues." :
        missing.length ? "No cameras available. Check the recorder connection." : "Waiting for cameras. Check the integration and camera configuration.";
      this.innerHTML = `<ha-card><div class="hc-empty">
        <style>
          .hc-empty { padding:18px; color:var(--primary-text-color); text-align:center; overflow-wrap:anywhere; }
          .hc-empty>ha-icon { display:block; margin:0 auto 8px; --mdc-icon-size:30px; color:var(--secondary-text-color); }
          .hc-empty p { color:var(--secondary-text-color); margin:6px auto 12px; max-width:44ch; }
          .hc-empty button { min-height:44px; margin:3px; border-radius:12px; background:var(--secondary-background-color);
            color:inherit; padding:8px 12px; border:1px solid var(--divider-color); font:inherit; cursor:pointer; }
        </style>
        <ha-icon icon="mdi:video-off-outline"></ha-icon>
        <strong>${this.escapeHtml(this.config.title === "ha-hikvision-bridge-card" ? "Cameras" : this.config.title)}</strong>
        <p role="status">${message}</p>
        ${cameras.map((item,i) => `<button type="button" data-choose-camera="${i}" title="${this.escapeHtml(item.camera_entity)}">CH ${this.escapeHtml(item.channel)} · ${this.escapeHtml(item.name || item.camera_entity)}</button>`).join("")}
        <button type="button" id="hc-refresh">Retry</button></div></ha-card>`;
      this.querySelector("#hc-refresh")?.addEventListener("click", () => this.render());
      this.querySelectorAll("[data-choose-camera]").forEach(button => {
        button.onclick = () => this._selectKnownCamera(cameras[Number(button.dataset.chooseCamera)]);
      });
      return;
    }

    const infoEntity = refs.info ? this.getEntity(refs.info) : null;
    const streamEntity = refs.stream ? this.getEntity(refs.stream) : null;
    const cameraEntity = refs.camera ? this.getEntity(refs.camera) : null;
    const onlineEntity = refs.online ? this.getEntity(refs.online) : null;
    const ptzEntity = refs.ptz ? this.getEntity(refs.ptz) : null;
    const globalRefs = this.findGlobalEntities();
    const dvrEntity = globalRefs.dvr ? this.getEntity(globalRefs.dvr) : null;
    const storageEntity = globalRefs.storage ? this.getEntity(globalRefs.storage) : null;

    const info = infoEntity?.attributes || {};
    const stream = streamEntity?.attributes || {};
    const camAttrs = cameraEntity?.attributes || {};
    const dvr = dvrEntity?.attributes || {};
    const storage = storageEntity?.attributes || {};
    const storageSummary = this.summarizeStorage(storage, storageEntity);
    const playbackCapability = this._resolvePlaybackCapability(storage, dvr, camAttrs);
    const storagePanelSupported = this._canShowStoragePanel(storage, dvr, camAttrs);
    const playbackPanelSupported = playbackCapability.controlsEnabled;
    const online = this._connectivity(camAttrs,onlineEntity);
    const connectionLabel = online === null ? "Connectivity unknown" : online ? "Online" : "Offline";
    const ptz = ptzEntity ? ptzEntity.state === "on" : camAttrs.ptz_supported === true;
    const speed = Math.min(100, Math.max(1, Number(this.config.speed) || 50));
    const configuredStreamMode = this._normalizeConfiguredStreamMode(this.config.stream_mode);
    const configuredStreamChannel = this._getConfiguredStreamChannel();
    const streamProfile = this._normalizeConfiguredStreamChannel(camAttrs.stream_profile || stream.stream_profile || info.stream_profile || (configuredStreamChannel !== "auto" ? configuredStreamChannel : "main"));
    const streamProfileLabel = streamProfile === "sub" ? "Sub-stream" : "Main-stream";
    const entityName = refs.camera || "-";
    const ptzMode = camAttrs.ptz_control_method || info.ptz_control_method || (camAttrs.ptz_supported ? "proxy" : "none");
    const ptzCapabilityMode = camAttrs.ptz_capability_mode || info.ptz_capability_mode || "-";
    const ptzImplementation = camAttrs.ptz_implementation || info.ptz_implementation || "-";
    const ptzUnsupportedReason = camAttrs.ptz_unsupported_reason || info.ptz_unsupported_reason || "";
    const streamMode = String(camAttrs.stream_mode || stream.stream_mode || info.stream_mode || (configuredStreamMode !== "auto" ? configuredStreamMode : "rtsp_direct")).toLowerCase();
    const videoMethod = camAttrs.video_method || (streamMode === "snapshot" ? "Snapshot" : streamMode === "webrtc_direct" ? "WebRTC Direct" : streamMode === "webrtc" ? "WebRTC" : streamMode === "rtsp_direct" ? "RTSP Direct" : "RTSP");
    const playbackState = this.syncPlaybackState(camAttrs);
    const playbackPresets = this.getPlaybackPresets();
    if (!playbackPresets.includes(Number(playbackState.preset))) playbackState.preset = playbackPresets[0] || 1;
    const playbackIndicator = this.formatPlaybackIndicatorState(camAttrs, playbackState);
    const versionInfo = this._resolveVersionInfo(info, camAttrs, dvr, storage);
    const playbackActive = playbackIndicator.playbackActive;
    if (playbackActive || this._gridMode) {
      if (this._ptzHoldActive) this.stopMove();
      this._cancelRefocus();
    }
    if (!this._isVideoFullscreen()) this._applyConfiguredStreamPreferences(refs, camAttrs, stream, playbackActive);
    const talkAvailable = this._supportsTalkback();
    const accent = this.normalizeColor(this.config.accent_color);
    const panelTint = Math.max(0, Math.min(24, Number(this.config.panel_tint ?? 8)));
    const cardMode = this._normalizeCardMode(this.config.card_mode);
    const isMiniMode = cardMode === "mini";
    const speedPlacement = String(this.config.speed_position || (this.config.speed_orientation === "horizontal" ? "below" : "right")).toLowerCase();
    const cameraInfoName = this._cameraLabel(
      this.pickValue([info, camAttrs], ["device_name", "name", "friendly_name"], cameraEntity?.attributes?.friendly_name), "-"
    );
    const cameraInfoChannel = String(cam.channel || this.pickValue([info, camAttrs], ["channel"], "-"));
    const cameraInfoIdentityRows = [
      ["Entity", entityName],
      ["Name", cameraInfoName],
      ["Channel", cameraInfoChannel],
      ["Two-way audio", camAttrs.talkback_supported ? "Supported · " + camAttrs.talkback_codec : "No verified talk channel"],
      ["Model", this.pickValue([info, camAttrs], ["model"], "-")],
      ["Vendor", this.pickValue([info, camAttrs], ["manufacturer", "vendor", "brand"], "Hikvision")],
      ["IP", this.pickValue([info, camAttrs], ["ip_address", "ip"], "-")],
      ["Manage port", this.pickValue([info, camAttrs], ["manage_port"], "-")],
      ["Firmware", this.pickValue([info, camAttrs], ["firmware_version", "firmware"], "-")],
      ["Serial", this.pickValue([info, camAttrs], ["serial_number", "serial"], "-")],
    ];
    const cameraInfoControlRows = [
      ["Camera state", cameraEntity?.state || "-"],
      ["Online", online ? "Connected" : connectionLabel],
      ["Configured mode", videoMethod || "-"],
      ["Profile", streamProfileLabel],
      ["Control method", ptzMode || "-"],
      ["PTZ capability", ptzCapabilityMode || "-"],
      ["PTZ implementation", ptzImplementation || "-"],
      ["PTZ unsupported reason", ptzUnsupportedReason || "-"],
    ];
    const cameraInfoBadgeClass = online === null ? "" : online ? "is-clear" : "is-alert";
    const cameraInfoBadgeLabel = online ? "connected" : connectionLabel.toLowerCase();

    if (this.config.show_alarm_dashboard === false && this._videoAccessoryPanel === "alarm") this._videoAccessoryPanel = "";
    if (this.config.show_camera_info === false && this._videoAccessoryPanel === "camera_info") this._videoAccessoryPanel = "";
    if (this.config.show_stream_mode_info === false && this._videoAccessoryPanel === "stream_mode") this._videoAccessoryPanel = "";
    if (this.config.show_stream_info === false && this._videoAccessoryPanel === "stream_info") this._videoAccessoryPanel = "";
    if (this.config.show_audio_controls === false && this.config.show_audio_sentinel === false && this._videoAccessoryPanel === "audio_console") this._videoAccessoryPanel = "";
    if (!storagePanelSupported && this._videoAccessoryPanel === "storage") this._videoAccessoryPanel = "";
    if (!playbackPanelSupported) this._playbackOverlayVisible = false;
    if (this.config.debug?.enabled !== true) this._debugOverlayOpen = false;
    if (isMiniMode) {
      this._videoAccessoryPanel = "";
      this._debugOverlayOpen = false;
      this._playbackOverlayVisible = false;
      this._gridMode = false;
    }
    this._syncDebugRuntime();

    const showTitleBar = !isMiniMode && this.config.show_title !== false;
    const showCameraChips = !isMiniMode && this.config.show_camera_chips !== false;
    const showMiniCameraPills = isMiniMode && this.config.show_camera_chips !== false && cameras.length > 1;
    const showStatusPillsRow = !isMiniMode && this.config.show_status_pills !== false;
    const layout = ["compact", "expanded"].includes(this.config.layout) ? this.config.layout : "standard";
    const theme = ["light", "dark"].includes(this.config.theme) ? this.config.theme : "auto";
    const alarmEnabled = this.config.show_alarm_dashboard !== false;
    const alarms = this._buildAlarmDashboardData(globalRefs, dvr, refs, storageSummary);
    const allowControls = this.config.show_controls !== false && ptz;
    const pane = this._debugOverlayOpen ? "debug" : this._videoAccessoryPanel ||
      (!this._gridMode && playbackPanelSupported && (this._playbackOverlayVisible || playbackActive) ? "playback" :
       allowControls && this._controlsVisible && !this._gridMode && !playbackActive ? "ptz" : "");
    const emptyPlayback = pane === "playback" && !playbackActive;
    const canZoom = this.config.digital_zoom && !this._gridMode && !emptyPlayback;
    if (!canZoom || this._zoom?.key!==this._selectedKey) this._zoom=null;
    this._hdEntity = playbackActive || emptyPlayback || streamMode==="snapshot" ? null : this._fullscreenSource(cam,camAttrs);
    const qualityOverlay = !this._gridMode && !emptyPlayback && !playbackActive && streamMode!=="snapshot" &&
      (this._qualityOverride ?? this.config.show_quality_overlay) === true;
    const action = (...args) => this._uiButton(...args);
    const cameraName = cam.name || cameraInfoName || `Camera ${cameraInfoChannel}`;
    const customTitle = this.config.title && this.config.title !== "ha-hikvision-bridge-card" ? this.config.title : "";
    const recorder = this.config.show_dvr_info !== false ? dvr.device_name || dvr.model : "";
    const width = camAttrs.stream_width || stream.width;
    const height = camAttrs.stream_height || stream.height;
    const miniVideoBlockAttrs = isMiniMode ? ` tabindex="0" role="group" aria-label="Mini camera video surface"` : "";
    const talkMode = this._getTalkMode();
    const talkActive = this._talkHoldActive || this._talkRequested;
    const miniMicAvailable = isMiniMode && !playbackActive && talkAvailable;
    const talkLabel = talkMode === "toggle" ? (talkActive ? "End talk" : "Start talk") : "Hold to talk";
    const voiceNotice = talkActive ? (this._talkActive ? "Mic live" : "Connecting microphone…") :
      this._voiceError && this._voiceError.key === this._selectedKey ? this._voiceError.reason : "";
    const showMiniActionBar = isMiniMode && !this._gridMode && !playbackActive && !this._playbackOverlayVisible;
    const miniPtz = showMiniActionBar && this.config.show_controls !== false;
    const miniPtzOpen = miniPtz && ptz && this._controlsVisible;
    const controls = (isMiniMode ? miniPtz && ptz : pane === "ptz" && allowControls && !playbackActive && !this._gridMode)
      ? this._renderControls(cam, speed, online, speedPlacement, !isMiniMode || miniPtzOpen) : null;

    const streamModeOverlayContent = this.config.show_stream_mode_info !== false && this._videoAccessoryPanel === "stream_mode" ? `
      <div class="hik-storage-terminal-overlay" role="dialog" aria-modal="false" aria-label="Stream mode info overlay">
        <div class="hik-storage-terminal-shell">
          <div class="hik-storage-terminal-head">
            <div class="hik-storage-terminal-title">
              <span class="hik-storage-terminal-dot is-red"></span>
              <span class="hik-storage-terminal-dot is-amber"></span>
              <span class="hik-storage-terminal-dot is-green"></span>
              <span class="hik-storage-terminal-heading">Stream mode</span>
            </div>
            <div class="hik-storage-terminal-actions">
              <span class="hik-storage-terminal-badge">CH ${this.escapeHtml(cameraInfoChannel)} · ${this.escapeHtml(cameraName)}</span>
              <button type="button" class="hik-video-media-btn" id="hik-stream-mode-overlay-close" title="Close stream mode info" aria-label="Close stream mode info">
                <ha-icon icon="mdi:close"></ha-icon>
              </button>
            </div>
          </div>
          <div class="hik-storage-terminal-body">
            <div class="hik-storage-terminal-grid">
              <div class="hik-storage-terminal-card">
                <div class="hik-storage-terminal-kicker">Home Assistant player</div>
                <div class="hik-select-group" style="margin-bottom:12px;">
                  <div class="hik-select-wrap">
                    <ha-icon icon="mdi:transit-connection-variant"></ha-icon>
                    <label for="streamMode-terminal" style="font-size:12px; opacity:0.8;">Requested mode</label>
                  </div>
                  <div class="hik-select-wrap">
                    <select id="streamMode-terminal" class="hik-select">
                      <option value="webrtc_direct" ${streamMode === "webrtc_direct" ? "selected" : ""}>WebRTC (Direct RTSP)</option>
                      <option value="webrtc" ${streamMode === "webrtc" ? "selected" : ""}>WebRTC (ISAPI RTSP)</option>
                      <option value="rtsp_direct" ${streamMode === "rtsp_direct" ? "selected" : ""}>RTSP (Direct)</option>
                      <option value="rtsp" ${streamMode === "rtsp" ? "selected" : ""}>RTSP (ISAPI)</option>
                      <option value="snapshot" ${streamMode === "snapshot" ? "selected" : ""}>Snapshot</option>
                    </select>
                  </div>
                </div>
                ${this._gridMode ? '<div class="hc-secondary">Open one camera to check the browser connection.</div>' :
                  streamMode==="snapshot" && !playbackActive ? '<div class="hc-secondary">Snapshot mode uses still images.</div>' :
                  `<div class="hik-meta" data-stream-readings>
                    <div><b>Browser connection</b><span data-stream-value="connection">Unconfirmed</span></div>
                    <div><b>Decoded resolution</b><span data-stream-value="resolution">—</span></div>
                  </div>
                  <div class="hc-secondary hc-fit-hint">WebRTC is confirmed only when this player reports incoming video over WebRTC.</div>`}
              </div>
              <div class="hik-storage-terminal-card">
                <div class="hik-storage-terminal-kicker">Recorder live source</div>
                ${this.buildMetaGrid([
                  ["Camera", cameraName],
                  ["Channel", cameraInfoChannel],
                  ["Profile", this._hdEntity ? "Main-stream · Fullscreen" : streamProfileLabel],
                  ["Stream ID", this._hdEntity ? camAttrs.main_stream_id : camAttrs.stream_id || stream.stream_id || info.stream_id || "-"],
                  ["Preferred source", this._hdEntity || streamMode==="webrtc_direct" || streamMode==="rtsp_direct" ? "Direct RTSP" : streamMode==="snapshot" ? "Snapshot" : "ISAPI RTSP"],
                  ["Audio codec", this._hdEntity ? "—" : camAttrs.stream_audio_codec || stream.audio_codec || "-"],
                  ["Camera entity", this._hdEntity || entityName],
                ])}
                <div class="hc-secondary hc-fit-hint">Home Assistant can deliver an RTSP source to your browser over WebRTC. Entity IDs may retain an older camera name.</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    ` : "";

    const nvrAlarmBadges = this.collectNvrAlarmBadges(globalRefs, dvr);
    const storageOverlayContent = this.renderStorageSystemOverlay(globalRefs, dvr, storage, storageSummary, nvrAlarmBadges);
    const cameraInfoOverlayContent = this.config.show_camera_info !== false && this._videoAccessoryPanel === "camera_info" ? `
      <div class="hik-storage-terminal-overlay" role="dialog" aria-modal="false" aria-label="Camera info overlay">
        <div class="hik-storage-terminal-shell">
          <div class="hik-storage-terminal-head">
            <div class="hik-storage-terminal-title">
              <span class="hik-storage-terminal-dot is-red"></span>
              <span class="hik-storage-terminal-dot is-amber"></span>
              <span class="hik-storage-terminal-dot is-green"></span>
              <span class="hik-storage-terminal-heading">Camera details</span>
            </div>
            <div class="hik-storage-terminal-actions">
              <span class="hik-storage-terminal-badge ${cameraInfoBadgeClass}">${this.escapeHtml(cameraInfoBadgeLabel)}</span>
              <button type="button" class="hik-video-media-btn" id="hik-camera-info-overlay-close" title="Close camera info" aria-label="Close camera info">
                <ha-icon icon="mdi:close"></ha-icon>
              </button>
            </div>
          </div>
          <div class="hik-storage-terminal-body">
            <div class="hik-storage-terminal-grid">
              <div class="hik-storage-terminal-card">
                <div class="hik-storage-terminal-kicker">camera identity</div>
                ${this.buildMetaGrid(cameraInfoIdentityRows)}
              </div>
              <div class="hik-storage-terminal-card">
                <div class="hik-storage-terminal-kicker">camera control</div>
                ${this.buildMetaGrid(cameraInfoControlRows)}
              </div>
            </div>
          </div>
        </div>
      </div>
    ` : "";

    const audioConsoleOverlayContent = this._renderAudioConsoleOverlay(refs, streamMode, playbackActive, playbackPanelSupported && this.config.show_playback_panel !== false);

    const configuredRate = camAttrs.stream_max_frame_rate ?? stream.max_frame_rate;
    const maxFps = configuredRate == null ? Number(stream.frame_rate) : Number(configuredRate)/100;
    const bitrateMode = camAttrs.stream_bitrate_mode || stream.bitrate_mode;
    const bitrate = Number(camAttrs.stream_bitrate || stream.constant_bitrate || stream.bitrate);
    const streamInfoOverlayContent = this.config.show_stream_info !== false && this._videoAccessoryPanel === "stream_info" ? `
      <div class="hik-storage-terminal-overlay" role="dialog" aria-modal="false" aria-label="Stream info overlay">
        <div class="hik-storage-terminal-shell">
          <div class="hik-storage-terminal-head">
            <div class="hik-storage-terminal-title">
              <span class="hik-storage-terminal-dot is-red"></span>
              <span class="hik-storage-terminal-dot is-amber"></span>
              <span class="hik-storage-terminal-dot is-green"></span>
              <span class="hik-storage-terminal-heading">Stream details</span>
            </div>
            <div class="hik-storage-terminal-actions">
              <span class="hik-storage-terminal-badge">${this.escapeHtml(streamProfileLabel)}</span>
              <button type="button" class="hik-video-media-btn" id="hik-stream-info-overlay-close" title="Close stream info" aria-label="Close stream info">
                <ha-icon icon="mdi:close"></ha-icon>
              </button>
            </div>
          </div>
          <div class="hik-storage-terminal-body">
            <div class="hik-storage-terminal-grid">
              <div class="hik-storage-terminal-card">
                <div class="hik-storage-terminal-kicker">Player</div>
                <div class="hc-fields">
                  <label>Video sizing
                    <select id="hc-video-fit" class="hik-select">${hikFitOptions(this._videoFit())}</select>
                  </label>
                </div>
                <div class="hc-secondary hc-fit-hint">${this._videoFit() === "fill" ? "Fills the window by cropping the edges." :
                  this._videoFit() === "stretch" ? "Fills the window by changing the proportions." :
                  "Keeps the entire image in view."} ${this._cameraFit().unsaved || this._cameraFit().temporary ? "Session only." :
                  this._cameraFit().value ? "Saved for this camera in this browser." : "Using the card default."}</div>
                <div class="hc-pair">
                  ${this._uiButton("hc-fit-default","restore","Use default",{disabled:!this._cameraFit().value})}
                  ${this._uiButton("hc-quality-toggle","chart-line","Live stats",{active:!!(this._qualityOverride ?? this.config.show_quality_overlay)})}
                </div>
                <div class="hik-meta" data-stream-readings>
                  <div><b>Browser connection</b><span data-stream-value="connection">Unconfirmed</span></div>
                  <div><b>Decoded resolution</b><span data-stream-value="resolution">—</span></div>
                  <div><b>Frame rate</b><span data-stream-value="fps">—</span></div>
                  <div><b>Video bitrate</b><span data-stream-value="bitrate">—</span></div>
                </div>
                <div class="hc-secondary hc-fit-hint">Measured in this browser. A dash means no reading is available yet.</div>
              </div>
              <div class="hik-storage-terminal-card">
                <div class="hik-storage-terminal-kicker">Recorder settings</div>
                <div class="hik-select-group" style="margin-bottom:12px;">
                  <div class="hik-select-wrap">
                    <ha-icon icon="mdi:camera-switch"></ha-icon>
                    <label for="streamProfile" style="font-size:12px; opacity:0.8;">Channel stream</label>
                  </div>
                  <div class="hik-select-wrap">
                    <select id="streamProfile" class="hik-select">
                      <option value="main" ${streamProfile === "main" ? "selected" : ""}>Main-stream</option>
                      <option value="sub" ${streamProfile === "sub" ? "selected" : ""}>Sub-stream</option>
                    </select>
                  </div>
                </div>
                ${this.buildMetaGrid([
                  ["Profile", streamProfileLabel],
                  ["Camera state", cameraEntity?.state || "-"],
                  ["Stream ID", camAttrs.stream_id || stream.stream_id || info.stream_id || "-"],
                  ["Recorder transport", camAttrs.stream_transport || stream.transport || "-"],
                  ["Bitrate mode", bitrateMode || "—"],
                  ["Resolution", hikResolution(width,height)],
                  ["Video codec", camAttrs.stream_video_codec || stream.video_codec || "Unknown"],
                  [String(bitrateMode).toUpperCase()==="VBR" ? "Bitrate cap" : "Bitrate",
                    Number.isFinite(bitrate) && bitrate > 0 ? bitrate+" kbps" : "—"],
                  ["Max frame rate", Number.isFinite(maxFps) && maxFps>0 ? maxFps+" FPS" :
                    String(configuredRate)==="0" ? "Auto" : "—"],
                  ["Audio codec", camAttrs.stream_audio_codec || stream.audio_codec || "-"],
                ])}
              </div>
            </div>
          </div>
        </div>
      </div>
    ` : "";

    const videoAccessoryPanelContent = this._debugOverlayOpen
      ? this.renderDebugDashboard(camAttrs, globalRefs)
      : "";

    const opening = `<ha-card class="hc-card" data-theme="${theme}" data-layout="${layout}" data-entity="${this.escapeHtml(entityName)}" style="--hik-accent:${accent};--hik-panel-tint:${panelTint}%;">`;
    const stylesheet = `
        <style>
          .hik-wrap { padding: 14px; }
          .hik-titlebar { display:flex; justify-content:space-between; gap:12px; align-items:flex-start; margin-bottom: 14px; }
          .hik-title { font-size: 20px; font-weight: 700; line-height: 1.2; }
          .hik-subtitle { font-size: 12px; opacity: 0.72; margin-top: 4px; }
          .hik-chip-row { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:14px; }
          .hik-chip { border:none; border-radius:999px; padding:8px 12px; cursor:pointer; background: var(--secondary-background-color); color: var(--primary-text-color); display:flex; align-items:center; gap:8px; transition: transform 0.15s ease, box-shadow 0.15s ease; }
          .hik-chip:hover { transform: translateY(-1px); }
          .hik-chip.active { outline: 2px solid var(--hik-accent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--hik-accent) 35%, transparent); }
          .hik-chip ha-icon { --mdc-icon-size: 16px; color: var(--hik-accent); }
          .hik-mini-camera-pill-row { display:grid; gap:6px; grid-template-columns:repeat(auto-fit,minmax(min(100%,138px),1fr)); }
          .hik-mini-camera-pill { min-width:0; min-height:40px; border:none; border-radius:12px; padding:6px 10px; cursor:pointer; background:var(--hc-layer); color:var(--primary-text-color); display:flex; align-items:center; gap:7px; text-align:start; font:inherit; font-size:12px; font-weight:600; transition:transform 0.15s ease, background 0.15s ease, box-shadow 0.15s ease; box-shadow:inset 0 0 0 1px var(--hc-line); }
          .hik-mini-camera-pill:hover { transform:translateY(-1px); background:rgba(10,14,20,0.18); }
          .hik-mini-camera-pill.active { background:color-mix(in srgb, var(--hik-accent) 18%, var(--card-background-color)); box-shadow:0 0 0 1px color-mix(in srgb, var(--hik-accent) 34%, transparent), 0 8px 18px rgba(0,0,0,0.12); }
          .hik-mini-camera-pill.is-motion:not(.active) { background:color-mix(in srgb, var(--warning-color, #ed6c02) 16%, var(--card-background-color)); }
          .hik-mini-camera-pill-dot { width:8px; height:8px; border-radius:999px; flex:0 0 auto; background:color-mix(in srgb, var(--disabled-text-color, #9aa0a6) 70%, transparent); box-shadow:0 0 0 1px rgba(255,255,255,0.08); }
          .hik-mini-camera-pill-dot.is-online { background:color-mix(in srgb, var(--success-color, #2e7d32) 72%, white 8%); }
          .hik-mini-camera-pill-dot.is-motion { background:color-mix(in srgb, var(--warning-color, #ed6c02) 76%, white 8%); box-shadow:0 0 0 4px color-mix(in srgb, var(--warning-color, #ed6c02) 18%, transparent); }
          .hik-mini-camera-pill-label { min-width:0; white-space:normal; overflow-wrap:anywhere; line-height:1.35; }
          .hik-grid { display:grid; grid-template-columns: minmax(320px, 1fr); gap:14px; }
          .hik-panel { border:1px solid color-mix(in srgb, var(--hik-accent) 12%, var(--divider-color)); border-radius:18px; padding:14px; background: color-mix(in srgb, var(--card-background-color) calc(100% - var(--hik-panel-tint)), var(--hik-accent) var(--hik-panel-tint)); }
          .hik-expandable-panel { padding:0; overflow:hidden; }
          .hik-expandable-details { display:block; }
          .hik-expandable-summary { cursor:pointer; list-style:none; padding:14px; }
          .hik-expandable-summary::-webkit-details-marker { display:none; }
          .hik-expandable-body { padding:0 14px 14px; }
          .hik-expandable-details:not([open]) .hik-expandable-body { display:none; }
          .hik-sub { font-weight:700; margin-bottom:10px; display:flex; align-items:center; gap:8px; }
          .hik-sub ha-icon { --mdc-icon-size: 18px; color: var(--hik-accent); }
          .hik-status-row { display:flex; gap:8px; flex-wrap:wrap; margin-top:12px; align-items:center; }
          .hik-pill { border-radius:999px; padding:6px 10px; background: var(--secondary-background-color); font-size: 12px; display:flex; align-items:center; gap:6px; border:1px solid transparent; transform-origin:center; transition: transform 160ms ease, box-shadow 160ms ease, border-color 160ms ease, background 160ms ease, opacity 160ms ease; }
          .hik-pill.hik-pill-static { pointer-events:auto; }
          .hik-pill.hik-pill-animate { animation: hikStatusPillIn 240ms ease both; }
          .hik-pill.hik-pill-animate:nth-child(2n) { animation-duration: 300ms; }
          .hik-pill.hik-pill-animate:nth-child(3n) { animation-duration: 360ms; }
          .hik-pill ha-icon { transition: transform 180ms ease, filter 180ms ease; }
          .hik-pill:hover { transform: translateY(-1px); box-shadow: 0 8px 18px rgba(0,0,0,0.16); border-color: color-mix(in srgb, var(--hik-accent) 18%, transparent); }
          .hik-pill.good { background: color-mix(in srgb, var(--success-color, #2e7d32) 18%, var(--secondary-background-color)); }
          .hik-pill.warn { background: color-mix(in srgb, var(--warning-color, #ed6c02) 18%, var(--secondary-background-color)); }
          .hik-pill.primary { background: color-mix(in srgb, var(--hik-accent) 18%, var(--secondary-background-color)); }
          .hik-pill.is-live { box-shadow: 0 0 0 1px color-mix(in srgb, currentColor 12%, transparent); animation: hikStatusPillIn 240ms ease both, hikStatusPulse 2.2s ease-in-out infinite; }
          .hik-pill.is-alert { box-shadow: 0 0 0 1px color-mix(in srgb, currentColor 14%, transparent); animation: hikStatusPillIn 240ms ease both, hikStatusAlertPulse 1.6s ease-in-out infinite; }
          .hik-pill.is-live ha-icon { animation: hikStatusIconFloat 2.1s ease-in-out infinite; }
          .hik-pill.is-alert ha-icon { animation: hikStatusIconAlert 1.2s ease-in-out infinite; }
          @keyframes hikStatusPillIn {
            0% { opacity: 0; transform: translateY(4px) scale(0.98); }
            100% { opacity: 1; transform: translateY(0) scale(1); }
          }
          @keyframes hikStatusPulse {
            0%, 100% { box-shadow: 0 0 0 1px color-mix(in srgb, currentColor 12%, transparent), 0 0 0 0 rgba(0,0,0,0); }
            50% { box-shadow: 0 0 0 1px color-mix(in srgb, currentColor 16%, transparent), 0 0 0 6px color-mix(in srgb, currentColor 10%, transparent); }
          }
          @keyframes hikStatusAlertPulse {
            0%, 100% { box-shadow: 0 0 0 1px color-mix(in srgb, currentColor 14%, transparent), 0 0 0 0 rgba(0,0,0,0); }
            50% { box-shadow: 0 0 0 1px color-mix(in srgb, currentColor 18%, transparent), 0 0 0 7px color-mix(in srgb, currentColor 12%, transparent); }
          }
          @keyframes hikStatusIconFloat {
            0%, 100% { transform: translateY(0); }
            50% { transform: translateY(-1px); }
          }
          @keyframes hikStatusIconAlert {
            0%, 100% { transform: scale(1); filter: brightness(1); }
            50% { transform: scale(1.08); filter: brightness(1.08); }
          }
.hik-health-chip { display:inline-flex; align-items:center; gap:6px; border-radius:999px; padding:4px 8px; font-size:11px; font-weight:700; letter-spacing:0.04em; }
          .hik-health-chip.green { background: color-mix(in srgb, var(--success-color, #2e7d32) 18%, var(--secondary-background-color)); }
          .hik-health-chip.yellow { background: color-mix(in srgb, var(--warning-color, #ed6c02) 18%, var(--secondary-background-color)); }
          .hik-health-chip.red { background: color-mix(in srgb, var(--error-color, #d32f2f) 18%, var(--secondary-background-color)); }
          .hik-health-dot { width:8px; height:8px; border-radius:50%; background: currentColor; display:inline-block; }
          .hik-select-wrap { display:flex; align-items:center; gap:8px; }
          .hik-select-group { display:grid; gap:6px; min-width: 180px; }
          .hik-stream-panel { margin-top:14px; }
          .hik-storage-list { display:grid; gap:10px; margin-top:12px; }
          .hik-storage-item { border:1px solid var(--divider-color); border-radius:16px; padding:12px; display:grid; gap:6px; background: color-mix(in srgb, var(--card-background-color) calc(100% - var(--hik-panel-tint)), var(--hik-accent) var(--hik-panel-tint)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--hik-accent) 8%, transparent); }
          .hik-storage-item b { color: var(--hik-accent); }
          .hik-alarm-table-wrap { margin-top: 8px; overflow-x: auto; }
          .hik-alarm-table { width:100%; border-collapse:collapse; font-size:13px; }
          .hik-alarm-table th, .hik-alarm-table td { padding:10px 12px; text-align:left; border-bottom:1px solid color-mix(in srgb, var(--hik-accent) 8%, var(--divider-color)); vertical-align:middle; }
          .hik-alarm-table th { font-size:11px; letter-spacing:0.08em; text-transform:uppercase; opacity:0.72; font-weight:700; }
          .hik-alarm-table tbody tr:last-child td { border-bottom:none; }
          .hik-alarm-name { display:inline-flex; align-items:center; gap:8px; }
          .hik-alarm-name ha-icon { --mdc-icon-size:16px; color: var(--hik-accent); }
          .hik-alarm-value { display:inline-flex; align-items:center; min-height:26px; padding:0 10px; border-radius:999px; font-size:12px; font-weight:700; }
          .hik-alarm-value.good { background: color-mix(in srgb, var(--success-color, #2e7d32) 18%, var(--secondary-background-color)); }
          .hik-alarm-value.warn { background: color-mix(in srgb, var(--warning-color, #ed6c02) 18%, var(--secondary-background-color)); }
          .hik-alarm-value.primary { background: color-mix(in srgb, var(--hik-accent) 18%, var(--secondary-background-color)); }
          .hik-alarm-value.neutral { background: var(--secondary-background-color); }
          .hik-storage-item.green { border-color: color-mix(in srgb, var(--success-color, #2e7d32) 35%, var(--divider-color)); }
          .hik-storage-item.yellow { border-color: color-mix(in srgb, var(--warning-color, #ed6c02) 35%, var(--divider-color)); }
          .hik-storage-item.red { border-color: color-mix(in srgb, var(--error-color, #d32f2f) 35%, var(--divider-color)); }
          .hik-storage-row { display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; }
          .hik-stream-grid { display:grid; grid-template-columns: repeat(2, minmax(220px, 1fr)); gap:12px; }
          .hik-select { min-height:34px; border:none; border-radius:12px; padding:0 10px; background: color-mix(in srgb, var(--secondary-background-color) 72%, #0b1220); color: var(--primary-text-color); -webkit-text-fill-color: currentColor; }
          .hik-icon-btn, .hik-btn, .hik-toggle-btn { min-height:46px; min-width:46px; border:none; border-radius:14px; cursor:pointer; background: var(--secondary-background-color); color: var(--primary-text-color); display:inline-flex; align-items:center; justify-content:center; gap:8px; transition: transform 0.15s ease, box-shadow 0.15s ease, background 0.15s ease; }
          .hik-icon-btn ha-icon, .hik-btn ha-icon, .hik-toggle-btn ha-icon { --mdc-icon-size: 20px; }
          .hik-icon-btn:hover:not(:disabled), .hik-btn:hover:not(:disabled), .hik-toggle-btn:hover:not(:disabled) { transform: translateY(-1px); box-shadow: 0 4px 14px rgba(0,0,0,0.16); }
          .hik-icon-btn:disabled, .hik-btn:disabled, .hik-toggle-btn:disabled { opacity:0.45; cursor:not-allowed; box-shadow:none; }
          .hik-toggle-btn { width:100%; background: color-mix(in srgb, var(--hik-accent) 16%, var(--secondary-background-color)); font-weight:600; }
          .hik-ptz-shell { display:grid; gap:14px; }
          .hik-motion-grid-overlay { grid-template-columns: minmax(0, 1fr); }
          .hik-webrtc-pad-wrap { min-height: 180px; }
          .hik-webrtc-stage { display:grid; gap:12px; align-content:start; }
          .hik-webrtc-note { display:grid; grid-template-columns:auto 1fr; gap:12px; align-items:start; padding:14px; border-radius:18px; border:1px solid rgba(255,255,255,0.1); background:rgba(255,255,255,0.03); }
          .hik-webrtc-note ha-icon { width:22px; height:22px; color:var(--primary-color); }
          .hik-webrtc-note-title { font-weight:700; font-size:14px; }
          .hik-webrtc-note-copy { font-size:12px; color:var(--secondary-text-color); line-height:1.45; }
          .hik-webrtc-inline-actions { display:flex; justify-content:flex-start; }
          .hik-console-surface { border:1px solid color-mix(in srgb, var(--hik-accent) 12%, var(--divider-color)); border-radius:22px; padding:14px; background: linear-gradient(180deg, color-mix(in srgb, var(--card-background-color) 95%, var(--hik-accent) 5%), color-mix(in srgb, var(--card-background-color) 90%, var(--hik-accent) 10%)); box-shadow: inset 0 1px 0 rgba(255,255,255,0.03); display:grid; gap:12px; overflow:hidden; }
          .hik-console-topbar { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; }
          .hik-console-kicker { font-size:10px; letter-spacing:0.12em; text-transform:uppercase; opacity:0.62; }
                    .hik-console-badges { display:flex; gap:8px; flex-wrap:wrap; }
          .hik-console-badge { min-height:26px; padding:0 10px; border-radius:999px; background: color-mix(in srgb, var(--hik-accent) 14%, var(--secondary-background-color)); display:inline-flex; align-items:center; gap:6px; font-size:12px; }
          .hik-console-action { min-height:30px; padding:0 12px; border-radius:999px; font-size:12px; background: color-mix(in srgb, var(--hik-accent) 18%, var(--secondary-background-color)); }
          .hik-motion-grid { display:grid; grid-template-columns:minmax(72px,82px) minmax(0,1fr); gap:12px; align-items:stretch; }
          .hik-rail { border:1px solid color-mix(in srgb, var(--hik-accent) 9%, var(--divider-color)); border-radius:18px; background: color-mix(in srgb, var(--card-background-color) 90%, var(--hik-accent) 10%); padding:8px; display:grid; gap:8px; align-content:start; min-width:0; }
          .hik-rail.zoom { min-height:100%; }
                    .hik-rail.iris { padding:10px; }
          .hik-rail.speed { padding:10px 12px; }
          .hik-rail-head { display:flex; align-items:center; justify-content:center; gap:6px; font-size:10px; letter-spacing:0.1em; text-transform:uppercase; opacity:0.72; text-align:center; }
          .hik-rail-head ha-icon { --mdc-icon-size:14px; color:var(--hik-accent); }
          .hik-rail-stack { display:grid; gap:8px; }
          .hik-rail-stack.vertical { grid-template-columns:1fr; }
          .hik-rail-stack.horizontal { grid-template-columns:repeat(2, minmax(0,1fr)); }
          .hik-rail-btn { min-height:54px; min-width:0; width:100%; border:none; border-radius:14px; cursor:pointer; background: color-mix(in srgb, var(--secondary-background-color) 92%, transparent); color: var(--primary-text-color); display:grid; justify-items:center; align-content:center; gap:2px; padding:6px 4px; transition: transform 0.15s ease, box-shadow 0.15s ease, background 0.15s ease; }
          .hik-rail-btn:hover:not(:disabled) { transform: translateY(-1px); box-shadow: 0 4px 14px rgba(0,0,0,0.14); }
          .hik-rail-btn:disabled { opacity:0.45; cursor:not-allowed; box-shadow:none; }
          .hik-rail-btn ha-icon { --mdc-icon-size:16px; color:var(--hik-accent); }
          .hik-rail-sign { font-size:16px; line-height:1; font-weight:700; }
          .hik-rail-text { font-size:10px; line-height:1.1; opacity:0.72; }
          .hik-pad-shell { display:grid; gap:10px; min-width:0; }
          .hik-pad-stage { display:grid; gap:10px; }
          .hik-pad-meta-row { display:flex; justify-content:flex-end; }
          .hik-lens-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px; }
          .hik-lens-grid .hik-rail { padding:10px; }
          .hik-lens-grid .hik-rail-head { justify-content:flex-start; }
          .hik-lens-grid .lens-pair { grid-template-columns:repeat(2, minmax(0,1fr)); }
          .hik-pad-wrap { border:1px solid color-mix(in srgb, var(--hik-accent) 10%, var(--divider-color)); border-radius:20px; padding:10px; background: color-mix(in srgb, var(--card-background-color) 88%, var(--hik-accent) 12%); display:grid; justify-content:center; }
          .hik-pad { display:grid; grid-template-columns:repeat(3,minmax(54px,1fr)); gap:8px; justify-content:center; align-items:center; max-width:230px; width:min(100%,230px); }
          .hik-pad-fallback, .hik-rail.zoom.fallback { display:none !important; }
          .hik-overlay-primary-note { background:rgba(255,255,255,0.025); border-style:dashed; }
          .hik-pad .hik-icon-btn { min-height:54px; min-width:54px; border-radius:16px; background: color-mix(in srgb, var(--secondary-background-color) 92%, transparent); }
          .hik-pad .hik-icon-btn ha-icon { --mdc-icon-size:18px; }
          .hik-pad .hik-icon-btn.center { background: color-mix(in srgb, var(--hik-accent) 22%, var(--secondary-background-color)); }
          .hik-controls-head { display:flex; justify-content:space-between; align-items:center; gap:12px; margin-bottom: 12px; }
          .hik-speed-wrap { display:grid; gap:8px; min-width:0; }
          .hik-speed-label { display:flex; justify-content:space-between; align-items:center; font-size: 12px; gap:8px; }
          .hik-speed-value { font-weight: 700; opacity: 0.8; color: var(--hik-accent); }
          .hik-speed-track { width:100%; }
          input[type=range] { width: 100%; accent-color: var(--hik-accent); }
          .hik-row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
          .hik-meta { display:grid; grid-template-columns: 1fr 1fr; gap:10px 14px; font-size:14px; }
          .hik-meta div b { display:block; opacity:0.68; font-size:12px; margin-bottom:3px; }
          .hik-empty { padding:16px; border:1px dashed var(--divider-color); border-radius:14px; }
          .hik-code { font-family: monospace; word-break: break-all; line-height: 1.45; }
          .hik-presets { display:flex; gap:8px; flex-wrap:wrap; }
          .hik-playback-grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap:12px; margin-bottom:12px; }
          .hik-playback-input-wrap { display:grid; gap:6px; }
          .hik-playback-input-wrap span { font-size:12px; opacity:0.82; }
          .hik-playback-actions { flex-wrap:wrap; }
          .hik-preset-btn { padding: 0 14px; min-width: unset; }
          .hik-info-grid { display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap:14px; margin-top:14px; } .hik-video-accessory-wrap { margin-top:14px; } .hik-video-accessory-wrap > .hik-panel { margin:0; } .hik-video-accessory-panel { width:100%; }
          .hik-video-shell { position:relative; }
          .hik-merged-shell { display:grid; gap:14px; }
          .hik-video-block { --hik-ov-btn: clamp(30px, 8cqw, 56px); --hik-ov-radius: clamp(10px, 2.6cqw, 18px); --hik-ov-gap: clamp(5px, 1.8cqw, 10px); --hik-ov-icon: clamp(13px, 3.2cqw, 22px); position:relative; aspect-ratio:16 / 9; min-height:240px; overflow:hidden; border-radius:20px; background: radial-gradient(circle at top, rgba(255,255,255,0.06), rgba(0,0,0,0.94) 55%), #000; box-shadow: inset 0 1px 0 rgba(255,255,255,0.06), 0 18px 34px rgba(0,0,0,0.26); container-type:inline-size; }
          .hik-video-block.is-mini { --hik-ov-btn: clamp(28px, 7.6cqw, 32px); --hik-ov-radius: 16px; --hik-ov-gap: 4px; --hik-ov-icon: 16px; min-height:180px; border-radius:18px; }
          .hik-wrap.is-mini { padding:10px; }
          .hik-video-block.is-mini { outline:none; }
          .hik-video-block.is-mini:focus-visible { outline:2px solid color-mix(in srgb, var(--hik-accent) 48%, rgba(255,255,255,0.82)); outline-offset:2px; }
          .hik-video-block.is-mini .hik-video-ptz-surface { inset:10px; }
          .hik-video-block.is-mini .hik-video-media-overlay { inset:10px; opacity:0; transition:opacity 160ms ease; }
          .hik-video-block.is-mini:hover .hik-video-media-overlay,
          .hik-video-block.is-mini:focus-within .hik-video-media-overlay,
          .hik-video-block.is-mini .hik-video-media-overlay:focus-within { opacity:1; }
          .hik-video-block.is-mini .hik-video-media-topright { top:0; right:0; width:32px; max-width:none; display:grid; justify-items:end; align-content:start; gap:var(--hik-ov-gap); }
          .hik-video-block.is-mini .hik-video-media-topcenter,
          .hik-video-block.is-mini .hik-video-media-bottom:not(.is-mini-actions),
          .hik-video-block.is-mini .hik-status-pills-overlay,
          .hik-video-block.is-mini .hik-capability-banner { display:none !important; }
          .hik-video-block.is-mini .hik-video-media-btn,
          .hik-video-block.is-mini .hik-video-ptz-btn,
          .hik-video-block.is-mini .hik-video-zoom-btn { min-width:32px; width:32px; height:32px; min-height:32px; border-radius:16px; border:1px solid rgba(255,255,255,0.18); background:rgba(10,14,20,0.54); color:var(--primary-text-color); backdrop-filter:blur(10px); box-shadow:0 8px 18px rgba(0,0,0,0.22); }
          .hik-video-block.is-mini .hik-video-media-btn:hover:not(:disabled),
          .hik-video-block.is-mini .hik-video-ptz-btn:hover:not(:disabled),
          .hik-video-block.is-mini .hik-video-zoom-btn:hover:not(:disabled) { background:rgba(16,20,28,0.68); box-shadow:0 10px 22px rgba(0,0,0,0.24); }
          .hik-video-block.is-mini .hik-video-media-btn ha-icon,
          .hik-video-block.is-mini .hik-video-ptz-btn ha-icon,
          .hik-video-block.is-mini .hik-video-zoom-btn ha-icon { --mdc-icon-size:16px; color:var(--primary-text-color); }
          .hik-video-block.is-mini .hik-video-media-bottom.is-mini-actions { left:50%; right:auto; bottom:10px; width:auto; max-width:calc(100% - 24px); padding:4px; gap:6px; flex-wrap:nowrap; border-radius:18px; background:rgba(10,14,20,0.34); border:1px solid rgba(255,255,255,0.12); backdrop-filter:blur(10px); box-shadow:0 10px 24px rgba(0,0,0,0.24); }
          .hik-video-block.is-mini .hik-video-media-bottom.is-mini-actions .hik-video-media-btn { min-width:30px; width:30px; height:30px; min-height:30px; }
          .hik-video-block.is-mini .hik-video-media-bottom.is-mini-actions .hik-video-media-btn.live,
          .hik-video-block.is-mini .hik-video-media-bottom.is-mini-actions .hik-video-media-btn.is-enabled,
          .hik-video-block.is-mini .hik-video-media-bottom.is-mini-actions .hik-video-media-btn.is-talking { background:rgba(18,26,36,0.68); }
          .hik-video-block.is-mini .hik-video-media-bottom.is-mini-actions .hik-video-media-btn.is-enabled { border-color:rgba(92,214,140,0.36); box-shadow:0 0 0 1px rgba(92,214,140,0.16), 0 8px 18px rgba(0,0,0,0.22); }
          .hik-video-block.is-mini .hik-video-media-bottom.is-mini-actions .hik-video-media-btn.is-talking { border-color:rgba(255,110,110,0.34); box-shadow:0 0 0 1px rgba(255,110,110,0.16), 0 8px 18px rgba(0,0,0,0.22); }
          .hik-video-block.is-mini .hik-video-media-bottom.is-mini-actions .hik-video-media-btn.live { border-color:color-mix(in srgb, var(--accent-color, #03a9f4) 60%, rgba(255,255,255,0.18)); box-shadow:0 0 0 1px rgba(3,169,244,0.16), 0 8px 18px rgba(0,0,0,0.22); }
          .hik-video-block.is-mini .hik-video-ptz-btn.center { background:rgba(10,14,20,0.62); }
          .hik-video-block.is-mini .hik-video-ptz-center-core { inset:8px; }
          .hik-video-block.is-mini .hik-video-ptz-top { display:none; }
          .hik-video-block.is-mini .hik-video-ptz-pad { left:0; bottom:clamp(46px, 14cqw, 58px); }
          .hik-video-block.is-mini .hik-video-zoom-rail { right:0; top:50%; bottom:auto; transform:translateY(-50%); width:32px; padding:4px; border-radius:18px; background:rgba(10,14,20,0.46); border:1px solid rgba(255,255,255,0.18); box-shadow:0 8px 18px rgba(0,0,0,0.22); }
          .hik-video-block.is-mini .hik-video-zoom-track { width:2px; height:28px; background:rgba(255,255,255,0.14); }
          .hik-video-block.is-mini .hik-video-zoom-track span { top:22%; bottom:22%; }
          .hik-video-block.is-mini .hik-video-refocus-btn { display:none; }
          .hik-video-block.is-playback { box-shadow: inset 0 0 0 2px rgba(220, 36, 36, 0.85), inset 0 1px 0 rgba(255,255,255,0.04), 0 18px 34px rgba(0,0,0,0.26), 0 0 0 1px rgba(255,80,80,0.18); }
          #hikvision-video-host { width:100%; height:100%; display:block; }
          #hikvision-video-host:has(> canvas) { position:relative; background:#000; }
          #hikvision-video-host > * { width:100%; height:100%; display:block; }
          .hik-video-ptz-overlay { position:absolute; inset:0; z-index:4; pointer-events:none; opacity:0; transform:scale(0.985); transition:opacity 180ms ease, transform 180ms ease; }
          .hik-video-block:hover .hik-video-ptz-overlay,
          .hik-video-block:focus-within .hik-video-ptz-overlay,
          .hik-video-ptz-overlay:focus-within { opacity:1; transform:scale(1); }
          .hik-video-ptz-overlay.is-disabled { opacity:0.68; }
          .hik-video-ptz-overlay.is-suppressed { opacity:0 !important; transform:scale(0.985); pointer-events:none; }
          .hik-alarm-terminal-overlay { position:absolute; inset:52px 14px 14px 14px; z-index:6; display:block; pointer-events:none; }
          .hik-alarm-terminal-shell { height:100%; display:grid; grid-template-rows:auto minmax(0, 1fr); border-radius:18px; overflow:hidden; background:linear-gradient(180deg, rgba(2,10,6,0.92), rgba(4,12,8,0.88)); border:1px solid rgba(120,255,176,0.22); box-shadow:0 20px 42px rgba(0,0,0,0.36), inset 0 0 0 1px rgba(96,255,160,0.06); backdrop-filter:blur(14px) saturate(1.1); pointer-events:auto; }
          .hik-alarm-terminal-head { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 14px; border-bottom:1px solid rgba(120,255,176,0.16); background:linear-gradient(180deg, rgba(10,30,18,0.95), rgba(6,18,12,0.90)); }
          .hik-alarm-terminal-title { display:flex; align-items:center; gap:10px; min-width:0; }
          .hik-alarm-terminal-dot { width:10px; height:10px; border-radius:999px; box-shadow:0 0 10px currentColor; }
          .hik-alarm-terminal-dot.is-red { color:#ff6b6b; background:currentColor; }
          .hik-alarm-terminal-dot.is-amber { color:#ffd166; background:currentColor; }
          .hik-alarm-terminal-dot.is-green { color:#6bff95; background:currentColor; }
          .hik-alarm-terminal-heading { font:600 12px/1.2 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; letter-spacing:0.04em; color:#b8ffca; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; text-shadow:0 0 8px rgba(107,255,149,0.18); }
          .hik-alarm-terminal-actions { display:flex; align-items:center; gap:10px; }
          .hik-alarm-terminal-badge { min-height:28px; padding:0 10px; border-radius:999px; display:inline-flex; align-items:center; font:700 11px/1 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; letter-spacing:0.08em; text-transform:uppercase; border:1px solid rgba(120,255,176,0.18); background:rgba(12,28,18,0.72); color:#afffbe; }
          .hik-alarm-terminal-badge.is-alert { color:#ffd6d6; border-color:rgba(255,107,107,0.34); background:rgba(62,10,10,0.72); }
          .hik-alarm-terminal-badge.is-clear { color:#b8ffca; }
          .hc-motion { padding:14px; border:1px solid var(--divider-color); border-radius:16px; background:var(--card-background-color); margin:12px 0; font-variant-numeric:tabular-nums; }
          .hc-motion-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin:8px 0; overflow-wrap:anywhere; }
          .hc-motion-head > span,.hc-motion p,.hc-motion-days span { color:var(--secondary-text-color); font-size:12px; margin:4px 0; }
          .hc-motion-counters { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(136px,100%),1fr)); gap:6px; margin:12px 0; }
          .hc-motion-counter { min-height:44px; min-width:0; padding:6px 10px; display:flex; align-items:center; justify-content:space-between; gap:6px; border-radius:10px; background:transparent; border:1px solid var(--divider-color); color:inherit; cursor:pointer; font:inherit; }
          .hc-motion-counter span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
          .hc-motion-counter b { white-space:nowrap; }
          .hc-motion-counter[aria-pressed=true] { color:var(--primary-color); border-color:currentColor; }
          .hc-motion-total { font-size:26px; color:var(--primary-color); }
          .hc-motion-days { display:grid; grid-template-columns:repeat(7,minmax(0,1fr)); gap:4px; text-align:center; }
          .hc-motion-days button { position:relative; min-width:0; min-height:48px; padding:2px 0 6px; border:1px solid var(--divider-color); border-radius:8px; font:inherit; color:inherit; background:transparent; cursor:pointer; overflow:hidden; }
          .hc-motion-days button:after { content:""; position:absolute; bottom:0; height:4px; left:0; width:var(--bar); background:var(--primary-color); }
          .hc-motion-days b { display:block; font-size:13px; }
          .hc-motion-days button:disabled { opacity:.65; cursor:default; }
          .hc-motion-days button[aria-current=date] { border-color:var(--primary-color); }
          .hc-motion-days button[aria-pressed=true],.hc-motion-days button:enabled:hover { background:color-mix(in srgb,var(--primary-color) 16%,transparent); }
          .hc-motion-days button[aria-pressed=true] { outline:2px solid var(--primary-color); outline-offset:-2px; }
          .hc-motion-times { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(124px,100%),1fr)); gap:6px; margin:8px 0; }
          .hik-alarm-terminal-body { min-height:0; overflow:auto; padding:14px; }
          .hc-alarm-log { margin:0 0 12px; border:1px solid var(--divider-color); border-radius:12px; }
          .hc-alarm-log summary { cursor:pointer; padding:13px; font-weight:600; color:var(--primary-color); }
          .hc-alarm-log p { margin:0 13px 10px; font-size:13px; color:var(--secondary-text-color); }
          .hc-message-list { margin:0; padding:0; list-style:none; max-height:18rem; overflow:auto; }
          .hc-message-list li { display:grid; gap:6px 12px; padding:10px 13px; font-size:13px;
            grid-template-columns:repeat(auto-fit,minmax(min(100%,155px),1fr)); overflow-wrap:anywhere;
            border-top:1px solid var(--divider-color); }
          .hc-message-list time { font-variant-numeric:tabular-nums; color:var(--secondary-text-color); }
          .hc-message-list .hc-applied { color:var(--success-color,#4caf50); }
          .hik-alarm-terminal-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:14px; }
          .hik-alarm-terminal-card { min-width:0; border-radius:14px; padding:12px; background:linear-gradient(180deg, rgba(8,20,14,0.78), rgba(5,14,10,0.68)); border:1px solid rgba(120,255,176,0.12); box-shadow:inset 0 1px 0 rgba(120,255,176,0.04); }
          .hik-alarm-terminal-kicker { margin-bottom:8px; font:700 11px/1.2 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; letter-spacing:0.14em; text-transform:uppercase; color:#74f7a3; opacity:0.94; }
          .hik-alarm-terminal-card .hik-alarm-table-wrap { margin-top:0; }
          .hik-alarm-terminal-card .hik-alarm-table { font:500 12px/1.45 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; color:#dcffe6; }
          .hik-alarm-terminal-card .hik-alarm-table th, .hik-alarm-terminal-card .hik-alarm-table td { border-bottom:1px solid rgba(120,255,176,0.10); padding:9px 10px; }
          .hik-alarm-terminal-card .hik-alarm-table th { color:rgba(160,255,196,0.72); }
          .hik-alarm-terminal-card .hik-alarm-name { color:#d8ffe3; }
          .hik-alarm-terminal-card .hik-alarm-name ha-icon { color:#74f7a3; }
          .hik-alarm-terminal-card .hik-empty-note { font:500 12px/1.4 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; color:rgba(184,255,202,0.72); background:rgba(8,20,14,0.56); border:1px dashed rgba(120,255,176,0.16); }

          .hik-storage-terminal-overlay { position:absolute; inset:52px 14px 14px 14px; z-index:7; display:block; pointer-events:none; }
          .hik-storage-terminal-shell { height:100%; display:grid; grid-template-rows:auto minmax(0, 1fr); border-radius:18px; overflow:hidden; background:linear-gradient(180deg, rgba(3,11,9,0.94), rgba(5,13,18,0.90)); border:1px solid rgba(120,255,176,0.22); box-shadow:0 20px 42px rgba(0,0,0,0.40), inset 0 0 0 1px rgba(96,255,160,0.06); backdrop-filter:blur(14px) saturate(1.08); pointer-events:auto; }
          .hik-storage-terminal-head { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 14px; border-bottom:1px solid rgba(120,255,176,0.16); background:linear-gradient(180deg, rgba(8,30,24,0.95), rgba(7,18,20,0.90)); }
          .hik-storage-terminal-title { display:flex; align-items:center; gap:10px; min-width:0; }
          .hik-storage-terminal-dot { width:10px; height:10px; border-radius:999px; box-shadow:0 0 10px currentColor; }
          .hik-storage-terminal-dot.is-red { color:#ff6b6b; background:currentColor; }
          .hik-storage-terminal-dot.is-amber { color:#ffd166; background:currentColor; }
          .hik-storage-terminal-dot.is-green { color:#6bff95; background:currentColor; }
          .hik-storage-terminal-heading { font:600 12px/1.2 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; letter-spacing:0.04em; color:#b8ffca; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; text-shadow:0 0 8px rgba(107,255,149,0.18); }
          .hik-storage-terminal-actions { display:flex; align-items:center; gap:10px; }
          .hik-storage-terminal-badge { min-height:28px; padding:0 10px; border-radius:999px; display:inline-flex; align-items:center; font:700 11px/1 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; letter-spacing:0.08em; text-transform:uppercase; border:1px solid rgba(120,255,176,0.18); background:rgba(12,28,18,0.72); color:#afffbe; }
          .hik-storage-terminal-badge.is-alert { color:#ffd6d6; border-color:rgba(255,107,107,0.34); background:rgba(62,10,10,0.72); }
          .hik-storage-terminal-badge.is-warn { color:#ffe8b3; border-color:rgba(255,209,102,0.34); background:rgba(56,36,10,0.72); }
          .hik-storage-terminal-badge.is-clear { color:#b8ffca; }
          .hik-storage-terminal-body { min-height:0; overflow:auto; padding:14px; }
          .hik-storage-terminal-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:14px; }
          .hik-storage-terminal-card { min-width:0; border-radius:14px; padding:12px; background:linear-gradient(180deg, rgba(8,20,18,0.80), rgba(6,13,14,0.70)); border:1px solid rgba(120,255,176,0.12); box-shadow:inset 0 1px 0 rgba(120,255,176,0.04); }
          .hik-storage-terminal-card-span { grid-column:1 / -1; }
          .hik-storage-terminal-kicker { margin-bottom:8px; font:700 11px/1.2 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; letter-spacing:0.14em; text-transform:uppercase; color:#74f7a3; opacity:0.94; }
          .hik-storage-terminal-card .hik-meta { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px 14px; }
          .hik-storage-terminal-card .hik-meta b { display:block; margin-bottom:4px; font:700 11px/1.2 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; letter-spacing:0.08em; text-transform:uppercase; color:rgba(160,255,196,0.72); }
          .hik-storage-terminal-card .hik-meta span { display:block; font:600 12px/1.45 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; color:#dcffe6; word-break:break-word; }
          .hik-storage-terminal-usage { display:grid; gap:8px; margin-top:12px; }
          .hik-storage-terminal-usage-head { display:flex; align-items:center; justify-content:space-between; gap:12px; font:600 11px/1.2 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; letter-spacing:0.08em; text-transform:uppercase; color:rgba(160,255,196,0.74); }
          .hik-storage-terminal-bar { position:relative; height:10px; border-radius:999px; overflow:hidden; background:rgba(4,12,10,0.88); border:1px solid rgba(120,255,176,0.10); box-shadow:inset 0 1px 4px rgba(0,0,0,0.34); }
          .hik-storage-terminal-bar > span { display:block; height:100%; border-radius:inherit; background:linear-gradient(90deg, rgba(64,255,156,0.92), rgba(80,220,255,0.88)); box-shadow:0 0 18px rgba(64,255,156,0.18); }
          .hik-storage-terminal-disklist { display:grid; gap:12px; }
          .hik-storage-terminal-disk { display:grid; gap:10px; padding:12px; border-radius:12px; background:linear-gradient(180deg, rgba(8,18,16,0.82), rgba(5,11,12,0.72)); border:1px solid rgba(120,255,176,0.10); }
          .hik-storage-terminal-disk.red { border-color:rgba(255,107,107,0.28); box-shadow:inset 0 0 0 1px rgba(255,107,107,0.08); }
          .hik-storage-terminal-disk.yellow { border-color:rgba(255,209,102,0.24); box-shadow:inset 0 0 0 1px rgba(255,209,102,0.06); }
          .hik-storage-terminal-disk.green { border-color:rgba(107,255,149,0.24); box-shadow:inset 0 0 0 1px rgba(107,255,149,0.06); }
          .hik-storage-terminal-disk-head { display:grid; gap:6px; }
          .hik-storage-terminal-disk-title { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; font:700 12px/1.3 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; color:#dfffe8; }
          .hik-storage-terminal-disk-meta, .hik-storage-terminal-disk-stats { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; font:500 11px/1.35 "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; color:rgba(184,255,202,0.76); }
          .hik-storage-terminal-badges { display:flex; flex-wrap:wrap; gap:8px; }
          @media (max-width: 980px) {
            .hik-audio-terminal-shell { width:min(calc(100% - 20px), 1120px); margin-top:12px; }
            .hik-audio-terminal-grid { grid-template-columns: 1fr; }
            .hik-storage-terminal-grid { grid-template-columns:1fr; }
            .hik-storage-terminal-card-span { grid-column:auto; }
          }
          @media (max-width: 720px) {
            .hik-storage-terminal-card .hik-meta { grid-template-columns:1fr; }
          }

          .hik-video-ptz-surface { position:absolute; inset:14px; pointer-events:none; }
          .hik-video-ptz-top { position:absolute; top:0; left:0; display:flex; gap:8px; }
          .hik-video-ptz-chip { min-height:30px; padding:0 12px; border-radius:999px; display:inline-flex; align-items:center; gap:7px; font-size:12px; font-weight:700; color:#fff; background:rgba(12,16,22,0.42); border:1px solid rgba(255,255,255,0.14); backdrop-filter:blur(10px); box-shadow:0 10px 24px rgba(0,0,0,0.24); }
          .hik-video-ptz-chip.subtle { opacity:0.9; }
          .hik-video-ptz-chip ha-icon { --mdc-icon-size:14px; color:var(--hik-accent); }
          .hik-video-ptz-pad { position:absolute; left:clamp(10px, 2.8cqw, 16px); bottom:clamp(10px, 2.8cqw, 16px); display:grid; grid-template-columns:repeat(3,var(--hik-ov-btn)); gap:var(--hik-ov-gap); pointer-events:auto; }
          .hik-video-ptz-btn { position:relative; min-height:var(--hik-ov-btn); min-width:var(--hik-ov-btn); border:none; border-radius:var(--hik-ov-radius); cursor:pointer; display:grid; place-items:center; color:var(--primary-text-color); background:rgba(10,14,20,0.34); border:1px solid rgba(255,255,255,0.14); backdrop-filter:blur(12px) saturate(1.15); box-shadow:0 12px 26px rgba(0,0,0,0.28), inset 0 1px 0 rgba(255,255,255,0.08); transition:transform 120ms ease, box-shadow 150ms ease, background 150ms ease, border-color 150ms ease; }
          .hik-video-ptz-btn:hover:not(:disabled) { transform:translateY(-1px); background:rgba(14,20,28,0.48); box-shadow:0 16px 28px rgba(0,0,0,0.32), inset 0 1px 0 rgba(255,255,255,0.10), 0 0 0 1px rgba(255,255,255,0.05); }
          .hik-video-ptz-btn:active:not(:disabled) { transform:scale(0.94); background:rgba(255,255,255,0.14); }
          .hik-video-ptz-btn:disabled { opacity:0.42; cursor:not-allowed; box-shadow:none; }
          .hik-video-ptz-btn ha-icon { --mdc-icon-size:var(--hik-ov-icon); }
          .hik-video-ptz-btn.center { overflow:hidden; background:rgba(18,24,32,0.46); }
          .hik-video-ptz-center-core { position:absolute; inset:clamp(6px, 1.8cqw, 10px); border-radius:999px; background:radial-gradient(circle at 50% 45%, rgba(255,255,255,0.18), rgba(255,255,255,0.02) 65%); box-shadow:inset 0 0 0 1px rgba(255,255,255,0.08); }
          .hik-video-ptz-btn.center ha-icon { position:relative; color:var(--hik-accent); --mdc-icon-size:clamp(16px, 4.2cqw, 20px); }
          .hik-video-zoom-rail { position:absolute; right:clamp(10px, 2.8cqw, 16px); top:50%; transform:translateY(-50%); width:clamp(38px, 11cqw, 58px); padding:clamp(5px, 1.8cqw, 10px) clamp(5px, 1.4cqw, 8px); border-radius:clamp(12px, 3.4cqw, 20px); display:grid; gap:var(--hik-ov-gap); place-items:center; pointer-events:auto; background:rgba(10,14,20,0.30); border:1px solid rgba(255,255,255,0.12); backdrop-filter:blur(12px) saturate(1.15); box-shadow:0 12px 26px rgba(0,0,0,0.28); }
          .hik-video-zoom-btn { width:clamp(28px, 8cqw, 42px); height:clamp(28px, 8cqw, 42px); border:none; border-radius:clamp(9px, 2.6cqw, 14px); cursor:pointer; display:grid; place-items:center; color:var(--primary-text-color); background:rgba(255,255,255,0.06); border:1px solid rgba(255,255,255,0.10); transition:transform 120ms ease, background 150ms ease, box-shadow 150ms ease; }
          .hik-video-zoom-btn:hover:not(:disabled) { transform:translateY(-1px); background:rgba(255,255,255,0.12); box-shadow:0 8px 18px rgba(0,0,0,0.24); }
          .hik-video-zoom-btn:active:not(:disabled) { transform:scale(0.94); }
          .hik-video-zoom-btn:disabled { opacity:0.42; cursor:not-allowed; box-shadow:none; }
          .hik-video-zoom-btn ha-icon { --mdc-icon-size:clamp(12px, 3.6cqw, 18px); color:var(--hik-accent); }
          .hik-video-zoom-track { width:clamp(5px, 1.4cqw, 6px); height:clamp(52px, 18cqw, 88px); border-radius:999px; position:relative; background:rgba(255,255,255,0.10); overflow:hidden; }
          .hik-video-zoom-track span { position:absolute; left:0; right:0; top:18%; bottom:18%; border-radius:999px; background:linear-gradient(180deg, color-mix(in srgb, var(--hik-accent) 82%, #fff 8%), rgba(255,255,255,0.10)); opacity:0.9; }
          .hik-video-refocus-btn { position:absolute; left:clamp(10px, 2.8cqw, 16px); bottom:calc((var(--hik-ov-btn) * 3) + (var(--hik-ov-gap) * 3) + clamp(10px, 3cqw, 18px)); min-height:clamp(30px, 7.2cqw, 38px); padding:0 clamp(9px, 2.8cqw, 14px); border:none; border-radius:999px; cursor:pointer; display:inline-flex; align-items:center; gap:clamp(6px, 1.8cqw, 8px); color:var(--primary-text-color); background:rgba(10,14,20,0.36); border:1px solid rgba(255,255,255,0.14); backdrop-filter:blur(12px) saturate(1.15); box-shadow:0 12px 26px rgba(0,0,0,0.28); pointer-events:auto; transition:transform 120ms ease, background 150ms ease, box-shadow 150ms ease; }
          .hik-video-refocus-btn:hover:not(:disabled) { transform:translateY(-1px); background:rgba(14,20,28,0.48); }
          .hik-video-refocus-btn:active:not(:disabled) { transform:scale(0.97); }
          .hik-video-refocus-btn:disabled { opacity:0.42; cursor:not-allowed; box-shadow:none; }
          .hik-video-refocus-btn ha-icon { --mdc-icon-size:clamp(14px, 3.6cqw, 16px); color:var(--hik-accent); }
          .hik-video-media-overlay { position:absolute; inset:14px 14px 14px 14px; z-index:4; pointer-events:none; }
          .hik-grid-media-host { position:absolute; inset:0; display:block; }
          .hik-grid-media-host > * { width:100%; height:100%; display:block; }
          .hik-grid-media-host hui-image, .hik-grid-media-host ha-card, .hik-grid-media-host img, .hik-grid-media-host video, .hik-grid-media-host iframe { width:100% !important; height:100% !important; object-fit:cover; background:#000; }
          .hik-video-media-topcenter { position:absolute; top:0; left:50%; transform:translateX(-50%); display:flex; gap:var(--hik-ov-gap); pointer-events:auto; align-items:center; justify-content:center; z-index:2; padding:0 8px; }          .hik-video-media-topright { position:absolute; top:0; right:0; display:flex; gap:var(--hik-ov-gap); pointer-events:auto; align-items:flex-start; flex-wrap:wrap; justify-content:flex-end; max-width:min(72%, 900px); z-index:2; }
          .hik-status-pills-overlay { position:absolute; top:0; left:0; display:flex; gap:6px; align-items:center; pointer-events:auto; z-index:2; flex-wrap:wrap; max-width:min(88%, 760px); }
          .hik-version-chip, .hik-status-pill-btn, .hik-status-pill-indicator { min-height:18px; padding:0 7px; border-radius:999px; display:inline-flex; align-items:center; justify-content:center; font-size:10px; font-weight:700; letter-spacing:0.04em; line-height:1; color:rgba(255,255,255,0.92); background:rgba(10,14,20,0.34); border:1px solid rgba(255,255,255,0.10); backdrop-filter:blur(10px) saturate(1.1); box-shadow:0 6px 16px rgba(0,0,0,0.20); white-space:nowrap; }
          .hik-status-pill-btn, .hik-status-pill-indicator { min-height:22px; padding:0 9px; gap:4px; }
          .hik-status-pill-btn { cursor:pointer; pointer-events:auto; }
          .hik-status-pill-btn ha-icon, .hik-status-pill-indicator ha-icon { --mdc-icon-size:12px; color:var(--hik-accent); }
          .hik-status-pill-indicator { pointer-events:auto; }
          .hik-status-pill-indicator.is-muted { color:rgba(255,255,255,0.72); border-color:rgba(255,255,255,0.08); background:rgba(10,14,20,0.28); }
          .hik-status-pill-btn.is-active { background:rgba(120,16,16,0.46); border-color:rgba(255,80,80,0.30); box-shadow:0 0 0 1px rgba(255,80,80,0.12), 0 6px 16px rgba(0,0,0,0.20); }
          .hik-status-pill-btn:hover:not(:disabled) { background:rgba(14,20,28,0.48); transform:translateY(-1px); }
          .hik-status-pill-btn:active:not(:disabled) { transform:scale(0.97); }
          .hik-video-media-bottom { position:absolute; left:50%; bottom:14px; transform:translateX(-50%); display:flex; gap:var(--hik-ov-gap); align-items:center; pointer-events:auto; flex-wrap:wrap; justify-content:center; }
          .hik-video-media-btn { min-width:clamp(34px, 3.8vw, 42px); height:clamp(34px, 3.8vw, 42px); border:none; border-radius:clamp(10px, 1vw, 14px); display:grid; place-items:center; cursor:pointer; color:var(--primary-text-color); background:rgba(10,14,20,0.38); border:1px solid rgba(255,255,255,0.14); backdrop-filter:blur(12px) saturate(1.15); box-shadow:0 12px 26px rgba(0,0,0,0.28); transition:transform 120ms ease, background 150ms ease, box-shadow 150ms ease; }          .hik-video-media-btn.is-active { background:rgba(120,16,16,0.50); border-color:rgba(255,80,80,0.34); box-shadow:0 0 0 1px rgba(255,80,80,0.14), 0 12px 26px rgba(0,0,0,0.28); }
          .hik-video-media-btn:hover:not(:disabled) { transform:translateY(-1px); background:rgba(14,20,28,0.48); }
          .hik-video-media-btn:active:not(:disabled) { transform:scale(0.95); }
          .hik-video-media-btn.live { box-shadow:0 0 0 1px rgba(255,80,80,0.45), 0 12px 26px rgba(0,0,0,0.28); background:rgba(80,16,16,0.46); }
          .hik-video-media-btn.is-enabled { background:rgba(16,32,24,0.52); border-color:rgba(92,214,140,0.34); box-shadow:0 0 0 1px rgba(92,214,140,0.16), 0 12px 26px rgba(0,0,0,0.28); }
          .hik-video-media-btn.is-talking { background:rgba(52,20,24,0.56); border-color:rgba(255,110,110,0.34); box-shadow:0 0 0 1px rgba(255,110,110,0.16), 0 12px 26px rgba(0,0,0,0.28); }
          .hik-video-media-btn ha-icon { --mdc-icon-size:18px; color:var(--hik-accent); }
          .hik-video-audio-chip { min-height:clamp(34px, 3.8vw, 42px); padding:0 clamp(8px, 0.9vw, 12px) 0 clamp(8px, 0.8vw, 10px); border:none; border-radius:clamp(10px, 1vw, 14px); display:inline-flex; align-items:center; gap:clamp(6px, 0.8vw, 10px); cursor:pointer; color:var(--primary-text-color); background:rgba(10,14,20,0.38); border:1px solid rgba(255,255,255,0.14); backdrop-filter:blur(12px) saturate(1.15); box-shadow:0 12px 26px rgba(0,0,0,0.28); transition:transform 120ms ease, background 150ms ease, box-shadow 150ms ease, border-color 150ms ease; }
          .hik-video-audio-chip:hover:not(:disabled) { transform:translateY(-1px); background:rgba(14,20,28,0.48); }
          .hik-video-audio-chip:active:not(:disabled) { transform:scale(0.97); }
          .hik-video-audio-chip:disabled { opacity:0.45; cursor:not-allowed; box-shadow:none; }
          .hik-video-audio-chip.is-live { background:rgba(16,32,24,0.52); border-color:rgba(92, 214, 140, 0.34); box-shadow:0 0 0 1px rgba(92,214,140,0.16), 0 12px 26px rgba(0,0,0,0.28); }
          .hik-video-audio-chip-mic.is-live { background:rgba(52,20,24,0.56); border-color:rgba(255,110,110,0.34); box-shadow:0 0 0 1px rgba(255,110,110,0.16), 0 12px 26px rgba(0,0,0,0.28); }
          .hik-video-audio-icon { width:24px; height:24px; display:grid; place-items:center; }
          .hik-video-audio-icon ha-icon { --mdc-icon-size:18px; color:var(--hik-accent); }
          .hik-video-audio-meta { display:grid; gap:1px; min-width:0; text-align:left; }
          .hik-video-audio-label { font-size:10px; text-transform:uppercase; letter-spacing:0.08em; opacity:0.72; line-height:1; }
          .hik-video-audio-state { font-size:12px; font-weight:700; line-height:1.15; white-space:nowrap; }
          .hik-video-audio-waves { width:22px; height:18px; display:flex; align-items:flex-end; gap:2px; justify-content:center; }
          .hik-video-audio-waves i { width:4px; border-radius:999px; height:5px; background:rgba(255,255,255,0.34); transform-origin:center bottom; transition:background 120ms ease; }
          .hik-video-audio-chip.is-live .hik-video-audio-waves i:nth-child(1) { animation:hikAudioWave 0.9s ease-in-out infinite; }
          .hik-video-audio-chip.is-live .hik-video-audio-waves i:nth-child(2) { animation:hikAudioWave 0.9s ease-in-out 0.12s infinite; }
          .hik-video-audio-chip.is-live .hik-video-audio-waves i:nth-child(3) { animation:hikAudioWave 0.9s ease-in-out 0.24s infinite; }
          .hik-video-audio-chip.is-live .hik-video-audio-waves i { background:color-mix(in srgb, var(--hik-accent) 78%, white 14%); }
          @keyframes hikAudioWave {
            0%, 100% { height:5px; opacity:0.45; }
            50% { height:16px; opacity:1; }
          }
          .hik-video-mini-select { min-height:clamp(34px, 3.8vw, 42px); padding:clamp(4px, 0.6vw, 6px) clamp(8px, 0.8vw, 10px); border-radius:clamp(10px, 1vw, 14px); display:grid; gap:3px; background:rgba(10,14,20,0.38); border:1px solid rgba(255,255,255,0.14); backdrop-filter:blur(12px) saturate(1.15); box-shadow:0 12px 26px rgba(0,0,0,0.28); }          .hik-video-mini-select.wide { min-width:min(240px, 56vw); }
          .hik-video-mini-select span { font-size:10px; text-transform:uppercase; letter-spacing:0.08em; opacity:0.72; }
          .hik-video-mini-select select, .hik-video-mini-input { background:rgba(8,12,18,0.92); color:var(--primary-text-color); border:none; outline:none; font-size:12px; min-width:112px; border-radius:10px; -webkit-text-fill-color:currentColor; }          .hik-video-mini-select select:focus, .hik-video-mini-input:focus, .hik-select:focus { background:rgba(10,14,20,0.98); box-shadow:0 0 0 1px rgba(93, 173, 255, 0.26); }          .hik-video-mini-select select option, .hik-video-mini-select select optgroup, .hik-select option, .hik-select optgroup { color:#f5f7fa; background-color:#111827; }
          .hik-video-volume-rail { min-height:clamp(34px, 3.8vw, 42px); padding:0 clamp(8px, 0.8vw, 12px); border-radius:clamp(10px, 1vw, 14px); display:flex; align-items:center; gap:8px; background:rgba(10,14,20,0.38); border:1px solid rgba(255,255,255,0.14); backdrop-filter:blur(12px) saturate(1.15); box-shadow:0 12px 26px rgba(0,0,0,0.28); }          .hik-video-volume-rail.compact { min-width:160px; padding-right:10px; align-self:flex-start; }          .hik-overlay-slider-value { font-size:11px; font-weight:700; opacity:0.84; min-width:38px; text-align:right; }          .hik-video-playback-panel { position:absolute; left:50%; bottom:14px; transform:translateX(-50%); width:min(92%, 520px); display:grid; gap:10px; padding:12px; border-radius:18px; pointer-events:auto; background:rgba(18,18,22,0.46); border:1px solid rgba(255,255,255,0.14); backdrop-filter:blur(14px) saturate(1.1); box-shadow:0 12px 26px rgba(0,0,0,0.32); }          .hik-video-playback-panel.is-recording { border-color:rgba(255,80,80,0.46); box-shadow:0 0 0 1px rgba(255,80,80,0.16), 0 12px 26px rgba(0,0,0,0.32); }          .hik-video-playback-head { display:flex; justify-content:space-between; gap:10px; align-items:center; flex-wrap:wrap; }          .hik-video-playback-title { display:inline-flex; align-items:center; gap:8px; font-weight:700; }          .hik-video-playback-title ha-icon { --mdc-icon-size:16px; color:#ff6b6b; }          .hik-video-playback-state { font-size:12px; opacity:0.84; }          .hik-video-playback-grid { display:grid; grid-template-columns:minmax(0,1fr) minmax(110px, 0.45fr); gap:10px; }          .hik-video-playback-actions { display:flex; gap:var(--hik-ov-gap); justify-content:center; flex-wrap:wrap; }
          .hik-debug-terminal-overlay { position:absolute; inset:12px; z-index:12; pointer-events:none; }
          .hik-debug-terminal-overlay::before { content:""; position:absolute; inset:0; border-radius:18px; background:linear-gradient(180deg, rgba(0,0,0,0.08), rgba(0,0,0,0.24)); pointer-events:none; }
          .hik-debug-terminal-window { position:absolute; top:0; left:0; width:min(calc(100% - 12px), var(--hik-debug-overlay-width, 960px)); height:min(calc(100% - 12px), var(--hik-debug-overlay-height, 620px)); transform:translate(var(--hik-debug-overlay-x, 24px), var(--hik-debug-overlay-y, 24px)); display:grid; grid-template-rows:auto minmax(0, 1fr); border-radius:18px; overflow:hidden; pointer-events:auto; background:linear-gradient(180deg, rgba(8,12,16,0.985), rgba(10,14,20,0.97)); border:1px solid rgba(120,255,178,0.16); box-shadow:0 24px 64px rgba(0,0,0,0.58), 0 0 0 1px rgba(77,208,132,0.06); backdrop-filter:blur(14px) saturate(1.08); min-width:520px; min-height:320px; max-width:calc(100% - 12px); max-height:calc(100% - 12px); will-change:transform, width, height; touch-action:none; }
          .hik-debug-terminal-window.is-moving, .hik-debug-terminal-window.is-resizing { user-select:none; }
          .hik-debug-terminal-head { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:10px 12px; background:linear-gradient(180deg, rgba(18,25,32,0.98), rgba(11,16,22,0.96)); border-bottom:1px solid rgba(120,255,178,0.12); cursor:move; touch-action:none; }
          .hik-debug-terminal-title { display:inline-flex; align-items:center; gap:10px; font-weight:700; letter-spacing:0.02em; }
          .hik-debug-terminal-title ha-icon { --mdc-icon-size:16px; color:#87f7b9; }
          .hik-debug-terminal-dot { width:10px; height:10px; border-radius:50%; display:inline-block; box-shadow:0 0 0 1px rgba(255,255,255,0.08) inset; }
          .hik-debug-terminal-dot.red { background:#ff5f57; }
          .hik-debug-terminal-dot.amber { background:#ffbd2e; }
          .hik-debug-terminal-dot.green { background:#28c840; }
          .hik-debug-terminal-actions { display:flex; align-items:center; gap:8px; position:relative; z-index:2; }
          .hik-debug-terminal-body { min-height:0; overflow:hidden; padding:12px; display:grid; grid-template-rows:auto auto minmax(0, 1fr); gap:12px; background:rgba(5,8,12,0.22); }
          .hik-debug-resize-handle { position:absolute; right:0; bottom:0; width:46px; height:46px; border:none; background:transparent; cursor:nwse-resize; pointer-events:auto; touch-action:none; z-index:2; }
          .hik-debug-resize-handle::before { content:""; position:absolute; right:10px; bottom:10px; width:18px; height:18px; border-right:2px solid rgba(135,247,185,0.68); border-bottom:2px solid rgba(135,247,185,0.68); opacity:0.9; }
          .hik-video-volume-rail ha-icon { --mdc-icon-size:16px; color:var(--hik-accent); }
          .hik-video-volume-rail input { width:110px; }          .hik-video-volume-rail.compact input { width:86px; }
          .hik-capability-banner { margin:10px 0 0; display:grid; gap:8px; }
          .hik-capability-banner-item { padding:10px 12px; display:grid; grid-template-columns:auto 1fr; gap:10px; align-items:start; border-radius:14px; border:1px solid rgba(245,166,35,0.24); background:rgba(245,166,35,0.08); color:var(--primary-text-color); backdrop-filter: blur(10px); }
          .hik-capability-banner-item ha-icon { --mdc-icon-size:18px; color:#f5a623; margin-top:1px; }
          .hik-capability-banner-item b { display:block; font-size:12px; margin-bottom:2px; }
          .hik-capability-banner-item span { display:block; font-size:12px; opacity:0.88; line-height:1.4; }
          .hik-video-block video, .hik-video-block img, .hik-video-block iframe { width:100%; height:100%; object-fit:contain; background:#000; }
          .hik-controls-block { border-top:1px solid color-mix(in srgb, var(--hik-accent) 10%, var(--divider-color)); padding-top:14px; }
          .hik-overlay-toggle { position:absolute; left:50%; bottom:14px; transform:translateX(-50%); z-index:3; }
          .hik-overlay-toggle .hik-toggle-btn { width:auto; padding: 0 16px; border-radius:999px; min-height:42px; box-shadow:0 8px 24px rgba(0,0,0,0.28); backdrop-filter: blur(10px); }
          .hik-faint { opacity:0.72; }
          .hik-position-card { margin-top:14px; border:1px solid color-mix(in srgb, var(--hik-accent) 12%, var(--divider-color)); border-radius:16px; padding:12px; background: color-mix(in srgb, var(--card-background-color) 92%, var(--hik-accent) 8%); display:grid; gap:12px; }
          .hik-video-overlay-badges { position:absolute; inset:14px auto auto 14px; z-index:3; display:flex; gap:8px; flex-wrap:wrap; pointer-events:none; }
          .hik-video-badge { min-height:30px; padding:0 12px; border-radius:999px; display:inline-flex; align-items:center; gap:7px; font-size:12px; font-weight:700; backdrop-filter: blur(8px); box-shadow: 0 8px 22px rgba(0,0,0,0.24); }
          .hik-video-badge ha-icon { --mdc-icon-size:14px; }
          .hik-video-badge.recording { color:#fff; background: linear-gradient(90deg, rgba(120,0,0,0.92), rgba(220,0,0,0.96), rgba(120,0,0,0.92)); background-size: 200% 100%; animation: hikPulseRecording 1.4s ease-in-out infinite; }
          .hik-video-badge.live-state { color: var(--primary-text-color); background: rgba(0,0,0,0.48); }
          .hik-video-badge.paused { color: var(--primary-text-color); background: rgba(0,0,0,0.58); }
          .hik-audio-panel { display:grid; gap:12px; margin-top:14px; padding:16px; border-radius:20px; border:1px solid color-mix(in srgb, var(--hik-accent) 12%, var(--divider-color)); background: linear-gradient(180deg, color-mix(in srgb, var(--card-background-color) 93%, var(--hik-accent) 7%), color-mix(in srgb, var(--card-background-color) 97%, #000 3%)); box-shadow: inset 0 1px 0 rgba(255,255,255,0.04); }
          .hik-audio-head { display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap; align-items:center; }
          .hik-audio-pills { display:flex; gap:8px; flex-wrap:wrap; }
          .hik-audio-console-grid { display:grid; grid-template-columns: minmax(0, 1.05fr) minmax(0, 1.05fr) minmax(220px, 0.9fr) minmax(220px, 0.9fr); gap:12px; align-items:stretch; }
          .hik-audio-meter-card, .hik-audio-controls-card { display:grid; gap:10px; padding:14px; border-radius:16px; border:1px solid color-mix(in srgb, var(--hik-accent) 10%, var(--divider-color)); background: color-mix(in srgb, var(--secondary-background-color) 92%, transparent); min-width:0; }
          .hik-audio-meter-card.active { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--success-color) 16%, transparent); }
          .hik-audio-meter-card.live { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--error-color) 16%, transparent); }
          .hik-audio-meter-card.disabled { opacity:0.74; }
          .hik-audio-meter-head { display:flex; justify-content:space-between; align-items:center; gap:10px; }
          .hik-audio-meter-title { display:flex; align-items:center; gap:8px; font-weight:700; }
          .hik-audio-meter-title ha-icon { --mdc-icon-size:18px; }
          .hik-audio-meter-value { font-size:12px; font-weight:800; color: var(--hik-accent); letter-spacing:0.02em; }
          .hik-audio-meter-shell { position:relative; min-height:14px; border-radius:999px; overflow:hidden; background: color-mix(in srgb, var(--secondary-background-color) 82%, #000 18%); box-shadow: inset 0 1px 2px rgba(0,0,0,0.24); }
          .hik-audio-meter-fill { position:absolute; inset:0 auto 0 0; width: var(--hik-audio-level, 0%); max-width:100%; background: linear-gradient(90deg, color-mix(in srgb, var(--success-color) 70%, #22c55e), color-mix(in srgb, var(--warning-color) 80%, #f59e0b), color-mix(in srgb, var(--error-color) 80%, #ef4444)); transition: width 90ms linear; }
          .hik-audio-meter-fill.mic { background: linear-gradient(90deg, color-mix(in srgb, var(--primary-color) 78%, #38bdf8), color-mix(in srgb, var(--warning-color) 74%, #f59e0b), color-mix(in srgb, var(--error-color) 82%, #ef4444)); }
          .hik-audio-meter-peak { position:absolute; inset:1px auto 1px 0; left: var(--hik-audio-peak, 0%); width:2px; border-radius:999px; background: rgba(255,255,255,0.92); box-shadow: 0 0 0 1px rgba(0,0,0,0.18); transform: translateX(-1px); transition: left 120ms linear; }
          .hik-audio-meter-caption { font-size:12px; opacity:0.74; }
          .hik-audio-btn { width:100%; justify-content:center; }
          .hik-talk-btn.live { background: color-mix(in srgb, var(--error-color) 20%, var(--card-background-color)); border-color: color-mix(in srgb, var(--error-color) 30%, transparent); animation: hikTalkPulse 1.4s ease-in-out infinite; }
          .hik-audio-slider { display:grid; gap:6px; min-width:0; }
          .hik-audio-slider span { display:flex; justify-content:space-between; gap:8px; font-size:12px; }
          .hik-audio-note { min-height:44px; display:flex; gap:8px; align-items:center; padding:0 12px; border-radius:12px; border:1px dashed color-mix(in srgb, var(--hik-accent) 16%, var(--divider-color)); }
          .hik-audio-note.compact { min-height:auto; padding:10px 12px; }
          .hik-audio-note.fill { height:100%; }

.hik-audio-console-overlay { align-items:flex-start; }
.hik-audio-terminal-shell { width:min(1120px, calc(100% - 32px)); margin:18px auto 0; }
.hik-audio-terminal-body { gap:16px; }
.hik-audio-terminal-grid { grid-template-columns: repeat(2, minmax(260px, 1fr)); }
.hik-audio-terminal-card { position:relative; overflow:hidden; transition: transform 180ms ease, box-shadow 180ms ease, border-color 180ms ease; }
.hik-audio-terminal-card::after { content:""; position:absolute; inset:auto -20% -50% auto; width:180px; height:180px; background: radial-gradient(circle, color-mix(in srgb, var(--hik-accent) 22%, transparent) 0%, transparent 68%); opacity:0.7; pointer-events:none; }
.hik-audio-terminal-card:hover { transform: translateY(-2px); box-shadow: 0 14px 30px rgba(0, 0, 0, 0.22); }
.hik-audio-terminal-card.is-live { border-color: color-mix(in srgb, var(--hik-accent) 44%, var(--divider-color)); }
.hik-audio-terminal-card.is-live .hik-storage-terminal-kicker { color: var(--hik-accent); }
.hik-audio-terminal-card.is-disabled { opacity: 0.72; }
.hik-audio-terminal-actions-row { display:flex; gap:8px; flex-wrap:wrap; margin:12px 0; }
.hik-audio-terminal-pill-row { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
.hik-audio-terminal-footer { display:flex; gap:12px; flex-wrap:wrap; padding-top:2px; font-size:12px; opacity:0.82; }
.hik-audio-terminal-footer span { display:inline-flex; align-items:center; gap:6px; }
.hik-audio-console-overlay .hik-audio-meter-shell { margin: 10px 0 14px; min-height: 34px; }
.hik-audio-console-overlay .hik-audio-note.live,
.hik-audio-console-overlay .hik-talk-btn.live { animation: hikAudioConsolePulse 1.8s ease-in-out infinite; }
@keyframes hikAudioConsolePulse {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--hik-accent) 0%, transparent); }
  50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--hik-accent) 14%, transparent); }
}

          .hik-debug-summary { cursor:pointer; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:16px 18px 12px; background:linear-gradient(180deg, rgba(255,255,255,0.02), rgba(0,0,0,0.08)); }
          .hik-debug-summary::-webkit-details-marker { display:none; }
          .hik-debug-actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:0; }
          .hik-debug-btn { border:1px solid rgba(255,255,255,0.12); background:rgba(10,14,20,0.34); color:inherit; border-radius:12px; padding:7px 12px; font-size:12px; cursor:pointer; backdrop-filter:blur(10px); box-shadow:0 8px 20px rgba(0,0,0,0.16); transition:transform 120ms ease, background 150ms ease, border-color 150ms ease; }
          .hik-debug-btn:hover { background:rgba(14,20,28,0.44); transform:translateY(-1px); }
          .hik-debug-btn.is-active { background:rgba(245,166,35,0.14); border-color:rgba(245,166,35,0.28); }
          .hik-debug-new-badge { display:inline-flex; align-items:center; min-height:32px; padding:0 11px; border-radius:999px; background:rgba(245,166,35,0.14); border:1px solid rgba(245,166,35,0.28); font-size:12px; backdrop-filter:blur(10px); }
          .hik-debug-textarea { width:100%; min-height:120px; max-height:200px; margin-top:0; padding:12px; border-radius:14px; border:1px solid rgba(255,255,255,0.10); background:rgba(10,14,20,0.42); color:inherit; font-size:11px; line-height:1.38; font-family:monospace; resize:vertical; box-sizing:border-box; white-space:pre; box-shadow: inset 0 1px 0 rgba(255,255,255,0.04); }
          .hik-rec-dot { width:9px; height:9px; border-radius:50%; background:#fff; box-shadow:0 0 0 0 rgba(255,255,255,0.65); animation: hikRecDot 1.4s ease-in-out infinite; }
          @keyframes hikPulseRecording { 0% { background-position: 0% 50%; filter: brightness(0.92); } 50% { background-position: 100% 50%; filter: brightness(1.08); } 100% { background-position: 0% 50%; filter: brightness(0.92); } }
          @keyframes hikRecDot { 0% { transform: scale(0.9); box-shadow:0 0 0 0 rgba(255,255,255,0.65); } 70% { transform: scale(1.08); box-shadow:0 0 0 8px rgba(255,255,255,0); } 100% { transform: scale(0.9); box-shadow:0 0 0 0 rgba(255,255,255,0); } }
          @keyframes hikTalkPulse { 0% { transform: translateY(0) scale(1); box-shadow: 0 0 0 1px color-mix(in srgb, var(--error-color) 26%, transparent), 0 0 0 0 color-mix(in srgb, var(--error-color) 18%, transparent), 0 18px 32px rgba(0,0,0,0.16); } 60% { transform: translateY(-1px) scale(1.01); box-shadow: 0 0 0 1px color-mix(in srgb, var(--error-color) 36%, transparent), 0 0 0 12px color-mix(in srgb, var(--error-color) 0%, transparent), 0 20px 34px rgba(0,0,0,0.18); } 100% { transform: translateY(0) scale(1); box-shadow: 0 0 0 1px color-mix(in srgb, var(--error-color) 26%, transparent), 0 0 0 0 color-mix(in srgb, var(--error-color) 0%, transparent), 0 18px 32px rgba(0,0,0,0.16); } }
          .hik-position-head { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; }
          .hik-position-body { display:grid; grid-template-columns: 120px 1fr; gap:14px; align-items:center; }
          .hik-indicator-wrap { transition: transform 0.18s ease; transform-origin:center; }
          .hik-indicator-grid { display:grid; grid-template-columns:repeat(3, 1fr); gap:6px; text-align:center; font-size:20px; }
          .hik-indicator-grid div { min-height:28px; display:flex; align-items:center; justify-content:center; opacity:0.22; border-radius:10px; background: color-mix(in srgb, var(--secondary-background-color) 88%, transparent); }
          .hik-indicator-grid div.active { opacity:1; color:var(--hik-accent); background: color-mix(in srgb, var(--hik-accent) 18%, var(--secondary-background-color)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--hik-accent) 22%, transparent); }
          .hik-indicator-grid div.center { font-size:24px; }
          .hik-position-meta { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; }
          .hik-position-meta div b { display:block; opacity:0.68; font-size:12px; margin-bottom:3px; }
          .hik-zoom-track-wrap { display:grid; gap:6px; }
          .hik-zoom-track-label { display:flex; justify-content:space-between; font-size:12px; opacity:0.72; }
          .hik-zoom-track { display:grid; grid-template-columns:1fr 18px 1fr; align-items:center; gap:8px; }
          .hik-zoom-side { position:relative; min-height:10px; border-radius:999px; background: var(--secondary-background-color); overflow:hidden; }
          .hik-zoom-side::after { content:""; position:absolute; inset:0; width: calc((var(--fill) / var(--max)) * 100%); background: color-mix(in srgb, var(--hik-accent) 40%, transparent); }
          .hik-zoom-side.out::after { right:0; left:auto; }
          .hik-zoom-center { width:18px; height:18px; border-radius:999px; background: color-mix(in srgb, var(--hik-accent) 24%, var(--secondary-background-color)); justify-self:center; }
          @media (max-width: 1180px) {
            .hik-audio-console-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          }
          @media (max-width: 1080px) {
            .hik-grid, .hik-info-grid, .hik-stream-grid { grid-template-columns:1fr; }
          }
          @media (max-width: 700px) {
            .hik-titlebar, .hik-controls-head, .hik-console-topbar { flex-direction:column; align-items:stretch; }
            .hik-meta { grid-template-columns:1fr; }
            .hik-console-badges { width:100%; }
            .hik-motion-grid, .hik-lens-grid { grid-template-columns:1fr; }
            .hik-audio-console-grid { grid-template-columns:1fr; }
            .hik-pad { max-width:220px; }
            .hik-video-ptz-pad { left:12px; bottom:12px; }
            .hik-video-zoom-rail { right:12px; }
            .hik-video-refocus-btn { left:12px; }
            .hik-video-refocus-btn span { font-size:12px; }
            .hik-video-media-topcenter { top:6px; }
            .hik-video-media-topright { top:46px; gap:6px; max-width:calc(100% - 12px); }
            .hik-video-audio-state { font-size:11px; }
            .hik-video-volume-rail.compact { min-width:132px; }
            .hik-video-volume-rail.compact input { width:62px; }
            .hik-video-audio-waves { width:18px; }
            .hik-video-media-bottom { bottom:10px; gap:8px; width:calc(100% - 24px); }
            .hik-video-mini-select select, .hik-video-mini-input { min-width:88px; font-size:11px; }
            .hik-video-volume-rail input { width:74px; }
            .hik-video-playback-panel { width:calc(100% - 24px); bottom:10px; padding:10px; }
            .hik-video-playback-grid { grid-template-columns:1fr; } .hik-video-playback-ticker { flex-direction:column; align-items:flex-start; }
          }
          /* Keep presentation scoped to each card, including mixed themes on one dashboard. */
          ha-hikvision-bridge-card:fullscreen { overflow:auto; background:var(--primary-background-color,#10151e); }
          .hc-card {
            container:hik-card / inline-size;
            --hc-bg:var(--ha-card-background,var(--card-background-color,#fff));
            --hc-ink:var(--primary-text-color,#182435);
            --hc-muted:var(--secondary-text-color,#566679);
            --hc-ok:var(--success-color,#168451);
            --hc-warning:var(--warning-color,#a76000);
            --hc-red:var(--error-color,#c63143);
            --hc-line:color-mix(in srgb,var(--hc-ink) 15%, transparent);
            --hc-layer:color-mix(in srgb,var(--hc-ink) 5%,var(--hc-bg));
            --hc-tint:color-mix(in srgb,var(--hik-accent) var(--hik-panel-tint),var(--hc-bg));
            --hc-gap:12px; --hc-pad:14px;
            background:var(--hc-bg); color:var(--hc-ink);
          }
          .hc-card[data-theme="dark"] {
            color-scheme:dark; --hc-bg:#111925; --hc-ink:#f1f5fe; --hc-muted:#adbed1;
            --hc-ok:#56d9a3; --hc-warning:#ffc365; --hc-red:#ff8b90;
          }
          .hc-card[data-theme="light"] {
            color-scheme:light; --hc-bg:#fff; --hc-ink:#142539; --hc-muted:#516179;
            --hc-ok:#097449; --hc-warning:#925000; --hc-red:#bd2336;
          }
          .hc-card[data-layout="compact"] { --hc-gap:6px; --hc-pad:8px; }
          .hc-card[data-layout="expanded"] { --hc-gap:18px; --hc-pad:20px; }
          /* Replaced status rows must not become dashboard scroll anchors. */
          .hc-shell { overflow-anchor:none; --primary-text-color:var(--hc-ink); --secondary-text-color:var(--hc-muted);
            --secondary-background-color:var(--hc-layer); --divider-color:var(--hc-line);
            display:grid; grid-template-columns:minmax(0,1fr); gap:var(--hc-gap); padding:var(--hc-pad);
            font-size:14px; line-height:1.4; overflow-wrap:anywhere; }
          .hc-shell *, .hc-editor * { box-sizing:border-box; min-width:0; }
          .hc-shell :focus-visible { outline:3px solid var(--hik-accent); outline-offset:2px; }
          .hc-shell :is(input,select) { accent-color:var(--hik-accent); font:inherit; margin:0; }
          .hc-shell :is(input[type="datetime-local"],select) { color:var(--hc-ink); background:var(--hc-bg);
            border:1px solid var(--hc-line); border-radius:10px; min-height:44px; padding:6px; width:100%; }
          .hc-shell input[type="range"] { width:100%; height:44px; cursor:pointer; }
          .hc-row,.hc-pair,.hc-cameras,.hc-pad-wrap,.hc-transport,.hc-presets,.hc-media {
            display:flex; align-items:center; gap:8px; flex-wrap:wrap;
          }
          .hc-row { justify-content:space-between; }
          .hc-heading { flex:1 1 165px; }
          .hc-heading strong { font-size:20px; letter-spacing:-.35px; }
          .hc-secondary { font-size:13px; color:var(--hc-muted); }
          .hc-cameras { flex-wrap:nowrap; overflow-x:auto; scrollbar-width:thin; padding:4px; margin:-4px; }
          .hc-shell :is(.hc-action,.hc-pad button,.hc-controls .lens-btn,.preset-btn,.hc-dock button) {
            display:inline-flex; align-items:center; justify-content:center; gap:6px;
            min-width:44px; min-height:44px; padding:8px 12px; border-radius:12px;
            background:var(--hc-layer); color:var(--hc-ink); border:1px solid var(--hc-line);
            font:inherit; font-weight:550; cursor:pointer; --mdc-icon-size:21px;
            transition:background .15s ease,border-color .15s ease; }
          .hc-shell .hc-action:not(:has(span)),.hc-pad button,.hc-controls .lens-btn { padding:6px; }
          .hc-shell button:disabled { opacity:.48; cursor:default; }
          .hc-shell button:not(:disabled):hover { border-color:var(--hik-accent); }
          .hc-shell :is(.hc-action[aria-pressed="true"],.hc-action.hc-primary) {
            background:color-mix(in srgb,var(--hik-accent) 16%,var(--hc-bg)); border-color:var(--hik-accent); }
          .hc-shell .hc-action[aria-pressed="true"] ha-icon { color:var(--hik-accent); }
          .hc-shell .hik-video-block:not(.is-mini) { min-height:0; border-radius:14px; box-shadow:none; }
          .hc-shell .hik-video-block:has(.hik-grid-tile,.hc-zero) { min-height:0; aspect-ratio:auto; height:auto; background:var(--hc-layer); }
          .hc-shell .hik-grid-view { display:grid; position:relative; padding:10px; gap:8px;
            grid-template-columns:repeat(var(--grid-cols),minmax(0,1fr)); grid-template-rows:minmax(42px,auto); }
          .hc-shell .hc-grid-title { grid-column:1/-1; align-self:center; padding:0 52px 0 4px; font-weight:600; }
          .hc-shell .hik-grid-view .hik-grid-tile { aspect-ratio:16/9; width:100%; min-height:90px; border-radius:10px;
            position:relative; overflow:hidden; background:#111923; cursor:pointer; }
          .hc-shell .hik-grid-tile:hover { box-shadow:0 0 0 1px var(--hik-accent); }
          .hc-shell .hik-grid-media-host { pointer-events:none; }
          @container hik-card (max-width:710px) {
            .hc-shell .hik-grid-view { grid-template-columns:repeat(2,minmax(0,1fr)); }
          }
          @container hik-card (max-width:310px) {
            .hc-shell .hik-grid-view { grid-template-columns:minmax(0,1fr); }
          }
          .hc-shell .hc-zero { width:100%; padding:8px; position:relative; background:var(--hc-layer); color:var(--hc-ink); }
          .hc-shell .hc-grid-title { display:flex; gap:8px; align-items:center; flex-wrap:wrap; min-height:46px; }
          .hc-grid-title [role=status] { font-size:13px; color:var(--hc-muted); }
          .hc-grid-title [data-grid-switch] { margin-left:auto; font:inherit; font-size:13px; color:var(--hc-ink);
            border:1px solid var(--hc-line); background:var(--hc-bg); border-radius:10px; padding:8px; cursor:pointer; }
          .hc-zero-frame { position:relative; aspect-ratio:16/9; overflow:hidden; background:#080c11; border-radius:10px; }
          .hc-zero-cells { display:grid; position:absolute; inset:0; z-index:1; }
          .hc-shell .hc-zero-cells button { border:0; background:transparent; padding:0; color:white;
            min-height:0; cursor:pointer; position:relative; }
          .hc-zero-cells button span { position:absolute; top:4px; left:4px; background:rgba(0,0,0,.62);
            padding:2px 6px; font-weight:600; border-radius:5px; }
          .hc-zero-cells button:is(:hover,:focus-visible) { box-shadow:inset 0 0 0 3px var(--hik-accent); }
          .hc-shell :is(.hc-zero,.hik-grid-view) + .hc-media { top:7px; right:8px; bottom:auto; }
          .hc-shell .hik-video-block.is-mini { --primary-text-color:white; }
          .hc-shell .hik-video-accessory-wrap { position:relative; margin:0; }
          /* Debug dashboard. All breakpoints follow the panel width inside Lovelace. */
          .hd-panel {
            container:diagnostics / inline-size;
            --hd-tint:color-mix(in srgb,var(--hik-accent) 12%,var(--hc-bg));
            --hd-edge:color-mix(in srgb,var(--hik-accent) 65%,var(--hc-line));
            background:var(--hc-bg); color:var(--hc-ink); border:1px solid var(--hc-line); border-radius:16px;
            font-variant-numeric:tabular-nums; padding:clamp(10px,1.4cqi,20px);
          }
          .hd-panel :where(small,time,.hd-extra,.hd-count,.hd-origin,.hd-empty span,.hd-detail span) {
            font-size:13px; color:var(--hc-muted);
          }
          .hd-head,.hd-tools,.hd-filters [role=group],.hd-search,.hd-panel button,.hd-metric>span {
            display:flex; align-items:center; gap:8px; flex-wrap:wrap;
          }
          .hd-panel ha-icon { --mdc-icon-size:18px; flex:none; }
          .hd-head { margin-bottom:14px; }
          .hd-head>strong { font-size:18px; letter-spacing:-.3px; }
          .hd-head>ha-icon,.hd-empty>ha-icon { color:var(--hik-accent); --mdc-icon-size:23px; }
          .hd-status { font-size:13px; margin-left:auto; color:var(--hc-muted); }
          .hd-status::before { content:""; display:inline-block; width:7px; height:7px; border-radius:50%; background:currentColor; margin:0 7px 1px 0; }
          .hd-panel button {
            font:inherit; font-size:13px; font-weight:550; color:inherit; background:transparent; border:1px solid transparent;
            border-radius:9px; padding:6px 10px; min-height:40px; cursor:pointer; justify-content:center;
            white-space:normal; overflow-wrap:anywhere; gap:6px; max-width:100%;
          }
          .hd-panel button:disabled { opacity:.52; cursor:default; }
          .hd-panel button:not(:disabled):hover { background:var(--hc-layer); border-color:var(--hc-line); }
          .hd-panel button:is([aria-pressed=true],[aria-expanded=true]):not(.hd-event) { background:var(--hd-tint); border-color:var(--hd-edge); }
          .hd-stats { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:1px; border:1px solid var(--hc-line);
            border-radius:12px; background:var(--hc-line); overflow:hidden; }
          .hd-metric { background:color-mix(in srgb,var(--hik-accent) 4%,var(--hc-bg)); display:grid; align-content:start; gap:3px; padding:12px 15px; }
          .hd-metric>span { color:var(--hc-muted); font-size:12px; text-transform:uppercase; letter-spacing:.06em; font-weight:600; }
          .hd-metric strong { font-size:16px; margin-top:3px; }
          .hd-metric>span ha-icon { color:var(--hik-accent); }
          .hd-panel .hd-warn { color:var(--hc-warning); }
          .hd-panel .hd-error { color:var(--hc-red); }
          .hd-panel .hd-ok { color:var(--hc-ok); }
          .hd-panel .hd-metric small:is(.hd-ok,.hd-error,.hd-warn) { font-weight:600; }
          .hd-extra { margin:2px 0; }
          .hd-extra summary { cursor:pointer; padding:10px 2px; width:fit-content; }
          .hd-extra div { padding:0 2px 9px; }
          .hd-log { border:1px solid var(--hc-line); border-radius:12px; }
          .hd-tools { padding:12px; }
          .hd-tools strong { font-size:16px; }
          .hd-count { margin-right:auto; }
          .hd-search { flex:1 1 240px; max-width:520px; margin-left:12px; flex-wrap:nowrap; border-radius:10px;
            border:1px solid var(--hc-line); background:var(--hc-layer); padding:0 10px; color:var(--hc-muted); }
          .hd-search:focus-within { border-color:var(--hik-accent); box-shadow:0 0 0 2px var(--hd-edge); }
          .hc-shell .hd-search input { background:none; border:0; flex:1; color:var(--hc-ink); height:40px; padding:0; }
          .hc-shell .hd-search input:focus-visible { outline:none; }
          .hd-search input::placeholder { color:var(--hc-muted); opacity:1; }
          .hd-panel [data-debug-follow-toggle],.hd-panel [data-debug-global-action=categories] { border-color:var(--hc-line); }
          .hd-filters,.hd-categories { padding-top:0; gap:6px; }
          .hd-filters [role=group] { gap:4px; }
          .hd-tools button b { padding:1px 6px; background:color-mix(in srgb,var(--hc-ink) 8%,transparent); border-radius:6px; font-weight:600; }
          .hd-feed { max-height:min(52vh,490px); min-height:140px; overflow:auto; overflow-anchor:none; border-block:1px solid var(--hc-line); }
          .hd-empty { display:grid; justify-items:center; text-align:center; gap:6px; padding:25px 12px; background:var(--hc-layer); }
          .hd-empty strong { font-size:15px; }
          .hd-empty span { max-width:55ch; }
          .hd-item+.hd-item { border-top:1px solid var(--hc-line); }
          .hd-panel .hd-event { width:100%; min-height:48px; padding:10px 12px; display:grid; border-radius:0; text-align:left;
            grid-template-columns:72px 60px 90px minmax(0,1fr) 112px 20px; gap:10px; }
          .hd-panel .hd-event[aria-expanded=true] { background:var(--hd-tint); box-shadow:inset 3px 0 var(--hik-accent); }
          .hd-panel .hd-event:focus-visible { outline-offset:-3px; }
          .hd-level { font-size:11px; text-transform:uppercase; letter-spacing:.05em; }
          .hd-origin { text-align:right; }
          .hd-message { display:flex; gap:3px 12px; flex-wrap:wrap; }
          .hd-message span { font-weight:400; }
          .hd-detail { padding:0 12px 12px; }
          .hd-detail .hd-tools { padding:4px 0; }
          .hd-detail span { margin-right:auto; }
          .hd-detail pre { white-space:pre-wrap; overflow:auto; max-height:230px; margin:0; padding:12px; border-radius:8px; background:var(--hc-layer); font:12px/1.55 ui-monospace,monospace; }
          .hd-footer { padding:6px 8px; gap:4px; }
          .hd-footer [data-debug-global-action=clear] { margin-left:auto; }
          .hd-feed [data-debug-global-action=more] { margin:4px auto; }
          @container diagnostics (max-width:760px) {
            .hd-stats { grid-template-columns:repeat(2,minmax(0,1fr)); }
            .hd-panel .hd-event { grid-template-columns:auto auto 1fr auto 18px; gap:6px 9px; }
            .hd-message { grid-row:2; grid-column:1 / -1; }
            .hd-search { order:1; max-width:none; margin:0; flex-basis:100%; }
            .hd-footer { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); }
            .hd-footer [data-debug-global-action=clear] { margin:0; }
            .hd-tools button { min-height:44px; }
          }
          @container diagnostics (max-width:510px) {
            .hd-head { gap:4px 8px; margin-bottom:10px; }
            .hd-head button { margin-left:auto; }
            .hd-status { order:1; width:100%; }
            .hd-metric { padding:10px; }
            .hd-metric strong { font-size:14px; }
            .hd-metric small,.hd-metric>span { font-size:12px; letter-spacing:0; }
            .hd-tools,.hd-panel .hd-event { padding:8px; }
            .hd-tools button { padding:6px; }
            .hd-filters,.hd-categories { padding-top:0; }
            .hd-filters { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:4px; }
            .hd-filters [role=group] { display:contents; }
            .hd-filters [data-debug-global-action] { font-size:12px; padding:3px; }
            .hd-filters [data-debug-global-action=categories] ha-icon { display:none; }
            .hd-filtered [data-debug-global-action=categories],.hd-filters [data-debug-global-action=reset] { grid-column:1 / -1; }
            .hd-filters [role=group] button { gap:4px; font-size:12px; padding:3px; }
            .hd-panel .hd-event { grid-template-columns:auto auto 1fr 18px; }
            .hd-origin { grid-column:1 / -1; grid-row:3; text-align:left; }
            .hd-footer button { flex-wrap:nowrap; text-align:left; font-size:12px; justify-content:flex-start; }
          }
          .hc-shell .hik-video-block.is-mini:focus-within :is(.hik-video-media-overlay,.hik-video-ptz-overlay) { opacity:1; }
          /* The mini pad has an explicit switch. Invisible controls must never intercept taps. */
          .hc-shell .is-mini .hik-video-ptz-overlay[hidden] { display:none !important; }
          .hc-shell .is-mini .hik-video-ptz-overlay:not([hidden]),
          .hc-shell .is-mini .hik-video-media-overlay.has-ptz { opacity:1; transform:none; z-index:6; }
          .hc-shell .is-mini .hik-video-ptz-surface { inset:6px 10px 58px; --pad-size:clamp(34px,9cqw,44px); }
          .hc-shell .is-mini .hik-video-ptz-pad { top:50%; bottom:auto; transform:translateY(-50%);
            grid-template-columns:repeat(3,var(--pad-size)); gap:3px; }
          .hc-shell .is-mini .hik-video-zoom-rail { width:auto; padding:3px; gap:2px; border-radius:24px; }
          .hc-shell .is-mini .hik-video-zoom-track { height:12px; }
          .hc-shell .is-mini :is(.hik-video-ptz-btn,.hik-video-zoom-btn) {
            min-width:var(--pad-size); width:var(--pad-size); min-height:var(--pad-size); height:var(--pad-size);
            border-radius:50%; padding:0; background:rgba(10,16,23,.72); color:white; }
          .hc-shell .is-mini :is(.hik-video-ptz-btn,.hik-video-zoom-btn) ha-icon { --mdc-icon-size:21px; }
          .hc-shell .is-mini .hik-video-media-bottom.is-mini-actions {
            gap:4px; padding:3px; bottom:0; border-radius:24px; max-width:100%; background:rgba(10,16,23,.68); }
          .hc-shell .is-mini .hik-video-media-bottom.is-mini-actions .hik-video-media-btn {
            width:clamp(32px,9cqw,40px); height:clamp(32px,9cqw,40px); padding:0; border-radius:24px; }
          .hc-shell .is-mini .is-mini-actions #hik-mini-ptz {
            width:auto; min-width:52px; padding:0 10px; font-size:12px; font-family:inherit; font-weight:700;
            color:white; gap:4px; display:inline-flex; align-items:center; justify-content:center; }
          .hc-shell .is-mini #hik-mini-ptz[aria-expanded="true"] { background:#f1f6ff; color:#101c29; }
          .hc-shell .is-mini #hik-mini-ptz ha-icon { color:inherit; }
          .hc-mini-help { position:absolute; bottom:54px; inset-inline:0; background:rgba(10,16,23,.9); color:white;
            padding:8px 12px; border-radius:12px; font-size:13px; max-height:60%; overflow:auto; pointer-events:auto; }
          @container hik-card (max-width:340px) {
            .hc-shell .is-mini #hik-mini-ptz ha-icon { display:none; }
            .hc-shell .is-mini .is-mini-actions #hik-mini-ptz { min-width:42px; padding:0 6px; }
            .hc-shell .is-mini .hik-video-media-bottom.is-mini-actions { gap:2px; }
          }
          .hc-shell .hc-warning button { min-height:44px; }
          .hc-shell .hik-video-block { width:100%; }
          /* Keep the clock clear. Wrap Sentinel captions below the badge on narrow cards. */
          .hc-health-grid { display:grid; gap:8px; grid-template-columns:repeat(auto-fit,minmax(min(154px,100%),1fr)); }
          .hc-health-grid > div { display:grid; border-radius:12px; background:var(--hc-tint); padding:12px; gap:5px; }
          .hc-health-grid small { color:var(--hc-muted); }
          .hc-activity { list-style:none; padding:0; margin:8px 0; }
          .hc-activity li { padding:10px 0; border-top:1px solid var(--hc-line); }
          .hc-feed-status { position:absolute; z-index:4; top:10px; right:10px; max-width:calc(50% - 10px);
            display:flex; flex-flow:row-reverse wrap; align-items:flex-start; gap:6px; pointer-events:none; }
          .hc-feed-status .hc-sound { position:static; max-width:100%; }
          .hc-live-stats { position:absolute; right:10px; top:48px; max-width:calc(100% - 20px); z-index:4;
            padding:5px 9px; border-radius:10px; font:600 12px/1.35 system-ui; font-variant-numeric:tabular-nums;
            color:#e6fbff; background:rgba(7,17,26,.82); pointer-events:none; }
          .hc-live-stats[data-state="Stalled"] { color:#ffcb79; }
          .hc-magnify { position:absolute; z-index:6; left:50%; top:6px; transform:translateX(-50%);
            display:flex; align-items:center; gap:3px; padding:3px; border-radius:24px; background:rgba(8,16,24,.76); }
          .hc-shell .hc-magnify .hc-action { min-width:36px; min-height:36px; padding:5px; border-radius:20px; color:white;
            background:transparent; border:0; font-size:13px; }
          .hc-magnify #hc-zoom-reset { font-variant-numeric:tabular-nums; min-width:46px; }
          @media (hover:hover) {
            .hik-video-block:not(:hover):not(:focus-within) .hc-magnify:has(#hc-zoom-open) { opacity:0; }
          }
          #hikvision-video-host.hc-zooming { touch-action:none; cursor:grab; overflow:hidden; user-select:none; }
          #hikvision-video-host.hc-zooming:active { cursor:grabbing; }
          #hikvision-video-host.hc-zooming > * { pointer-events:none; transform:var(--hc-magnification); transform-origin:center; }
          .hc-compare { margin-top:12px; }
          .hc-compare-head,.hc-compare-row { display:grid; grid-template-columns:1.55fr 1.35fr .85fr 1.2fr .6fr .6fr;
            align-items:center; font-size:13px; gap:10px; padding:9px 0; border-bottom:1px solid var(--hc-line); }
          .hc-compare-row > * { min-width:0; overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
          .hc-compare-row small { display:none; }
          .hc-compare-head,.hc-compare-row small { color:var(--hc-muted); }
          .hc-shell .hc-compare-row button { white-space:normal; text-align:start; justify-content:start; }
          @container hik-card (max-width:800px) {
            .hc-compare-head { display:none; }
            .hc-compare-row { grid-template-columns:repeat(auto-fit,minmax(min(114px,100%),1fr)); }
            .hc-compare-row button { grid-column:1/-1; }
            .hc-compare-row small { display:block; margin-bottom:3px; }
            .hc-quality > .hc-row { flex-wrap:wrap; }
            .hc-shell .hc-quality .hc-pair { flex-wrap:wrap; }
          }
          .hc-feed,.hc-media { color:white; background:rgba(12,20,32,.8); border-radius:12px; }
          .hc-feed { font-weight:600; font-size:12px; padding:5px 10px; max-width:100%; text-wrap:balance; }
          .hc-feed::before { content:""; display:inline-block; border-radius:100%; width:8px; height:8px; margin-right:6px; background:#ffbf51; }
          .hc-feed.live::before { background:#4de0a4; }
          .hc-feed.recorded::before { background:#82bcff; }
          .hc-shell #hc-playback-empty { position:absolute; inset:0; background:#000; }
          .hc-play-status { padding:6px 12px; border-radius:16px; font-weight:650;
            background:color-mix(in srgb,var(--hik-accent) 13%,var(--hc-bg)); }
          .hc-seeking { position:absolute; z-index:5; top:50%; left:50%; transform:translate(-50%,-50%);
            border-radius:12px; background:rgba(8,16,24,.86); padding:12px 16px; color:white;
            font-weight:600; pointer-events:none; text-align:center; width:max-content; max-width:90%; }
          .hc-media { position:absolute; z-index:4; bottom:8px; right:8px; gap:2px; }
          .hc-shell .hc-media .hc-action { color:white; background:transparent; border-color:transparent; }
          .hc-shell .hc-media input { width:min(20cqw,100px); }
          .hc-shell .hc-media #hc-talk { touch-action:none; user-select:none; }
          .hc-shell :is(#hc-talk,#hik-mini-talk-toggle)[aria-pressed="true"], .hc-voice {
            color:white; background:#b32635; }
          .hc-voice { position:absolute; z-index:5; top:22%; right:8px; max-width:86%;
            padding:5px 10px; font-weight:600; border-radius:10px; pointer-events:none; }
          .hc-shell button.hc-voice { pointer-events:auto; font:inherit; border:0; cursor:pointer; }
          .hc-nav,.hc-fields,.hc-tools { display:grid; gap:8px; grid-auto-flow:column; grid-auto-columns:minmax(0,1fr); }
          .hc-shell .hc-nav .hc-action { min-height:48px; white-space:nowrap; }
          .hc-shell .hc-nav .hc-alarming ha-icon { color:var(--hc-red); }
          .hc-shell .hc-nav .hc-alarming { border-bottom:3px solid var(--hc-red); }
          .hc-shell .hc-notice { flex-wrap:nowrap; font-size:13px; }
          .hc-notice .hc-action { flex:none; }
          .hc-sheet,.hc-dock { border-radius:14px; background:var(--hc-tint); padding:var(--hc-pad);
            border:1px solid var(--hc-line); display:grid; grid-template-columns:minmax(0,1fr); gap:var(--hc-gap); }
          .hc-sheet strong { font-size:16px; }
          .hc-speaker-list { display:grid; gap:10px; grid-template-columns:repeat(auto-fit,minmax(min(100%,202px),1fr)); }
          .hc-output { display:grid; grid-template-columns:minmax(0,1fr); gap:6px; padding:12px;
            background:var(--hc-layer); border:1px solid var(--hc-line); border-radius:14px; align-content:start; }
          .hc-output:has([aria-pressed="true"]) { border-color:var(--hik-accent); }
          .hc-speakers label { display:grid; gap:7px; font-weight:550; }
          .hc-speakers :is(textarea,select,input[type="text"]) { background:var(--hc-layer); color:var(--hc-ink);
            width:100%; min-width:0; border:1px solid var(--hc-line); border-radius:10px; padding:12px;
            font:inherit; min-height:44px; resize:vertical; }
          .hc-shell .hc-speakers .hc-action { white-space:normal; overflow-wrap:anywhere; }
          .hc-speaker-save input,.hc-sp-saved button:first-child { flex:1 1 145px; }
          .hc-shell .hc-sp-saved button:first-child { justify-content:flex-start; text-align:left; padding:8px 12px; }
          .hc-output output { font-variant-numeric:tabular-nums; }
          .hc-speakers [role="status"]:empty { display:none; }
          .hc-control-body { display:flex; align-items:center; gap:18px; justify-content:space-evenly; }
          .hc-control-body.speed-left { flex-direction:row-reverse; }
          .hc-control-body.speed-above { flex-direction:column-reverse; }
          .hc-control-body.speed-below { flex-direction:column; }
          .hc-settings { flex:1; width:100%; max-width:440px; }
          .hc-pad-wrap { flex:none; gap:20px; justify-content:center; }
          .hc-pad,.hc-zoom { display:grid; grid-template-columns:repeat(3,46px); gap:4px; }
          .hc-shell .hc-pad button { height:46px; width:46px; padding:0; border-radius:50%; background:var(--hc-bg); }
          .hc-pad .hc-up { grid-column:2; }
          .hc-pad .hc-left { grid-column:1; }
          .hc-pad .hc-down { grid-column:2; }
          .hc-zoom { grid-template-columns:1fr; text-align:center; align-items:center; font-size:12px; }
          .hc-zoom span { padding-block:8px; }
          .hc-shell .hik-video-block:has(.hc-video-controls) { min-height:222px; }
          .hc-shell .hc-video-controls:not([hidden]) {
            --hc-key:clamp(34px,9cqw,46px); inset:36px 12px 58px; z-index:5;
            opacity:1; transform:none; display:flex; align-items:center; pointer-events:none; }
          .hc-shell .is-mini .hc-video-controls:not([hidden]) { top:8px; }
          .hc-shell .hc-video-controls .hc-pad-wrap { width:100%; justify-content:space-between; gap:4px; }
          .hc-shell .hc-video-controls .hc-pad { grid-template-columns:repeat(3,var(--hc-key)); gap:3px; }
          .hc-shell .hc-video-controls .hc-zoom { color:white; text-shadow:0 1px 4px black; }
          .hc-shell .hc-video-controls .hc-zoom span { padding-block:4px; }
          .hc-shell .hc-video-controls :is(.hc-pad,.hc-zoom) button {
            display:grid; place-items:center; width:var(--hc-key); height:var(--hc-key);
            min-width:0; min-height:0; padding:0; border-radius:50%; cursor:pointer; pointer-events:auto;
            touch-action:none; color:white; background:rgba(8,16,24,.75); border:1px solid #ffffff47; }
          .hc-shell .hc-video-controls button:not(:disabled):active { background:var(--hik-accent); }
          .hc-settings button,.hc-transport button { flex:1 0 auto; }
          .hc-range output { font-variant-numeric:tabular-nums; font-weight:650; }
          .hc-strip { position:relative; background:var(--hc-layer); height:68px; border-radius:8px; overflow:hidden; margin-top:8px; }
          .hc-strip i { position:absolute; top:28px; height:12px; background:#22aa84; min-width:1px; }
          .hc-strip button { position:absolute; transform:translateX(-50%); width:16px; height:26px; border:0; padding:0; background:none; cursor:pointer; }
          .hc-strip button.motion { top:1px; color:#37b7ff; }
          .hc-strip button.audio { bottom:1px; color:#ffae30; }
          .hc-strip button::before { content:""; display:block; margin:auto; width:6px; height:16px; background:currentColor; border-radius:6px; }
          .hc-strip button:focus-visible { z-index:2; outline:2px solid var(--hik-accent); }
          #hc-day-seek { width:100%; }
          .hc-sheet summary { cursor:pointer; padding:12px 0; min-height:44px; border-top:1px solid var(--hc-line); }
          .hc-tools,.hc-fields { grid-auto-flow:row; grid-template-columns:repeat(auto-fit,minmax(min(100%,154px),1fr)); }
          .hc-fields label { display:grid; gap:6px; font-size:13px; }
          .hc-play .hc-fields { grid-template-columns:minmax(212px,2fr) 1fr 1fr; }
          .hc-shell .hc-alert,.hc-warning { padding:10px; border-radius:10px; }
          .hc-shell .hc-alert,.hc-shell button.hc-alarming { color:var(--hc-red); background:color-mix(in srgb,var(--hc-red) 9%,var(--hc-bg)); }
          .hc-warning { color:var(--hc-warning); background:color-mix(in srgb,var(--hc-warning) 9%,var(--hc-bg)); }
          .hc-shell .hc-good,.hc-dock .is-clear { color:var(--hc-ok); }
          .hc-shell .hc-warn,.hc-dock .is-warn { color:var(--hc-warning); }
          .hc-shell .hik-grid-tile.focused { outline:3px solid var(--hik-accent); outline-offset:-3px; }
          .hc-shell .hik-grid-tile:focus-visible { outline:3px solid white; outline-offset:-4px; }
          .hc-shell .hik-empty { color:white; padding:12px; display:grid; place-content:center; justify-items:center; gap:8px; }
          .hc-loading { background:linear-gradient(110deg,#101925 35%,#22364c 50%,#101925 65%); background-size:250%; animation:hc-load 2s linear infinite; }
          @keyframes hc-load { to { background-position:-200% 0; } }
          .hc-shell .hik-capability-banner { position:static; margin:0; color:var(--hc-warning); pointer-events:auto; }
          .hc-dock :is(.hik-alarm-terminal-overlay,.hik-storage-terminal-overlay) { position:static; pointer-events:auto; }
          .hc-dock :is(.hik-alarm-terminal-shell,.hik-storage-terminal-shell) { display:block; height:auto; border:0; border-radius:0; background:none; box-shadow:none; }
          .hc-dock :is(.hik-alarm-terminal-head,.hik-storage-terminal-head) { flex-wrap:wrap; gap:8px; padding:0 0 10px; border:0; background:none; }
          .hc-dock :is(.hik-alarm-terminal-dot,.hik-storage-terminal-dot) { display:none; }
          .hc-dock :is(.hik-alarm-terminal-body,.hik-storage-terminal-body) { padding:0; overflow:visible; }
          .hc-dock :is(.hik-alarm-terminal-grid,.hik-storage-terminal-grid) { grid-template-columns:repeat(auto-fit,minmax(min(100%,270px),1fr)); gap:10px; }
          .hc-dock :is(.hik-alarm-terminal-card,.hik-storage-terminal-card,.hik-storage-terminal-disk) {
            background:var(--hc-bg); border-color:var(--hc-line); box-shadow:none; }
          .hc-dock :is([class*="-terminal-"],.hik-meta b,.hik-meta span,.hik-alarm-name,.hik-alarm-table,.hik-alarm-table th,.hik-alarm-name ha-icon) {
            font-family:inherit; color:var(--hc-ink); text-shadow:none; letter-spacing:normal; text-transform:none; }
          .hc-dock :is(.hik-alarm-terminal-heading,.hik-storage-terminal-heading) { font-size:16px; font-weight:650; }
          .hc-dock :is(.hik-alarm-terminal-kicker,.hik-storage-terminal-kicker) { font-size:14px; }
          .hc-dock :is(.hik-alarm-terminal-kicker,.hik-storage-terminal-kicker)::first-letter { text-transform:uppercase; }
          .hc-dock .hik-meta b { color:var(--hc-muted); font-size:12px; }
          .hc-dock .hik-meta span { font-size:14px; }
          .hc-dock .hc-fit-hint { margin-block:10px 16px; font-size:13px; }
          .hc-dock [data-stream-readings] span { font-variant-numeric:tabular-nums; font-weight:650; }
          .hc-dock :is(.hik-alarm-terminal-badge,.hik-storage-terminal-badge) { background:var(--hc-layer); border-color:var(--hc-line); font-size:12px; }
          .hc-dock .hik-alarm-value { background:var(--hc-layer); }
          .hc-dock .is-alert,.hc-dock .hik-alarm-value.warn { color:var(--hc-red); }
          .hc-dock .hik-alarm-value.good,.hc-dock .is-clear { color:var(--hc-ok); }
          .hc-dock .hik-alarm-value.neutral { color:var(--hc-muted); }
          .hc-dock .hik-audio-terminal-shell { width:100%; margin:0; }
          .hc-shell .hc-sentinel { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; overflow-wrap:anywhere;
            background:var(--hc-bg); margin-bottom:16px; }
          .hc-sentinel-title { font-size:18px; letter-spacing:-.3px; }
          .hc-shell .hc-sentinel-title ha-icon,.hc-shell .hc-heard ha-icon { color:var(--hik-accent); }
          .hc-shell .hc-sentinel .hc-secondary { color:var(--hc-muted); }
          .hc-shell .hc-sentinel .hc-good { color:var(--hc-ok); }
          .hc-shell .hc-sentinel .hc-warn { color:var(--hc-warning); }
          .hc-mics { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,162px),1fr)); gap:8px; }
          .hc-mic-picker { display:grid; grid-template-columns:minmax(0,1fr); gap:12px; padding:0; margin:0; border:0; }
          .hc-mic-picker legend { font-weight:650; padding:0 0 8px; }
          .hc-mic-picker label { display:flex; align-items:center; min-height:44px; gap:8px; cursor:pointer; }
          .hc-processing { display:flex; flex-wrap:wrap; gap:6px 18px; font-variant-numeric:tabular-nums; }
          .hc-processing b { color:var(--hc-ink); }
          .hc-mic-picker input[type=checkbox] { width:19px; height:19px; flex:none; }
          .hc-mic-choice { padding:10px; border:1px solid var(--hc-line); border-radius:12px; background:var(--hc-layer); }
          .hc-mic-choice:has(:checked) { background:var(--hc-tint); border-color:var(--hik-accent); }
          .hc-shell .hc-sentinel .hc-mic { display:grid; grid-template-columns:minmax(0,1fr); gap:10px;
            text-align:left; padding:12px; min-width:0; font-size:14px; align-content:space-between; color:var(--hc-ink); }
          .hc-shell .hc-mic[aria-pressed="true"] { border-color:var(--hik-accent); background:var(--hc-tint); }
          .hc-shell .hc-sentinel .hc-mic:disabled { opacity:1; border-style:dashed; }
          .hc-session,.hc-sound-history { padding:12px 14px; margin:10px 0; border:1px solid var(--hc-line); border-radius:14px; background:var(--hc-layer); }
          .hc-session .hc-secondary { margin-top:4px; }
          .hc-intercom { display:grid; gap:10px; }
          .hc-intercom strong { overflow-wrap:anywhere; }
          .hc-intercom .hc-row > .hc-secondary,.hc-talk-error > span { flex:1 1 200px; margin:0; }
          .hc-intercom .hc-pair { min-width:0; }
          .hc-talk-mode { display:flex; padding:3px; border-radius:14px; background:var(--hc-bg); }
          .hc-shell .hc-talk-mode .hc-action { min-width:64px; }
          .hc-shell .hc-talk-mode .hc-action[aria-pressed="false"] { background:transparent; border-color:transparent; }
          .hc-shell #hc-sentinel-talk { flex:0 1 164px; touch-action:none; user-select:none; }
          @container (max-width:460px) {
            .hc-shell #hc-sentinel-talk { flex:1 1 100%; }
          }
          .hc-shell .hc-session .hc-stop-session { color:var(--hc-red); border-color:currentColor; white-space:normal; }
          .hc-sound-counts { display:flex; gap:6px; flex-wrap:wrap; margin-top:8px; }
          .hc-sound-counts span { background:var(--hc-tint); border-radius:8px; padding:5px 9px; font-size:13px; }
          .hc-sound-counts b { margin-left:6px; }
          .hc-sounds { border:0; padding:0; min-width:0; }
          .hc-sounds legend { font-weight:700; }
          .hc-sounds input[type=search] { background:var(--hc-layer); color:inherit; border:1px solid var(--hc-line); border-radius:10px; min-height:44px; padding:8px; flex:1; min-width:0; }
          .hc-sound-list { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(160px,100%),1fr)); max-height:clamp(180px,38vh,440px); overflow:auto; gap:6px; margin:12px 0; }
          .hc-sound-list label:not([hidden]) { display:flex; align-items:center; gap:6px; cursor:pointer; }
          .hc-sound-list label[hidden] { display:none; }
          .hc-sound-list input { width:18px; height:18px; accent-color:var(--hik-accent); }
          .hc-sound-list span:first-letter,.hc-sound-counts span:first-letter { text-transform:uppercase; }
          .hc-shell .hc-sound-history .hc-motion-times button { flex-wrap:wrap; white-space:normal; height:auto; padding:8px; }
          .hc-sound-history .hc-motion-times button span { flex-basis:100%; font-size:12px; }
          .hc-mic-title { line-height:1.45; }
          .hc-mic-title b { font-size:12px; color:var(--hc-muted); font-variant-numeric:tabular-nums; margin-right:4px; }
          .hc-mic-readout { display:flex; justify-content:space-between; align-items:center; gap:4px; font-size:12px; font-weight:500; }
          .hc-mic-readout strong { font-size:13px; font-variant-numeric:tabular-nums; }
          .hc-meter { display:block; position:relative; height:12px; border-radius:3px; background:var(--hc-line); }
          .hc-meter::before { content:""; position:absolute; inset:0; border-radius:inherit;
            background:linear-gradient(90deg,var(--hik-accent),var(--hc-ok) 55%,var(--hc-warning) 84%,var(--hc-red));
            clip-path:inset(0 calc(100% - var(--level)) 0 0); mask:repeating-linear-gradient(to right,#000 0 5px,transparent 5px 7px); }
          .hc-meter i { position:absolute; top:-2px; bottom:-2px; width:2px; margin-left:-1px; border-radius:1px; background:var(--hc-ink); }
          .hc-heard { border-top:1px solid var(--hc-line); padding-top:12px; }
          .hc-audio-selected { margin:0 0 10px; font-size:15px; }
          .hc-sound { position:absolute; top:10px; right:10px; z-index:5; pointer-events:none; display:flex;
            align-items:center; gap:7px; border-radius:18px; padding:6px 11px; color:#fff; background:rgba(8,17,26,.88);
            border:1px solid #ffffff38; box-shadow:0 2px 10px #0003; font-size:13px; max-width:calc(100% - 85px); }
          .hc-sound ha-icon { color:#69e3bb; --mdc-icon-size:19px; }
          .hc-sound span { color:#baffea; font-variant-numeric:tabular-nums; }
          .hc-shell .is-mini .hc-sound { right:50%; transform:translateX(50%); top:6px; width:max-content; max-width:94%; }
          .hik-grid-tile .hc-sound { top:4px; right:4px; max-width:calc(100% - 8px); padding:3px 6px; font-size:11px; }
          .hik-grid-tile .hc-sound :is(ha-icon,span) { display:none; }
          @container hik-card (max-width:740px) {
            .hc-mics { grid-template-columns:repeat(2,minmax(0,1fr)); }
            .hc-shell .hc-nav .hc-action { flex-direction:column; gap:4px; padding:7px 2px; font-size:12px; }
          }
          @container hik-card (max-width:398px) {
            .hc-mics { grid-template-columns:1fr; }
            .hc-shell .hc-nav:has(#hc-audio) { grid-auto-flow:row; grid-template-columns:repeat(3,minmax(0,1fr)); }
          }
          .hc-dock .hik-storage-terminal-actions,.hc-dock .hik-alarm-terminal-actions { flex-wrap:wrap; }
          .hc-shell .hc-dock .hik-video-media-btn { box-shadow:none; }
          .hc-dock .hik-meta { grid-template-columns:repeat(auto-fit,minmax(min(100%,108px),1fr)); }
          .hc-dock .hik-meta b { opacity:1; }
          .hc-confidence { display:grid; gap:4px; margin-top:12px; }
          .hc-confidence meter { width:100%; height:18px; }
          .hc-dock .hik-audio-meter-shell { height:14px; }
          .hc-dock .hik-audio-terminal-card:hover { transform:none; box-shadow:none; }
          .hc-dock .hik-storage-terminal-bar { background:var(--hc-layer); border:0; }
          .hc-dock .hik-storage-terminal-bar > span { background:var(--hik-accent); }
          @container hik-card (max-width:610px) {
            .hc-control-body { flex-direction:column; gap:12px; }
            .hc-control-body.speed-left { flex-direction:column-reverse; }
            .hc-tools { grid-template-columns:repeat(2,minmax(0,1fr)); }
            .hc-shell .hc-tools .hc-action { padding:8px 4px; font-size:13px; }
            .hc-play .hc-fields { grid-template-columns:1fr 1fr; }
            .hc-play .hc-fields label:first-child { grid-column:1/-1; }
          }
          @container hik-card (max-width:300px) {
            .hc-shell .hc-nav { grid-auto-flow:row; grid-template-columns:1fr 1fr; }
            .hc-shell .hc-notice { flex-wrap:wrap; }
          }
          @container hik-card (max-width:380px) {
            .hc-shell { padding:8px; }
            .hc-nav { gap:4px; }
            .hc-shell .hc-sheet,.hc-shell .hc-dock { padding:8px; }
            .hc-shell .hc-action { font-size:12px; }
          }
          .hc-shell .hc-header { gap:8px 12px; }
          .hc-title { display:flex; align-items:center; gap:8px; }
          .hc-heading strong { line-height:1.25; }
          .hc-state { display:inline-flex; align-items:center; gap:5px; padding:3px 8px; font-weight:600;
            border-radius:20px; background:color-mix(in srgb,currentColor 10%,transparent); font-size:12px; white-space:nowrap; flex:none; }
          .hc-state::before { content:""; width:6px; height:6px; background:currentColor; border-radius:50%; }
          .hc-meta { display:flex; flex-wrap:wrap; align-items:center; margin-top:4px; gap:3px 0; }
          .hc-meta span+span::before { content:"·"; margin:0 6px; }
          .hc-shell .hc-view-switch { gap:0; background:var(--hc-layer); border-radius:14px; flex-wrap:nowrap; }
          .hc-shell .hc-view-switch button:not([aria-pressed="true"]) { background:transparent; border-color:transparent; }
          .hc-switch { display:grid; align-items:center; grid-template-columns:auto minmax(0,1fr); gap:10px; }
          .hc-picker [hidden], .hc-transport [hidden] { display:none !important; }
          .hc-shell .hc-browse { font-size:13px; padding-inline:10px; }
          .hc-shell .hc-browse[aria-expanded="true"] { border-color:var(--hik-accent); background:var(--hc-tint); }
          .hc-shell .hc-missing { display:flex; align-items:center; gap:4px; width:fit-content; min-height:44px; font:inherit;
            color:var(--hc-warning); background:none; border:none; cursor:pointer; --mdc-icon-size:18px; }
          .hc-shell .hc-cameras .hc-action { white-space:nowrap; max-width:min(100%,230px); flex:none; padding:6px 12px 6px 7px; font-size:13px; }
          .hc-number { display:inline-grid; place-items:center; min-width:28px; min-height:28px; padding:0 4px;
            border-radius:8px; font-size:12px; font-weight:700; font-variant-numeric:tabular-nums; flex:none;
            background:color-mix(in srgb,var(--hc-ink) 8%,transparent); color:var(--hc-muted); }
          .hc-picker [aria-pressed="true"] .hc-number { background:var(--hc-ink); color:var(--hc-bg); }
          .hc-cam-label,.hc-cam-label small { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
          .hc-cam-label small { display:block; font-weight:400; color:var(--hc-muted); }
          .hc-shell .hc-picker .hc-motion-icon { --mdc-icon-size:18px; color:var(--hc-warning); flex:none; }
          .hc-directory { display:grid; gap:10px; margin-top:10px; padding:12px; border-radius:16px;
            border:1px solid var(--hc-line); background:var(--hc-layer); }
          .hc-find { display:flex; align-items:center; gap:8px; flex:1; min-height:44px; padding:0 10px; background:var(--hc-bg);
            border:1px solid var(--hc-line); border-radius:12px; color:var(--hc-muted); --mdc-icon-size:20px; }
          .hc-find:focus-within { border-color:var(--hik-accent); }
          .hc-find input[type="search"] { width:100%; padding:6px 0; background:none; color:var(--hc-ink); outline:none; border:0; font-size:16px; }
          .hc-options { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));
            gap:6px; max-height:234px; overflow:auto; overscroll-behavior:contain; scrollbar-width:thin; }
          .hc-options:has(.hc-option:not([hidden])) { padding:4px; margin:-4px; }
          .hc-shell .hc-option { background:var(--hc-bg); text-align:start; justify-content:flex-start; gap:8px; padding:8px; min-height:50px; }
          .hc-shell .hc-option:disabled { opacity:1; color:var(--hc-muted); background:transparent; border-style:dashed; }
          .hc-option-state { display:flex; align-items:center; gap:4px; margin-inline-start:auto; color:var(--hc-muted); font-size:12px; flex:none; }
          .hc-option:disabled .hc-option-state { color:var(--hc-warning); }
          .hc-shell .hc-recent { display:flex; gap:6px; flex-wrap:wrap; }
          .hc-shell .hc-recent button { flex:1 0 auto; font-size:13px; min-height:44px; padding:6px 8px; }
          .hc-shell .hik-grid-tile .hc-tile-label { position:absolute; inset:auto 0 0; display:flex; align-items:center;
            padding:18px 8px 6px; gap:6px; color:white; font-size:12px; background:linear-gradient(transparent,rgba(0,0,0,.84)); pointer-events:none; }
          .hc-grid-recorded { position:absolute; z-index:2; top:4px; right:4px; padding:3px 5px;
            background:#853011; color:white; font-size:clamp(10px,1vw,13px); font-weight:700; border-radius:5px; pointer-events:none; }
          .hc-tile-label strong { font-variant-numeric:tabular-nums; flex:none; }
          .hc-tile-label ha-icon { color:#ffcc72; --mdc-icon-size:17px; flex:none; }
          .hc-tile-label span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
          @container hik-card (max-width:460px) {
            .hc-shell .hc-header { flex-wrap:nowrap; flex-direction:row; align-items:center; }
            .hc-header .hc-heading { flex:1; }
            .hc-title { flex-wrap:wrap; gap:4px 6px; }
            .hc-heading strong { font-size:17px; }
            .hc-meta { font-size:12px; }
            .hc-shell .hc-view-switch { flex:none; }
            .hc-directory { padding:8px; }
            .hc-shell .hc-browse { padding-inline:8px; }
          }
          @container hik-card (max-width:335px) {
            .hc-shell .hc-header { flex-direction:column; align-items:stretch; }
            .hc-view-switch button { flex:1; }
          }
          @media (prefers-reduced-motion:reduce) {
            .hc-card *, .hc-card *::before, .hc-card *::after { animation:none !important; transition:none !important; scroll-behavior:auto !important; }
          }
        </style>`;
    const soundCaption = online && !this._gridMode && !emptyPlayback && !playbackActive && !playbackState.requestBusy
      ? this._audioReading(this._soundCaption(cam)) : "";
    const content = `
        <div class="hik-wrap hc-shell ${isMiniMode ? "is-mini" : ""}">
          ${this._positionUnknown.has(this._selectedKey) ? `
            <div role="alert" class="hc-warning">The home reference is uncertain. Verify the camera position before setting a new home.
              <button type="button" id="hik-confirm-home" class="hik-btn" ${!online || playbackActive || this._returningHome || this._pendingMoves.has(this._selectedKey) ? "disabled" : ""}>Set Home</button>
            </div>` : ""}
          ${!isMiniMode && (showTitleBar || showStatusPillsRow || cameras.length > 1) ? `
            <header class="hc-row hc-header">
              <div class="hc-heading">
                ${showTitleBar && customTitle ? `<div class="hc-secondary">${this.escapeHtml(customTitle)}</div>` : ""}
                <div class="hc-title">
                  ${showTitleBar ? `<strong>${this.escapeHtml(cameraName)}</strong>` : ""}
                  ${showStatusPillsRow ? `<span class="hc-state ${online ? "hc-good" : "hc-warn"}">${connectionLabel}</span>` : ""}
                </div>
                ${showStatusPillsRow ? `<div class="hc-secondary hc-meta">
                  <span>CH ${this.escapeHtml(cameraInfoChannel.padStart(2,"0"))}</span>
                  ${recorder ? `<span>${this.escapeHtml(recorder)}</span>` : ""}
                  <span>${this.escapeHtml(videoMethod)}</span><span>${this._hdEntity ? "Fullscreen HD" : this.escapeHtml(streamProfileLabel)}</span>
                </div>` : ""}
              </div>
              ${cameras.length > 1 ? `<div class="hc-pair hc-view-switch">
                ${action("hik-overlay-cycle-prev","chevron-left","Previous camera",{iconOnly:true})}
                ${action("hik-overlay-grid-toggle","view-grid-outline",this._gridMode ? "Return to single camera" : "Grid view",{iconOnly:true,active:this._gridMode})}
                ${action("hik-overlay-cycle-next","chevron-right","Next camera",{iconOnly:true})}
              </div>` : ""}
            </header>` : ""}
          ${showCameraChips ? this._renderCameraPicker(cameras, this._unavailableCameras()) : ""}
                <div class="hik-video-block ${playbackActive || emptyPlayback ? "is-playback" : "is-live"} ${isMiniMode ? "is-mini" : ""}"${miniVideoBlockAttrs}>
                  ${this._gridMode ? this._renderGridView() : emptyPlayback
                    ? '<div id="hc-playback-empty" aria-hidden="true"></div>'
                    : '<div id="hikvision-video-host"></div>'}
                  ${qualityOverlay ? '<span class="hc-live-stats" data-quality-overlay>Connecting</span>' : ""}
                  ${canZoom ? this._renderDigitalZoom() : ""}
                  ${voiceNotice && talkAvailable ? (talkActive
                    ? `<span class="hc-voice" role="status">${this.escapeHtml(voiceNotice)}</span>`
                    : `<button type="button" id="hc-dismiss-voice" class="hc-voice" title="Dismiss Talk message">${this.escapeHtml(voiceNotice)} ×</button>`) : ""}
                  ${controls && !this._zoom ? controls.pad : ""}
                  ${isMiniMode ? `
                  ${soundCaption}
                  <div class="hik-video-media-overlay${miniPtz ? " has-ptz" : ""}">
                    ${miniPtz && !ptz ? `<div class="hc-mini-help" role="status" hidden>PTZ unavailable. ${this.escapeHtml(ptzUnsupportedReason || "The bridge has not confirmed PTZ support for this channel.")}</div>` : ""}
                    ${showMiniActionBar ? `
                      <div class="hik-video-media-bottom is-mini-actions" role="toolbar" aria-label="Mini video actions">
                        ${miniPtz ? `<button type="button" id="hik-mini-ptz" class="hik-video-media-btn"
                          aria-label="${ptz ? "PTZ controls" : "Why PTZ is unavailable"}" aria-expanded="${miniPtzOpen}">
                          <ha-icon icon="mdi:${ptz ? "axis-arrow" : "information-outline"}"></ha-icon>PTZ</button>` : ""}
                        <button type="button" class="hik-video-media-btn ${this._speakerEnabled ? "is-enabled" : ""}" id="hik-mini-speaker-toggle" title="${this._speakerEnabled ? "Mute speaker" : "Enable speaker"}" aria-label="${this._speakerEnabled ? "Mute speaker" : "Enable speaker"}" aria-pressed="${this._speakerEnabled ? "true" : "false"}">
                          <ha-icon icon="${this._speakerEnabled ? "mdi:volume-high" : "mdi:volume-off"}"></ha-icon>
                        </button>
                        ${miniMicAvailable ? `
                          <button type="button" class="hik-video-media-btn ${talkActive ? "is-talking live" : ""}" id="hik-mini-talk-toggle" title="${talkMode === "toggle" ? (talkActive ? "End talk" : "Start talk") : "Hold to talk"}" aria-label="${talkMode === "toggle" ? (talkActive ? "End talk" : "Start talk") : "Hold to talk"}" aria-pressed="${talkActive ? "true" : "false"}">
                            <ha-icon icon="mdi:microphone"></ha-icon>
                          </button>
                        ` : ""}
                        <button type="button" class="hik-video-media-btn" id="hik-mini-fullscreen" title="Fullscreen" aria-label="Fullscreen">
                          <ha-icon icon="mdi:fullscreen"></ha-icon>
                        </button>
                        <button type="button" class="hik-video-media-btn" id="hik-mini-snapshot" title="Take snapshot" aria-label="Take snapshot">
                          <ha-icon icon="mdi:camera-outline"></ha-icon>
                        </button>
                      </div>
                    ` : ""}
                  </div>` : `
                  ${!this._gridMode && !emptyPlayback ? `
                    <div class="hc-feed-status">
                      <div class="hc-feed ${playbackActive ? "recorded" : online ? "live" : "offline"}">
                        ${playbackActive ? `${this._recordingStatus(playbackState,true)} · Start ${this.escapeHtml(this._playbackTickerText().replace("T"," ") || "unknown")}` :
                          !online ? connectionLabel : streamMode === "snapshot" ? "Snapshot" : "Live"}
                      </div>
                      ${soundCaption}
                    </div>` : ""}
                  ${!this._gridMode && (playbackState.requestBusy || playbackState.seekToken?.settled) ? `
                    <div class="hc-seeking" role="status">${this._recordingStatus(playbackState,playbackActive)}
                      ${playbackState.pendingTime ? `<br>${this.escapeHtml(playbackState.pendingTime.replace("T"," "))}` : ""}</div>` : ""}
                  ${emptyPlayback ? "" : `<div class="hc-media">
                    ${!this._gridMode ? `
                      ${action("hik-speaker-toggle-overlay",this._speakerEnabled ? "volume-high" : "volume-off",this._speakerEnabled ? "Mute" : "Unmute",{iconOnly:true,active:this._speakerEnabled})}
                      ${this._speakerEnabled ? `<input type="range" aria-label="Volume" id="hik-volume-overlay" min="0" max="100" value="${Math.round(this._volume)}">` : ""}
                      ${talkAvailable && !playbackActive ? action("hc-talk","microphone",talkLabel,{iconOnly:true,active:talkActive}) : ""}
                      ${!playbackActive ? action("hc-snapshot","camera-outline","Take snapshot",{iconOnly:true}) : ""}
                    ` : ""}
                    ${action("hik-overlay-fullscreen","fullscreen","Toggle fullscreen",{iconOnly:true})}
                  </div>`}`}
            </div>
          ${!isMiniMode ? `
            <div class="hc-nav" role="group" aria-label="Camera tools">
              ${allowControls ? action("hc-controls","axis-arrow","PTZ",{active:pane==="ptz",disabled:playbackActive}) : ""}
              ${playbackPanelSupported ? action("hik-overlay-playback-toggle","play-circle-outline","Playback",{active:pane==="playback"}) : ""}
              ${alarmEnabled ? action("hik-overlay-alarm-toggle","bell-outline","Alarms",{active:pane==="alarm",style:alarms.activeCount ? "hc-alarming" : ""}) : ""}
              ${this.config.show_audio_sentinel !== false ? action("hc-audio","waveform","Sentinel",{active:pane==="audio_console"}) : ""}
              ${action("hc-more","dots-horizontal","More",{active:!!this._debugOverlayOpen || (!!this._videoAccessoryPanel && pane!=="alarm" && (pane!=="audio_console" || this.config.show_audio_sentinel === false))})}
            </div>
            ${!this._gridMode && (online===false || (this._liveHealth?.status==="Stalled" && this._liveHealth.signature===this._videoSignature && !playbackActive)) ? `<div class="hc-row hc-warning" role="status">${online===false ? "Camera offline" : this._liveHealth.retries>=3 ? "Live video stalled after three retries" : "Live video stalled · reconnecting"}
              <button type="button" class="hc-action" data-video-retry>Retry</button></div>` : ""}
            ${alarmEnabled && pane !== "alarm" && this._motionSummary(refs)?.more_than_usual ?
              `<div class="hc-row hc-warning" role="status">More motion than usual · ${this.escapeHtml(cameraName)}
                ${action("hc-motion-details","calendar-clock","Review")}</div>` : ""}
            ${showStatusPillsRow && pane !== "alarm" && (alarms.activeCount || alarms.partial) ? `
              <div role="status" class="hc-row hc-notice ${alarms.activeCount ? "hc-alert" : "hc-secondary"}">
                <span>${alarms.activeCount ? `${this.escapeHtml(this._activeAlarmNames(alarms))} · ` : ""}${this.escapeHtml(alarms.summary)}</span>
                ${alarmEnabled ? action("hc-details","chevron-right","Details") : ""}
              </div>` : ""}
            ${this.renderCapabilityBanner(camAttrs, storage, dvr)}
            ${pane === "more" && !playbackPanelSupported && this.config.show_playback_panel !== false ?
              `<div class="hc-secondary">Playback unavailable · ${this.escapeHtml(playbackCapability.reason)}</div>` : ""}
            ${pane === "ptz" && controls ? controls.settings : ""}
            ${pane === "playback" ? this._renderRecording(camAttrs,playbackState,playbackPresets,playbackActive) : ""}
            ${pane === "more" ? this._renderMore(versionInfo,dvr,storagePanelSupported,streamMode,streamProfile,playbackActive) : ""}
            ${pane === "health" ? this._renderHealth(versionInfo,refs,globalRefs) : ""}
            ${pane === "quality" && this.config.show_stream_info !== false ? this._renderQuality() : ""}
            ${pane === "speakers" ? this._renderSpeakers() : ""}
            ${pane === "events" ? this._renderEvents() : ""}
            ${this._videoAccessoryPanel && pane !== "more" ? `<section class="hc-dock">
              ${pane === "alarm" ? this.renderAlarmOverlay(globalRefs, dvr, refs, storageSummary, playbackPanelSupported && online !== false && !playbackState.requestBusy && !camAttrs.identity_uncertain) : ""}
              ${storageOverlayContent}${audioConsoleOverlayContent}${streamModeOverlayContent}
              ${streamInfoOverlayContent}${cameraInfoOverlayContent}
            </section>` : ""}
            ${this._renderVideoAccessoryPanel(videoAccessoryPanelContent)}
          ` : ""}
              ${showMiniCameraPills ? `
                <div class="hik-mini-camera-pill-row" role="tablist" aria-label="Mini camera selector">
                  ${cameras.map((cameraItem, index) => {
                    const motionActive = this._cameraHasMotion(cameraItem);
                    const onlineId = this.findEntityForChannel(cameraItem.channel, "online", cameraItem);
                    const onlineActive = onlineId ? this.alarmOn(onlineId) : this.getEntity(cameraItem.camera_entity)?.attributes?.online === true;
                    const label = this.escapeHtml(cameraItem.name || `Camera ${cameraItem.channel}`);
                    return `
                      <button
                        type="button"
                        class="hik-mini-camera-pill ${index === this.selected ? "active" : ""} ${motionActive ? "is-motion" : ""}"
                        data-cam="${index}"
                        role="tab"
                        aria-selected="${index === this.selected ? "true" : "false"}"
                        aria-pressed="${index === this.selected ? "true" : "false"}"
                        title="${label}"
                      >
                        <span class="hik-mini-camera-pill-dot ${onlineActive ? "is-online" : ""} ${motionActive ? "is-motion" : ""}" aria-hidden="true"></span>
                        <span class="hik-mini-camera-pill-label">${this.escapeHtml(String(cameraItem.channel).padStart(2,"0"))} · ${label}</span>
                      </button>
                    `;
                  }).join("")}
                </div>
              ` : ""}
        </div>
      </ha-card>
    `;

    // HA also publishes changes unrelated to this card. Leave focused controls,
    // scroll anchors and in-progress gestures untouched when the view is equal.
    const viewKey = JSON.stringify([this._selectedKey, cameras.map(c => c.camera_entity), pane, ptz]);
    const unchanged = fromHass && this._renderedView?.key === viewKey &&
      this._renderedView.opening === opening && this._renderedView.content === content;
    const readings = this._renderPass.readings;
    if (!unchanged) {
      this._captureDebugViewState();
      this._updateView(opening, stylesheet, content);
      this._renderedView = { key: viewKey, opening, content };
      this._makePanelsExpandable();
    }
    if (readings?.length) {
      const view = this._renderedView;
      view.slots ??= this.querySelectorAll("[data-audio-reading]");
      for (const slot of view.slots) {
        const i = slot.dataset.audioReading;
        if (view.readings?.[i] !== readings[i]) this._updateReading(slot, readings[i]);
      }
      view.readings = readings;
    }
    if (emptyPlayback) {
      // Invalidate pending player creation as well as disconnecting an existing live stream.
      if (this._videoCard || this._videoMount || this._videoSignature) this._cleanupVideoCard();
      this._videoSignature = null;
    } else {
      this.renderVideo(this._hdEntity || refs.camera, streamMode, playbackActive, playbackIndicator.paused,
        camAttrs.playback_requested_time, !!(playbackState.seekToken || playbackState.requestBusy));
      if (!unchanged) this._syncMediaAudio();
    }
    this._watchRecording(playbackState, playbackActive);
    if (qualityOverlay || ((streamInfoOverlayContent || streamModeOverlayContent) && !isMiniMode && !emptyPlayback)) this._watchStreamReadings();
    else if (this._streamReadings) this._stopStreamReadings();
    this._syncMiniCameraCycle({ playbackActive });
    if (unchanged) {
      if (this._gridMode) this._gridVideoCards.forEach(card => { card.hass = this._hass; });
      if (this._gridMode && this._zeroPlayer?.card) this._zeroPlayer.card.hass = this._hass;
      return;
    }
    this._bindMiniOverlayInteractions();
    this._bindDigitalZoom(canZoom);

    const messageList = this.querySelector(".hc-message-list");
    if (messageList && messageOffset) messageList.scrollTop = messageOffset;
    this._bindCameraPicker(listOffset);
    const strip = this.querySelector(".hc-cameras");
    if (strip) {
      strip.scrollLeft = chipOffset;
      const chip = strip.querySelector('[aria-pressed="true"]');
      if (chip && this._lastStripKey !== this._selectedKey) {
        this._lastStripKey = this._selectedKey;
        const delta = chip.getBoundingClientRect().left - strip.getBoundingClientRect().left;
        if (delta < 0 || delta + chip.offsetWidth > strip.clientWidth) strip.scrollLeft += delta;
      }
    }
    const shell = this.querySelector(".hc-shell");
    if (shell) shell.onclick = ev => {
      if (ev.target.closest?.("[data-video-retry]")) {
        this._liveHealth = null;
        this._videoSignature = null;
        this.render();
      }
    };
    this.querySelector("#hc-snapshot")?.addEventListener("click", () => this._takeSnapshot());
    this.querySelector("#hc-details")?.addEventListener("click", () => this._toggleVideoAccessoryPanel("alarm"));
    this.querySelector("#hc-more")?.addEventListener("click", () => this._toggleVideoAccessoryPanel("more"));
    this._bindHealth(versionInfo,refs,globalRefs);
    this._bindQuality();
    this._bindSpeakers();
    this._bindEvents();
    this._bindStrip();
    this.querySelector("#hc-audio")?.addEventListener("click", () => this._toggleVideoAccessoryPanel("audio_console"));
    this.querySelector(".hc-advanced")?.addEventListener("toggle", e => { this._lensOpen = e.target.open; });
    this.querySelector(".hc-diagnostics")?.addEventListener("toggle", e => { this._diagnosticsOpen = e.target.open; });
    if (shell) shell.onkeydown = ev => {
      if (ev.key==="Escape" && this._zoom) { this._zoom=null; this.render(); return; }
      if (ev.key !== "Escape" || !pane || isMiniMode) return;
      this._controlsVisible = false;
      this._playbackOverlayVisible = false;
      this._toggleVideoAccessoryPanel("");
      this.querySelector(pane === "ptz" ? "#hc-controls" : pane === "playback" ? "#hik-overlay-playback-toggle" :
        pane === "alarm" ? "#hik-overlay-alarm-toggle" : pane === "audio_console" && this.config.show_audio_sentinel !== false ? "#hc-audio" : "#hc-more")?.focus({preventScroll:true});
    };
    this.querySelectorAll("[data-cam]").forEach((btn) => {
      const handler = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const inList = !!btn.closest(".hc-directory");
        if (this._pickerOpen) this.querySelector("#hc-close-list")?.click();
        this._selectKnownCamera(cameras[Number(btn.dataset.cam)]);
        if (inList) this.querySelector("#hc-browse")?.focus({preventScroll:true});
      };
      btn.addEventListener("click", handler);
    });
    const debugOverlayToggle = this.querySelector("#hik-overlay-debug-toggle");
    if (debugOverlayToggle) {
      debugOverlayToggle.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._toggleVideoAccessoryPanel("debug");
      });
    }
    const audioConsoleOverlayToggle = this.querySelector("#hik-overlay-audio-console-toggle");
    if (audioConsoleOverlayToggle) {
      audioConsoleOverlayToggle.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._toggleVideoAccessoryPanel("audio_console");
      });
    }
    const streamInfoOverlayToggle = this.querySelector("#hik-overlay-stream-info-toggle");
    if (streamInfoOverlayToggle) {
      streamInfoOverlayToggle.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._toggleVideoAccessoryPanel("stream_info");
      });
    }
    const streamModeOverlayToggle = this.querySelector("#hik-overlay-stream-mode-toggle");
    if (streamModeOverlayToggle) {
      streamModeOverlayToggle.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._toggleVideoAccessoryPanel("stream_mode");
      });
    }

    const cameraInfoOverlayToggle = this.querySelector("#hik-overlay-camera-info-toggle");
    if (cameraInfoOverlayToggle) {
      cameraInfoOverlayToggle.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._toggleVideoAccessoryPanel("camera_info");
      });
    }

    const storageOverlayToggle = this.querySelector("#hik-overlay-storage-toggle");
    if (storageOverlayToggle) {
      storageOverlayToggle.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._toggleVideoAccessoryPanel("storage");
      });
    }

    this.querySelector("#hc-motion-details")?.addEventListener("click", () => this._toggleVideoAccessoryPanel("alarm"));
    const historySection = this.querySelector("section.hc-motion");
    const soundHistory = historySection?.dataset?.history === "sound";
    const historySlot = soundHistory ? "_soundPage" : "_motionPage";
    const motionPage = this[historySlot];
    historySection?.addEventListener("click", ev => {
      const btn = ev.target.closest("button");
      if (!btn || btn.disabled) return;
      const data = btn.dataset;
      if (data.motionCamera != null) this._selectKnownCamera(cameras[Number(data.motionCamera)],"motion_history");
      else if (data.motionDate) this._loadMotionDay(cam, data.motionDate, 0, soundHistory);
      else if (data.motionOffset != null && motionPage) this._loadMotionDay(cam, motionPage.day, Number(data.motionOffset), soundHistory);
      else if (data.motionClose != null) { this[historySlot] = null; this.render(); }
      else if (data.motionPlay != null && playbackPanelSupported) this._playMotion(cam, motionPage, Number(data.motionPlay));
    });
    const alarmOverlayToggle = this.querySelector("#hik-overlay-alarm-toggle");
    if (alarmOverlayToggle) {
      alarmOverlayToggle.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._toggleVideoAccessoryPanel("alarm");
      });
    }
    this.querySelector("#hik-alarm-overlay-close")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this._videoAccessoryPanel === "alarm") {
        this._toggleVideoAccessoryPanel("alarm");
      }
    });

    this.querySelector("#hik-storage-overlay-close")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this._videoAccessoryPanel === "storage") {
        this._toggleVideoAccessoryPanel("storage");
      }
    });

    this.querySelector("#hik-stream-mode-overlay-close")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this._videoAccessoryPanel === "stream_mode") {
        this._toggleVideoAccessoryPanel("stream_mode");
      }
    });

    this.querySelector("#hik-audio-console-overlay-close")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this._videoAccessoryPanel === "audio_console") {
        this._toggleVideoAccessoryPanel("audio_console");
      }
    });

    this.querySelector("#hik-stream-info-overlay-close")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this._videoAccessoryPanel === "stream_info") {
        this._toggleVideoAccessoryPanel("stream_info");
      }
    });

    this.querySelector("#hik-camera-info-overlay-close")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this._videoAccessoryPanel === "camera_info") {
        this._toggleVideoAccessoryPanel("camera_info");
      }
    });

    const streamModeSelect = this.querySelector("#streamMode");
    const streamModeTerminal = this.querySelector("#streamMode-terminal");
    const streamModeOverlay = this.querySelector("#streamMode-overlay");
    const applyStreamMode = (value) => {
      this._hass.callService("ha_hikvision_bridge", "set_stream_mode", {
        entity_id: refs.camera,
        mode: value,
      });
    };
    if (streamModeSelect && refs.camera) {
      streamModeSelect.addEventListener("change", (e) => applyStreamMode(e.target.value));
    }
    if (streamModeTerminal && refs.camera) {
      streamModeTerminal.addEventListener("change", (e) => applyStreamMode(e.target.value));
    }
    if (streamModeOverlay && refs.camera) {
      streamModeOverlay.addEventListener("change", (e) => applyStreamMode(e.target.value));
    }

    const streamProfileSelect = this.querySelector("#streamProfile");
    this.querySelector("#hc-fit-default")?.addEventListener("click",()=>{
      this._setCameraFit("default");
      this.render();
    });
    this.querySelector("#hc-video-fit")?.addEventListener("change", e => {
      this._setCameraFit(e.target.value);
      this.render();
    });
    const streamProfileOverlay = this.querySelector("#streamProfile-overlay");
    const applyStreamProfile = (value) => {
      this._hass.callService("ha_hikvision_bridge", "set_stream_profile", {
        entity_id: refs.camera,
        profile: value,
      });
    };
    if (streamProfileSelect && refs.camera) {
      streamProfileSelect.addEventListener("change", (e) => applyStreamProfile(e.target.value));
    }
    if (streamProfileOverlay && refs.camera) {
      streamProfileOverlay.addEventListener("change", (e) => applyStreamProfile(e.target.value));
    }

    this.querySelector("#hik-speaker-toggle")?.addEventListener("click", (ev) => {
      ev.preventDefault();
      this._setSpeakerEnabled(!this._speakerEnabled);
    });
    this.querySelector("#hik-speaker-toggle-overlay")?.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this._setSpeakerEnabled(!this._speakerEnabled);
    });
    this.querySelector("#hik-speaker-toggle-playback-overlay")?.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this._setSpeakerEnabled(!this._speakerEnabled);
    });
    this.querySelector("#hik-overlay-fullscreen")?.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); this._toggleFullscreenVideo(); });
    this.querySelector("#hik-overlay-fullscreen-playback")?.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); this._toggleFullscreenVideo(); });
    this.querySelector("#hik-mini-speaker-toggle")?.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this._setSpeakerEnabled(!this._speakerEnabled);
    });
    this.querySelector("#hik-mini-fullscreen")?.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this._toggleFullscreenVideo();
    });
    this.querySelector("#hik-mini-snapshot")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      await this._takeSnapshot();
    });
    for (const mode of ["hold","toggle"]) {
      this.querySelector("#hc-mode-" + mode)?.addEventListener("click", () => this._chooseTalkMode(mode));
    }
    for (const button of this.querySelectorAll("#hc-dismiss-voice, #hc-talk-dismiss")) {
      button.onclick = ev => {
        ev.stopPropagation();
        this._voiceError = null;
        this._queueRender();
      };
    }
    for (const button of this.querySelectorAll("#hik-mini-talk-toggle, #hc-talk, #hc-sentinel-talk")) {
      if (talkMode === "toggle") {
        button.addEventListener("click", (ev) => this._handleTalkToggle(ev));
      } else {
        this._bindHoldTalkButton(button);
      }
    }
    this.querySelector("#hik-volume")?.addEventListener("input", (ev) => this._setVolume(ev.target.value));
    this.querySelector("#hik-volume-overlay")?.addEventListener("input", (ev) => this._setVolume(ev.target.value));
    this.querySelector("#hik-audio-boost")?.addEventListener("input", (ev) => this._setAudioBoost(ev.target.value));
    this.querySelector("#hik-audio-boost-overlay")?.addEventListener("input", (ev) => this._setAudioBoost(ev.target.value));
    this.querySelector("#hik-mic-volume-overlay")?.addEventListener("input", (ev) => this._setMicVolume(ev.target.value));

    const holdTalkBtn = this.querySelector("#hik-talk-hold");
    if (holdTalkBtn) this._bindHoldTalkButton(holdTalkBtn);

    this.querySelector("#hik-sentinel-profile")?.addEventListener("change", ev => {
      this._audioProfile = {key:this._selectedKey, value:ev.target.value};
    });
    this._bindMicPicker(this.getEntity(refs.audioStreamStatus)?.attributes);
    this._bindSoundPicker(this.getEntity(refs.audioStreamStatus)?.attributes);
    this.querySelector("#hc-sentinel-all")?.addEventListener("click", ev => {
      if (this._selectedKey !== this._cameraKey(cam) || this.selectedCamera?.entry_id !== cam.entry_id) return;
      ev.currentTarget.disabled = true;
      const enabled = ev.currentTarget.dataset.enabled !== "true";
      this._runAudioAction("audio_sentinel", {enabled});
      this.render();
    });
    this.querySelector("#hik-sentinel-stream-toggle")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (!cam || this._selectedKey !== this._cameraKey(cam)) return;
      ev.currentTarget.disabled = true;
      const refs = this.selectedCamera ? this.refsForChannel(this.selectedCamera) : {};
      const state = this._getAudioSentinelState(refs);
      const profile = this.querySelector("#hik-sentinel-profile")?.value || "active";
      await this._toggleAudioStream(state, profile);
    });
    this.querySelector("#hik-sentinel-classifier-toggle")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const refs = this.selectedCamera ? this.refsForChannel(this.selectedCamera) : {};
      const state = this._getAudioSentinelState(refs);
      await this._runAudioAction(state.classifierEnabled ? "audio_disable_classifier" : "audio_enable_classifier");
    });
    this.querySelector("#hik-sentinel-recalibrate")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      await this._runAudioAction("audio_recalibrate");
    });
    this.querySelector("#hik-sentinel-calibration-preset")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const refs = this.selectedCamera ? this.refsForChannel(this.selectedCamera) : {};
      const state = this._getAudioSentinelState(refs);
      const nextPreset = state.calibrationProfile === "balanced" ? "quiet" : (state.calibrationProfile === "quiet" ? "noisy" : "balanced");
      await this._runAudioAction("audio_apply_calibration", { preset: nextPreset });
    });
    this.querySelector("#hik-sentinel-capture-clip")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      await this._requestClipSummary();
    });
    this.querySelector("#hik-sentinel-threshold")?.addEventListener("input", ev => {
      this.querySelector('output[for="hik-sentinel-threshold"]').value = ev.target.value + "%";
    });
    this.querySelector("#hik-sentinel-threshold")?.addEventListener("change", async (ev) => {
      const value = Math.max(0.1, Math.min(0.99, Number(ev.target?.value || 70) / 100));
      await this._runAudioAction("audio_set_threshold", { classifier_threshold: value });
    });
    this.querySelector("#hik-talk-toggle")?.addEventListener("click", (ev) => this._handleTalkToggle(ev));
    const holdTalkOverlayBtn = this.querySelector("#hik-talk-hold-overlay");
    if (holdTalkOverlayBtn) this._bindHoldTalkButton(holdTalkOverlayBtn);
    const bindOverlayCycle = (selector, delta) => {
      const btn = this.querySelector(selector);
      if (!btn) return;
      btn.onclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const cams = this.cameras || [];
        if (!cams.length) return;
        const currentIndex = Math.max(0, Math.min(Number(this.selected || 0), cams.length - 1));
        const nextIndex = (currentIndex + delta + cams.length) % cams.length;
        this.selectCamera(nextIndex);
      };
    };
    bindOverlayCycle("#hik-overlay-cycle-prev", -1);
    bindOverlayCycle("#hik-overlay-cycle-next", 1);
    const gridToggle = this.querySelector("#hik-overlay-grid-toggle");
    if (gridToggle) gridToggle.onclick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this._zeroFallback = "";
      this._gridMode = !this._gridMode;
      if (this._gridMode) this._playbackOverlayVisible = false;
      if (!this._gridMode) {
        this._cleanupGridVideoCards();
      }
      this.render();
    };
    const gridSwitch = this.querySelector("[data-grid-switch]");
    if (gridSwitch) gridSwitch.onclick = ev => {
      ev.stopPropagation();
      this._zeroFallback = this._zeroPlan?.entity ? "Using individual streams" : "";
      this.render();
    };
    this.querySelectorAll("[data-zero-camera]").forEach(button => {
      button.onclick = ev => {
        ev.stopPropagation();
        this._selectKnownCamera(this.cameras.find(cam => this._cameraKey(cam) === button.dataset.zeroCamera), "channel_zero");
      };
    });
    this.querySelectorAll("[data-grid-focus]").forEach((btn) => {
      const focusHandler = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const channel = ev.currentTarget?.getAttribute("data-grid-focus") || "";
        const target = this.cameras.find(item => this._cameraKey(item) === channel);
        this._selectKnownCamera(target, "grid");
      };
      btn.onclick = focusHandler;
      btn.onkeydown = (ev) => {
        if (ev.key === "Enter" || ev.key === " ") focusHandler(ev);
      };
    });
    if (this._gridMode) {
      const scheduled = this._gridMount = Symbol("scheduled grid");
      window.setTimeout(() => {
        if (this._gridMount === scheduled) this._mountGridStreams();
      }, 0);
    } else {
      this._cleanupGridVideoCards();
    }

    const selectPanel = next => {
      this._debugOverlayOpen = false;
      this._videoAccessoryPanel = "";
      this._gridMode = false;
      this._controlsVisible = next === "ptz" && pane !== "ptz";
      this._playbackOverlayVisible = next === "playback" && pane !== "playback";
      this.render();
    };
    this.querySelector("#hc-controls")?.addEventListener("click", () => selectPanel("ptz"));
    this.querySelector("#hik-overlay-playback-toggle")?.addEventListener("click", () => selectPanel("playback"));
    const timeline = this.querySelector("#hc-timeline");
    timeline?.addEventListener("input", ev => {
      const label = this.formatDateTimeLocal(Number(ev.target.value)).replace("T", " ");
      timeline.setAttribute("aria-valuetext", label);
      this.querySelector('output[for="hc-timeline"]').value = label;
    });
    timeline?.addEventListener("change", ev => {
      this._runPlayback(() => this.startPlayback(new Date(Number(ev.target.value)).toISOString()));
    });

    const miniToggle = this.querySelector("#hik-mini-ptz");
    const videoBlock = this.querySelector(".hik-video-block");
    if (videoBlock) videoBlock.onkeydown = null;
    if (miniToggle) {
      const panel = this.querySelector(ptz ? ".hik-video-ptz-overlay" : ".hc-mini-help");
      const setOpen = open => {
        if (ptz) {
          if (!open) this.stopMove();
          this._controlsVisible = open;
        }
        panel.hidden = !open;
        miniToggle.setAttribute("aria-expanded", String(open));
      };
      miniToggle.onclick = ev => {
        ev.stopPropagation();
        setOpen(panel.hidden);
      };
      videoBlock.onkeydown = ev => {
        if (ev.key !== "Escape" || panel.hidden) return;
        ev.stopPropagation();
        setOpen(false);
        miniToggle.focus({preventScroll:true});
      };
    }
    this.querySelectorAll(".hik-video-ptz-overlay .ptz-btn, .hc-pad .ptz-btn").forEach((btn) => {
      const pan = Number(btn.dataset.pan);
      const tilt = Number(btn.dataset.tilt);
      this._bindHoldPtzButton(btn, pan, tilt, "overlay");
    });

    this.querySelector("#hik-center-overlay")?.addEventListener("click", () => this.handleCenter());
    this.querySelectorAll(".lens-btn[data-service]").forEach((btn) => btn.addEventListener("click", () => this.callLens(btn.dataset.service, Number(btn.dataset.direction || 0), { source: btn.closest(".hik-video-ptz-overlay") ? "overlay" : "panel" })));
    this.querySelector("#hik-refocus-overlay")?.addEventListener("click", () => this.handleRefocus());
    this.querySelector("#hik-set-home")?.addEventListener("click", () => this.handleSetHome());
    this.querySelector("#hik-confirm-home")?.addEventListener("click", () => this.handleSetHome());
    this.querySelector("#hik-return-home")?.addEventListener("click", () => this.handleReturnHome());
    this.querySelectorAll(".preset-btn").forEach((btn) => btn.addEventListener("click", () => this.gotoPreset(Number(btn.dataset.preset))));
    this.querySelector("#hik-playback-time")?.addEventListener("change", (ev) => {
      const state = this.getPlaybackState();
      state.currentTime = ev.target.value;
    });
    this.querySelector("#hik-playback-preset")?.addEventListener("change", (ev) => {
      const state = this.getPlaybackState();
      state.preset = Number(ev.target.value || 1);
    });
    const debugDashboard = this.querySelector("#hik-debug-dashboard-details");
    if (debugDashboard) {
      debugDashboard.addEventListener("toggle", () => {
        this._debugDashboardOpen = debugDashboard.open === true;
      });
    }
    this.querySelectorAll("details[data-expandable-key]").forEach((details) => {
      details.addEventListener("toggle", () => {
        this._setPanelOpenState(details.getAttribute("data-expandable-key"), details.open === true);
      });
    });
    this.querySelector(".hd-panel")?.addEventListener("click", ev => {
      const button = ev.target.closest("button");
      if (!button) return;
      ev.stopPropagation();
      const data = button.dataset;
      if (data.debugFilter) {
        this._debugLimit = 80;
        this._toggleDebugFilter(data.debugFilter, data.debugValue);
        return;
      }
      if (data.debugSelect) {
        this._debugSelectedKey = this._debugSelectedKey === data.debugSelect ? "" : data.debugSelect;
        if (this._debugSelectedKey) this._setDebugFollow(false);
        this.render();
        return;
      }
      if (data.debugEntryAction) {
        const key = button.closest(".hd-item").dataset.key;
        const entry = this._debugEntries.find(item => this._debugRowKey(item) === key);
        if (!entry) return;
        const text = this.formatDebugEntryText(entry);
        if (data.debugEntryAction === "copy") this.copyDebugText(text);
        else this.downloadDebugText(text, "hikvision-debug-entry");
        return;
      }
      if (button.hasAttribute("data-debug-follow-toggle")) {
        this._setDebugFollow(!this._debugFollowLatest);
        return;
      }
      const action = data.debugGlobalAction;
      if (action === "close") return this._toggleVideoAccessoryPanel("debug");
      if (action === "copy-all" || action === "download-all") {
        const text = this._getFilteredDebugEntries().map(entry => this.formatDebugEntryText(entry)).join("\n\n");
        if (action === "copy-all") this.copyDebugText(text);
        else this.downloadDebugText(text, "hikvision-debug-dashboard");
        return;
      }
      if (action === "copy-last-ptz-trace") {
        const trace = this._findDebugTraceEntries(this._getLatestTraceIdForCategory("ptz") || this._getLatestTraceIdForCategory("webrtc"));
        this.copyDebugText(trace.map(entry => this.formatDebugEntryText(entry)).join("\n\n"));
        return;
      }
      if (action === "clear") this._debugEntries = this._debugEntries.filter(entry => entry.source === "backend");
      if (action === "categories") this._debugCategoriesOpen = !this._debugCategoriesOpen;
      if (action === "reset") {
        this._debugFilters = { categories:["all"], levels:["all"] };
        this._debugSearchQuery = "";
        this._debugLimit = 80;
      }
      if (action === "more") this._debugLimit = this.querySelectorAll(".hd-item").length + 80;
      this.render();
    });
    this.querySelector("[data-debug-search]")?.addEventListener("input", ev => {
      this._debugSearchQuery = ev.currentTarget.value;
      this._debugLimit = 80;
      this.render();
    });
    this.querySelector(".hd-feed")?.addEventListener("scroll", ev => {
      if (ev.currentTarget.scrollTop > 8 && this._debugFollowLatest) this._setDebugFollow(false);
    }, { passive:true });
    this.querySelector("#hik-playback-start")?.addEventListener("click", () => this.startPlayback());
    this.querySelector("#hik-playback-stop")?.addEventListener("click", () => this.stopPlayback());
    this.querySelector("#hik-playback-pause")?.addEventListener("click", () => this.pausePlayback());
    this.querySelector("#hik-playback-resume")?.addEventListener("click", () => this.resumePlayback());
    this.querySelector("#hik-playback-back")?.addEventListener("click", () => this.seekPlayback(-1));
    this.querySelector("#hik-playback-forward")?.addEventListener("click", () => this.seekPlayback(1));
    this.querySelector("#hik-playback-start-overlay")?.addEventListener("click", () => this._runPlayback(() => this.startPlayback()));
    this.querySelector("#hik-playback-stop-overlay")?.addEventListener("click", () => this._runPlayback(async () => {
      if (playbackActive || playbackState.seekToken) await this.stopPlayback();
      if (this.getPlaybackState() === playbackState) this._playbackOverlayVisible = false;
    }, true));
    this.querySelector("#hc-start-recording-video")?.addEventListener("click", () => {
      if (this.getPlaybackState() !== playbackState || !playbackActive) return;
      const host = this.querySelector("#hikvision-video-host");
      this._startRecordingMedia(playbackState,this._findNestedSelector(host,"video"),true);
    });
    this.querySelector("#hik-playback-pause-overlay")?.addEventListener("click", () => this.pausePlayback());
    this.querySelector("#hik-playback-resume-overlay")?.addEventListener("click", () => this._runPlayback(() => this.resumePlayback()));
    this._bindPlaybackSeekHold(this.querySelector("#hik-playback-back-overlay"), -1);
    this._bindPlaybackSeekHold(this.querySelector("#hik-playback-forward-overlay"), 1);
    this.querySelectorAll("[data-ago]").forEach(btn => {
      btn.onclick = () => this._setRecentTime(Number(btn.dataset.ago));
    });
    const playbackTimeOverlay = this.querySelector("#hik-playback-time-overlay");
    const updatePlaybackTimeOverlay = (ev) => {
      const state = this.getPlaybackState();
      const nextValue = this.formatDateTimeLocal(ev?.target?.value || state.currentTime || this.formatDateTimeLocal()) || "";
      state.quickInstant = null;
      state.seekToken = null;
      state.currentTime = nextValue;
      state.pendingTime = nextValue;
      if (ev?.type === "change") this.render();
    };
    playbackTimeOverlay?.addEventListener("input", updatePlaybackTimeOverlay);
    playbackTimeOverlay?.addEventListener("change", updatePlaybackTimeOverlay);
    this.querySelector("#hik-playback-preset-overlay")?.addEventListener("change", (ev) => {
      const state = this.getPlaybackState();
      state.preset = Number(ev.target.value || 1);
      this.render();
    });
    this.querySelector("#hik-playback-rate-overlay")?.addEventListener("change", (ev) => {
      this._setPlaybackRate(ev.target.value);
    });
    this.querySelector("#hik-speed")?.addEventListener("input", (ev) => {
      this.config = { ...this.config, speed: Number(ev.target.value) };
      const output = this.querySelector('output[for="hik-speed"]');
      if (output) output.value = ev.target.value;
    });
    this._restoreDebugViewState?.();
    if (focusId) {
      const target = Array.from(this.querySelectorAll("[id]")).find(el => el.id === focusId);
      target?.focus?.({preventScroll:true});
      if (searchCursor != null) target?.setSelectionRange?.(searchCursor, searchCursor);
      if (!target && focusId.startsWith("hik-overlay-")) this.querySelector(".hc-dock button, #hc-debug-search")?.focus({preventScroll:true});
      if (!target && focusId.endsWith("-overlay-close")) {
        this.querySelector(focusId === "hik-alarm-overlay-close" ? "#hik-overlay-alarm-toggle" :
          focusId === "hik-audio-console-overlay-close" && this.config.show_audio_sentinel !== false ? "#hc-audio" : "#hc-more")?.focus({preventScroll:true});
      }
    }
  }
}


class HikvisionPTZCardEditor extends HTMLElement {
  setConfig(config) {
    this.config = config || {};
    this.render();
    this._restoreEditorViewState();
  }

  _escapeAttr(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  rowCheckbox(id, label, checked, help = "") {
    return `
      <label for="${id}" style="display:grid;gap:4px;padding:10px 12px;border:1px solid var(--divider-color);border-radius:12px;background:var(--card-background-color);cursor:pointer;">
        <span style="display:flex;align-items:center;gap:10px;">
          <input id="${id}" type="checkbox" ${checked ? "checked" : ""}>
          <span style="font-weight:600;">${label}</span>
        </span>
        ${help ? `<span style="font-size:12px;line-height:1.45;color:var(--secondary-text-color);padding-left:28px;">${help}</span>` : ""}
      </label>
    `;
  }

  _section(title, description, content) {
    const open = this._editorOpen?.get(title) ?? title === "General";
    return `<details data-section="${title}" ${open ? "open" : ""}>
      <summary>${title}</summary>
      <div class="hc-hint">${description}</div>
      <div class="hc-edit-fields">${content}</div>
    </details>`;
  }

  _field(id, label, control, help = "") {
    return `
      <label for="${id}" style="display:grid;gap:6px;padding:12px;border:1px solid var(--divider-color);border-radius:12px;background:var(--card-background-color);">
        <span style="font-weight:600;">${label}</span>
        ${control}
        ${help ? `<span style="font-size:12px;line-height:1.45;color:var(--secondary-text-color);">${help}</span>` : ""}
      </label>
    `;
  }

  _numberValue(id, fallback, options = {}) {
    const element = this.querySelector(`#${id}`);
    if (!element) return fallback;
    let value = Number(element.value);
    if (!Number.isFinite(value)) value = fallback;
    if (Number.isFinite(options.min)) value = Math.max(options.min, value);
    if (Number.isFinite(options.max)) value = Math.min(options.max, value);
    return value;
  }

  _checkedValue(id, fallback = false) {
    const element = this.querySelector(`#${id}`);
    return element ? Boolean(element.checked) : fallback;
  }

  _stringValue(id, fallback = "") {
    const element = this.querySelector(`#${id}`);
    return element ? String(element.value ?? "") : fallback;
  }

  _captureEditorViewState(sourceId = "") {
    const activeElement = sourceId ? this.querySelector(`#${sourceId}`) : this.querySelector(":focus");
    this._editorViewState = {
      sourceId: activeElement?.id || sourceId || "",
      selectionStart: typeof activeElement?.selectionStart === "number" ? activeElement.selectionStart : null,
      selectionEnd: typeof activeElement?.selectionEnd === "number" ? activeElement.selectionEnd : null,
      windowScrollX: window.scrollX || 0,
      windowScrollY: window.scrollY || 0,
    };
  }

  _restoreEditorViewState() {
    const state = this._editorViewState;
    if (!state) return;
    this._editorViewState = null;
    requestAnimationFrame(() => {
      try {
        window.scrollTo(state.windowScrollX || 0, state.windowScrollY || 0);
      } catch (err) {}
      if (!state.sourceId) return;
      const element = this.querySelector(`#${state.sourceId}`);
      if (!element || typeof element.focus !== "function") return;
      try {
        element.focus({ preventScroll: true });
      } catch (err) {
        try { element.focus(); } catch (focusErr) {}
      }
      if (typeof state.selectionStart === "number" && typeof element.setSelectionRange === "function") {
        try {
          element.setSelectionRange(state.selectionStart, state.selectionEnd ?? state.selectionStart);
        } catch (err) {}
      }
    });
  }

  _bindConfigField(id) {
    const element = this.querySelector(`#${id}`);
    if (!element) return;
    const tag = String(element.tagName || "").toLowerCase();
    const type = String(element.type || "").toLowerCase();
    const commit = () => {
      this._captureEditorViewState(id);
      this._valueChanged(id);
    };
    element.addEventListener("change", commit);
    if (type === "checkbox" || tag === "select") return;
    element.addEventListener("blur", commit);
    element.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter") return;
      ev.preventDefault();
      commit();
    });
  }

  render() {
    const videoMode = this.config.video_mode || "rtsp_direct";
    const configuredStreamMode = this.config.stream_mode || "auto";
    const configuredStreamChannel = this.config.stream_channel ?? this.config.stream_profile ?? "auto";
    const controlsMode = this.config.show_controls === false ? "hidden" :
      this.config.controls_mode === "toggle" ? "toggle" : "always";
    const cardMode = this.config.card_mode || "full";
    const speedPosition = String(this.config.speed_position || (this.config.speed_orientation === "horizontal" ? "below" : "right")).toLowerCase();
    const accent = this.config.accent_color || "#03a9f4";
    const tint = Number(this.config.panel_tint ?? 8);
    const speed = Number(this.config.speed ?? 50);
    const ptzDuration = boundedMilliseconds(this.config.ptz_duration, 100, 150);
    const ptzRepeatDelay = Number(this.config.ptz_repeat_delay ?? 0);
    const lensStep = Number(this.config.lens_step ?? 60);
    const lensDuration = boundedMilliseconds(this.config.lens_duration, 60, 180);
    const refocusStep = Number(this.config.refocus_step ?? 40);
    const miniCameraCycleSeconds = Number(this.config.mini_camera_cycle_seconds ?? 60);
    const title = this._escapeAttr(this.config.title === "ha-hikvision-bridge-card" ? "" : this.config.title);
    const playbackPresets = (Array.isArray(this.config.playback_presets) ? this.config.playback_presets : [1, 5, 10, 30, 60, 300, 600, 3600]).join(", ");

    this.innerHTML = `
      <style>
        .hc-editor { display:grid; padding:12px; gap:12px; }
        .hc-editor details { border:1px solid var(--divider-color); padding:0 14px; border-radius:12px; }
        .hc-editor summary { cursor:pointer; padding:14px 0; font-size:16px; font-weight:600; }
        .hc-editor .hc-hint { color:var(--secondary-text-color); font-size:13px; margin-bottom:10px; }
        .hc-editor .hc-edit-fields { display:grid; gap:10px; grid-template-columns:repeat(auto-fit,minmax(min(100%,224px),1fr)); padding-bottom:12px; }
        .hc-editor label { align-content:start; }
        .hc-editor input:not([type="checkbox"]),.hc-editor select { min-height:44px; font:inherit; }
        .hc-editor :is(input,select,summary):focus-visible { outline:2px solid var(--primary-color); outline-offset:2px; }
      </style>
      <div class="hc-editor">
        <strong>Hikvision camera card · ${HIKVISION_BRIDGE_CARD_FRONTEND_VERSION}</strong>

        ${this._section(
          "General",
          "Core card presentation and interaction defaults.",
          `
            ${this._field("title", "Title", `<input id="title" type="text" placeholder="Camera name" value="${title}" style="width:100%;">`, "Leave blank to show just the camera name.")}
            ${this._field("video_mode", "Video mode", `
              <select id="video_mode" style="width:100%;">
                <option value="webrtc_direct" ${videoMode === "webrtc_direct" ? "selected" : ""}>WebRTC direct RTSP</option>
                <option value="webrtc" ${videoMode === "webrtc" ? "selected" : ""}>WebRTC ISAPI RTSP</option>
                <option value="rtsp_direct" ${videoMode === "rtsp_direct" ? "selected" : ""}>RTSP direct</option>
                <option value="rtsp" ${videoMode === "rtsp" ? "selected" : ""}>RTSP ISAPI</option>
                <option value="snapshot" ${videoMode === "snapshot" ? "selected" : ""}>Snapshot</option>
              </select>
            `, "Choose the preferred stream transport for live video.")}
            ${this._field("video_fit", "Video sizing", `
              <select id="video_fit" style="width:100%;">${hikFitOptions(this.config.video_fit)}</select>
            `, "Fit shows the entire image. Fill crops the edges. Stretch changes the proportions.")}
            ${this._field("stream_mode", "Configured stream mode", `
              <select id="stream_mode" style="width:100%;">
                <option value="auto" ${configuredStreamMode === "auto" ? "selected" : ""}>Follow backend state</option>
                <option value="webrtc_direct" ${configuredStreamMode === "webrtc_direct" ? "selected" : ""}>WebRTC direct RTSP</option>
                <option value="webrtc" ${configuredStreamMode === "webrtc" ? "selected" : ""}>WebRTC ISAPI RTSP</option>
                <option value="rtsp_direct" ${configuredStreamMode === "rtsp_direct" ? "selected" : ""}>RTSP direct</option>
                <option value="rtsp" ${configuredStreamMode === "rtsp" ? "selected" : ""}>RTSP ISAPI</option>
                <option value="snapshot" ${configuredStreamMode === "snapshot" ? "selected" : ""}>Snapshot</option>
              </select>
            `, "Applies the selected live stream mode to the active camera when the card loads. Leave on Follow backend state to avoid forcing a mode.")}
            ${this._field("stream_channel", "Configured stream channel", `
              <select id="stream_channel" style="width:100%;">
                <option value="auto" ${String(configuredStreamChannel).toLowerCase() === "auto" ? "selected" : ""}>Follow backend state</option>
                <option value="main" ${String(configuredStreamChannel).toLowerCase() === "main" ? "selected" : ""}>Main stream</option>
                <option value="sub" ${String(configuredStreamChannel).toLowerCase() === "sub" ? "selected" : ""}>Sub-stream</option>
              </select>
            `, "Maps to the backend stream profile selection. Use Main stream for the highest quality feed, or leave on Follow backend state.")}
            ${this._field("controls_mode", "PTZ controls", `
              <select id="controls_mode" style="width:100%;">
                <option value="always" ${controlsMode === "always" ? "selected" : ""}>Show PTZ button and open pad</option>
                <option value="toggle" ${controlsMode === "toggle" ? "selected" : ""}>Show PTZ button only</option>
                <option value="hidden" ${controlsMode === "hidden" ? "selected" : ""}>Hide PTZ controls</option>
              </select>
            `, "In live view, tap PTZ to open or close the pad. Mini cards keep the button visible when enabled.")}
            ${this._field("card_mode", "Card mode", `
              <select id="card_mode" style="width:100%;">
                <option value="full" ${cardMode === "full" ? "selected" : ""}>Full card</option>
                <option value="mini" ${cardMode === "mini" ? "selected" : ""}>Mini card</option>
              </select>
            `, "Full includes all tools. Mini keeps the video controls and optional camera cycling.")}
            ${this._field("layout", "Full card layout", `
              <select id="layout">
                ${["standard","compact","expanded"].map(v => `<option value="${v}" ${this.config.layout === v ? "selected" : ""}>${v[0].toUpperCase()+v.slice(1)}</option>`).join("")}
              </select>`, "Adjust spacing without changing the camera controls.")}
            ${this._field("theme", "Appearance", `
              <select id="theme">
                ${[["auto","Follow Home Assistant"],["light","Light"],["dark","Dark"]].map(([v,label]) => `<option value="${v}" ${this.config.theme === v ? "selected" : ""}>${label}</option>`).join("")}
              </select>`)}
            ${this._field("accent_color", "Accent color", `<input id="accent_color" type="color" value="${/^#[0-9a-f]{6}$/i.test(accent) ? accent : "#03a9f4"}" style="width:100%;height:38px;">`, "Applied to highlighted controls and active accents.")}
            ${this._field("panel_tint", "Panel tint strength", `<input id="panel_tint" type="range" min="0" max="24" step="1" value="${tint}" style="width:100%;">`, "Higher values add more overlay tint to the control surfaces.")}
          `
        )}

        ${this._section(
          "PTZ controls",
          "Momentary PTZ tuning for NVR/DVR proxy control. Hold a PTZ button to send repeated momentary pulses until release. Use shorter duration for finer taps, then add repeat delay only when you want a pause between pulses.",
          `
            ${this._field("speed", "PTZ speed", `<input id="speed" type="number" min="1" max="100" value="${speed}" style="width:100%;">`, "Used as the pan/tilt strength for each momentary PTZ pulse. Start around 50-70. Increase it when each pulse feels too weak.")}
            ${this._field("ptz_duration", "PTZ duration (ms)", `<input id="ptz_duration" type="number" min="100" max="5000" value="${ptzDuration}" style="width:100%;">`, "How long each PTZ pulse runs. Lower values such as 120-180 ms give tighter control. Higher values move farther per pulse.")}
            ${this._field("ptz_repeat_delay", "PTZ repeat delay (ms)", `<input id="ptz_repeat_delay" type="number" min="0" value="${ptzRepeatDelay}" style="width:100%;">`, "Extra wait after one momentary pulse finishes before the next pulse is sent while holding the button. Use 0 for the fastest fake continuous movement. Increase it to slow the hold cadence and make motion more deliberate.")}
            ${this._field("speed_position", "PTZ speed slider placement", `
              <select id="speed_position" style="width:100%;">
                <option value="left" ${speedPosition === "left" ? "selected" : ""}>Left of PTZ stick</option>
                <option value="right" ${speedPosition === "right" ? "selected" : ""}>Right of PTZ stick</option>
                <option value="above" ${speedPosition === "above" ? "selected" : ""}>Above PTZ stick</option>
                <option value="below" ${speedPosition === "below" ? "selected" : ""}>Below PTZ stick</option>
              </select>
            `, "Changes where the live PTZ speed slider is shown in the card.")}
          `
        )}

        ${this._section(
          "Lens and focus",
          "Pulse settings for zoom, focus, iris, and refocus helpers.",
          `
            ${this._field("lens_step", "Focus / Iris step value", `<input id="lens_step" type="number" min="1" max="100" value="${lensStep}" style="width:100%;">`, "Strength used for focus and iris pulse controls.")}
            ${this._field("lens_duration", "Lens pulse duration (ms)", `<input id="lens_duration" type="number" min="60" max="5000" value="${lensDuration}" style="width:100%;">`, "How long each zoom/focus/iris pulse runs.")}
            ${this._field("refocus_step", "Refocus zoom step", `<input id="refocus_step" type="number" min="1" max="100" value="${refocusStep}" style="width:100%;">`, "Zoom amount used by the refocus helper sequence.")}
          `,
          "repeat(auto-fit, minmax(240px, 1fr))"
        )}

        ${this._section(
          "Playback and audio",
          "Playback shortcuts and speaker defaults.",
          `
            ${this._field("playback_presets", "Playback jump presets (seconds)", `<input id="playback_presets" type="text" value="${this._escapeAttr(playbackPresets)}" style="width:100%;" placeholder="1, 5, 10, 30, 60">`, "Comma-separated jump buttons for playback seek controls.")}
            ${this._field("speaker_default", "Speaker default", `
              <select id="speaker_default" style="width:100%;">
                <option value="off" ${this.config.speaker_default ? "" : "selected"}>Off</option>
                <option value="on" ${this.config.speaker_default ? "selected" : ""}>On</option>
              </select>
            `, "Initial speaker state when the card loads.")}
            ${this._field("volume_default", "Default volume (%)", `<input id="volume_default" type="number" min="0" max="100" value="${Number(this.config.volume_default ?? 100)}" style="width:100%;">`, "Initial playback volume for the card audio controls.")}
            ${this._field("audio_boost", "Audio boost (%)", `<input id="audio_boost" type="number" min="100" max="300" step="10" value="${Number(this.config.audio_boost ?? 100)}" style="width:100%;">`, "Extra gain applied by the card audio pipeline.")}
            ${this.rowCheckbox("show_playback_panel", "Show playback panel", this.config.show_playback_panel !== false, "Displays playback controls when the backend supports playback.")}
            ${this.rowCheckbox("show_audio_controls", "Show audio console", this.config.show_audio_controls !== false, "Displays volume and speaker controls.")}
            ${this.rowCheckbox("show_talkback", "Show two-way audio", this.config.show_talkback !== false, "Only on supported live cameras for administrators. The microphone stays off until you press Talk.")}
            ${this._field("talk_mode", "Talk button", `
              <select id="talk_mode" style="width:100%;">
                <option value="hold" ${this.config.talk_mode !== "toggle" ? "selected" : ""}>Hold to talk</option>
                <option value="toggle" ${this.config.talk_mode === "toggle" ? "selected" : ""}>Tap to start and stop</option>
              </select>
            `, "Talk stops automatically after 60 seconds.")}
            ${this.rowCheckbox("mute_during_talk", "Mute camera sound while talking", this.config.mute_during_talk !== false, "Helps prevent echo on this device.")}
            ${this.rowCheckbox("show_audio_sentinel", "Show audio monitoring", this.config.show_audio_sentinel !== false)}
          `
        )}

        ${this._section(
          "Display",
          "Visibility and discovery options for the card interface.",
          `
            ${this.rowCheckbox("auto_discover", "Auto-discover connected cameras", this.config.auto_discover !== false, "Automatically populate cameras exposed by the bridge.")}
            ${this._field("grid_source", "Grid video source", `<select id="grid_source">
              <option value="individual" ${this.config.grid_source !== "channel_zero" ? "selected" : ""}>Individual camera streams</option>
              <option value="channel_zero" ${this.config.grid_source === "channel_zero" ? "selected" : ""}>Channel Zero (one recorder stream)</option>
            </select>`, "Requires Channel Zero in the bridge options. The recorder sends the entire mosaic, including cameras omitted from this card.")}
            ${this._field("channel_zero_layout", "Channel Zero tile order", `<input id="channel_zero_layout" value="${this._escapeAttr(this.config.channel_zero_layout || "")}" placeholder="1,2,3/4,5,6/7,8,0">`, "Match the recorder layout. Use commas between channels, / between rows and 0 for blank tiles. Leave empty for a square grid in channel order.")}
            ${this.rowCheckbox("show_title", "Show title bar", this.config.show_title !== false)}
            ${this.rowCheckbox("show_camera_chips", "Show camera selector chips", this.config.show_camera_chips !== false)}
            ${this._field("mini_camera_cycle_seconds", "Mini idle camera switch (sec)", `<input id="mini_camera_cycle_seconds" type="number" min="5" max="3600" value="${miniCameraCycleSeconds}" style="width:100%;">`, "Mini card mode only. When no configured camera reports motion for this many seconds, the card advances to the next camera. Motion on another camera still takes priority immediately.")}
            ${this.rowCheckbox("show_status_pills", "Show status summary", this.config.show_status_pills !== false)}
            ${this.rowCheckbox("show_camera_info", "Show camera info", this.config.show_camera_info !== false)}
            ${this.rowCheckbox("show_stream_info", "Show stream info", this.config.show_stream_info !== false)}
            ${this.rowCheckbox("fullscreen_hd", "Automatic fullscreen HD", this.config.fullscreen_hd === true, "Requires separate main-stream cameras in bridge options. Only this viewer switches.")}
            ${this.rowCheckbox("show_quality_overlay", "Show live video statistics", this.config.show_quality_overlay === true, "Show player health, decoded size, FPS and bitrate when available.")}
            ${this.rowCheckbox("digital_zoom", "Show digital zoom", this.config.digital_zoom !== false, "Enable the magnifier for local zoom and pan without moving the camera.")}
            ${this.rowCheckbox("show_stream_mode_info", "Show stream mode info", this.config.show_stream_mode_info !== false)}
            ${this.rowCheckbox("show_alarm_dashboard", "Show alarm dashboard", this.config.show_alarm_dashboard !== false)}
            ${this.rowCheckbox("show_dvr_info", "Show NVR system info", this.config.show_dvr_info !== false)}
            ${this.rowCheckbox("show_storage_info", "Show NVR storage info", this.config.show_storage_info !== false)}
            ${this.rowCheckbox("show_position_info", "Show PTZ position tracker", this.config.show_position_info !== false)}
            ${this.rowCheckbox("debug_enabled", "Show unified debug dashboard", this.config.debug?.enabled === true)}
          `
        )}

        ${this._section(
          "Virtual PTZ tracking",
          "Visual step tracking for return-to-center and on-screen PTZ state.",
          `
            ${this._field("max_pan_steps", "Max pan steps", `<input id="max_pan_steps" type="number" min="1" max="20" value="${this.config.ptz_steps?.pan ?? this.config.max_pan_steps ?? 5}" style="width:100%;">`, "Maximum tracked pan distance in virtual PTZ steps.")}
            ${this._field("max_tilt_steps", "Max tilt steps", `<input id="max_tilt_steps" type="number" min="1" max="20" value="${this.config.ptz_steps?.tilt ?? this.config.max_tilt_steps ?? 5}" style="width:100%;">`, "Maximum tracked tilt distance in virtual PTZ steps.")}
            ${this._field("max_zoom_steps", "Max zoom steps", `<input id="max_zoom_steps" type="number" min="1" max="20" value="${this.config.ptz_steps?.zoom ?? this.config.max_zoom_steps ?? 5}" style="width:100%;">`, "Maximum tracked zoom distance in virtual PTZ steps.")}
            ${this._field("return_step_delay", "Return step delay (ms)", `<input id="return_step_delay" type="number" min="50" max="5000" value="${boundedMilliseconds(this.config.return_step_delay, 50, 150)}" style="width:100%;">`, "Delay between each step when returning the virtual PTZ state to center.")}
          `
        )}
      </div>`;

    this._editorOpen ||= new Map();
    this.querySelectorAll("details[data-section]").forEach(section => {
      section.addEventListener("toggle", () => this._editorOpen.set(section.dataset.section, section.open));
    });
    [
      "layout", "theme", "show_audio_sentinel",
      "title", "video_mode", "video_fit", "stream_mode", "stream_channel", "controls_mode", "card_mode", "accent_color", "panel_tint",
      "speed", "ptz_duration", "ptz_repeat_delay", "speed_position",
      "lens_step", "lens_duration", "refocus_step",
      "playback_presets", "talk_mode", "speaker_default", "volume_default", "audio_boost",
      "show_playback_panel", "show_audio_controls", "show_talkback", "mute_during_talk",
      "grid_source", "channel_zero_layout", "auto_discover", "show_title", "show_camera_chips", "mini_camera_cycle_seconds", "show_status_pills",
      "show_camera_info", "show_stream_info", "show_stream_mode_info", "show_alarm_dashboard",
      "fullscreen_hd", "show_quality_overlay", "digital_zoom",
      "show_dvr_info", "show_storage_info", "show_position_info",
      "debug_enabled",
      "max_pan_steps", "max_tilt_steps", "max_zoom_steps", "return_step_delay",
    ].forEach((id) => {
      this._bindConfigField(id);
    });
  }

  _valueChanged(id) {
    const ptzMode = this._stringValue("controls_mode",
      this.config.show_controls === false ? "hidden" : this.config.controls_mode || "always");
    const playbackPresets = this._stringValue("playback_presets", "")
      .split(",")
      .map((value) => Number(String(value).trim()))
      .filter((value) => Number.isFinite(value) && value > 0);

    const values = {
      ...this.config,
      type: "custom:ha-hikvision-bridge-card",
      grid_source: this._stringValue("grid_source", this.config.grid_source || "individual"),
      channel_zero_layout: this._stringValue("channel_zero_layout", this.config.channel_zero_layout || "").trim(),
      layout: this._stringValue("layout", this.config.layout || "standard"),
      theme: this._stringValue("theme", this.config.theme || "auto"),
      show_audio_sentinel: this._checkedValue("show_audio_sentinel", this.config.show_audio_sentinel !== false),
      title: this._stringValue("title", this.config.title || ""),
      speed: this._numberValue("speed", Number(this.config.speed ?? 50), { min: 1, max: 100 }),
      ptz_duration: boundedMilliseconds(this._numberValue("ptz_duration", this.config.ptz_duration), 100, 150),
      ptz_repeat_delay: this._numberValue("ptz_repeat_delay", Number(this.config.ptz_repeat_delay ?? 0), { min: 0 }),
      lens_step: this._numberValue("lens_step", Number(this.config.lens_step ?? 60), { min: 1, max: 100 }),
      lens_duration: boundedMilliseconds(this._numberValue("lens_duration", this.config.lens_duration), 60, 180),
      refocus_step: this._numberValue("refocus_step", Number(this.config.refocus_step ?? 40), { min: 1, max: 100 }),
      video_mode: this._stringValue("video_mode", this.config.video_mode || "rtsp_direct"),
      video_fit: hikVideoFit(this._stringValue("video_fit", this.config.video_fit || "fit")),
      stream_mode: this._stringValue("stream_mode", this.config.stream_mode || "auto"),
      stream_channel: this._stringValue("stream_channel", this.config.stream_channel ?? this.config.stream_profile ?? "auto"),
      controls_mode: ptzMode === "hidden" ? this.config.controls_mode || "always" : ptzMode,
      card_mode: this._stringValue("card_mode", this.config.card_mode || "full"),
      mini_camera_cycle_seconds: this._numberValue("mini_camera_cycle_seconds", Number(this.config.mini_camera_cycle_seconds ?? 60), { min: 5, max: 3600 }),
      accent_color: this._stringValue("accent_color", this.config.accent_color || "#03a9f4"),
      panel_tint: this._numberValue("panel_tint", Number(this.config.panel_tint ?? 8), { min: 0, max: 24 }),
      speed_position: this._stringValue("speed_position", this.config.speed_position || "right"),
      playback_presets: playbackPresets.length ? playbackPresets : [1, 5, 10, 30, 60, 300, 600, 3600],
      talk_mode: this._stringValue("talk_mode", this.config.talk_mode || "hold"),
      speaker_default: this._stringValue("speaker_default", this.config.speaker_default ? "on" : "off") === "on",
      volume_default: this._numberValue("volume_default", Number(this.config.volume_default ?? 100), { min: 0, max: 100 }),
      audio_boost: this._numberValue("audio_boost", Number(this.config.audio_boost ?? 100), { min: 100, max: 300 }),
      auto_discover: this._checkedValue("auto_discover", this.config.auto_discover !== false),
      show_title: this._checkedValue("show_title", this.config.show_title !== false),
      show_camera_chips: this._checkedValue("show_camera_chips", this.config.show_camera_chips !== false),
      show_status_pills: this._checkedValue("show_status_pills", this.config.show_status_pills !== false),
      show_camera_info: this._checkedValue("show_camera_info", this.config.show_camera_info !== false),
      show_stream_info: this._checkedValue("show_stream_info", this.config.show_stream_info !== false),
      fullscreen_hd: this._checkedValue("fullscreen_hd", this.config.fullscreen_hd === true),
      show_quality_overlay: this._checkedValue("show_quality_overlay", this.config.show_quality_overlay === true),
      digital_zoom: this._checkedValue("digital_zoom", this.config.digital_zoom !== false),
      show_stream_mode_info: this._checkedValue("show_stream_mode_info", this.config.show_stream_mode_info !== false),
      show_alarm_dashboard: this._checkedValue("show_alarm_dashboard", this.config.show_alarm_dashboard !== false),
      show_controls: ptzMode !== "hidden",
      show_dvr_info: this._checkedValue("show_dvr_info", this.config.show_dvr_info !== false),
      show_storage_info: this._checkedValue("show_storage_info", this.config.show_storage_info !== false),
      show_position_info: this._checkedValue("show_position_info", this.config.show_position_info !== false),
      show_playback_panel: this._checkedValue("show_playback_panel", this.config.show_playback_panel !== false),
      show_audio_controls: this._checkedValue("show_audio_controls", this.config.show_audio_controls !== false),
      show_talkback: this._checkedValue("show_talkback", this.config.show_talkback !== false),
      debug: {
        ...(this.config.debug || {}),
        enabled: this._checkedValue("debug_enabled", this.config.debug?.enabled === true),
      },
      mute_during_talk: this._checkedValue("mute_during_talk", this.config.mute_during_talk !== false),
      ptz_steps: {
        pan: this._numberValue("max_pan_steps", Number(this.config.ptz_steps?.pan ?? this.config.max_pan_steps ?? 5), { min: 1, max: 20 }),
        tilt: this._numberValue("max_tilt_steps", Number(this.config.ptz_steps?.tilt ?? this.config.max_tilt_steps ?? 5), { min: 1, max: 20 }),
        zoom: this._numberValue("max_zoom_steps", Number(this.config.ptz_steps?.zoom ?? this.config.max_zoom_steps ?? 5), { min: 1, max: 20 }),
      },
      return_step_delay: boundedMilliseconds(this._numberValue("return_step_delay", this.config.return_step_delay), 50, 150),
    };

    // Commit only the edited setting. Keep custom YAML, aliases and nested options intact.
    const config = id ? { type: values.type, ...this.config } : values;
    if (id === "controls_mode") {
      // One selector edits the two existing YAML keys. Preserve the preferred
      // opening mode while hidden and never write "hidden" as a controls_mode.
      config.show_controls = values.show_controls;
      if (values.show_controls) config.controls_mode = values.controls_mode;
    } else if (id) {
      const axis = /^max_(pan|tilt|zoom)_steps$/.exec(id)?.[1];
      const key = axis ? "ptz_steps" : id === "debug_enabled" ? "debug" : id;
      const next = axis ? { ...this.config.ptz_steps, [axis]: values.ptz_steps[axis] } : values[key];
      if (JSON.stringify(config[key]) === JSON.stringify(next)) return;
      config[key] = next;
    }
    this.config = config;
    this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
  }
}


if (!customElements.get("ha-hikvision-bridge-card")) customElements.define("ha-hikvision-bridge-card", HikvisionPTZCard);

if (!customElements.get("ha-hikvision-bridge-card-editor")) customElements.define("ha-hikvision-bridge-card-editor", HikvisionPTZCardEditor);


/* current-ui-overlay-patch: top-center camera nav + top-right audio cluster applied on 1.2.7 */

/* grid-motion-focus phase1 patch applied on 1.2.7 */

/* grid-motion-focus phase2 promoted layout applied on 1.2.7 */

/* grid focus layout bugfix applied on 1.2.7 */

/* grid focus stability + audio sync suppression applied on 1.2.7 */

/* phase3 premium grid intelligence applied on 1.2.7 */
