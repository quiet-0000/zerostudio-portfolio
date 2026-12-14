/* BioBlade Viewer V2.13, angepasst fürs Portfolio. Wird erst geladen, wenn "Interaktive 3D Views" geöffnet wird. */
(function(){
  // Text in der Sprache der Seite
  function T(en, de){ return document.documentElement.lang === "de" ? de : en; }
  /* =================== CONFIG =================== */
  var CONFIG = {
    folder: document.currentScript ? new URL(".", document.currentScript.src).href : "media/bioblade/", // next to this file, so /de/ finds it too
    files: {
      black:  { src: "black.mp4",       frames: 60 },
      white:  { src: "white.mp4",       frames: 60 },
      switch:  { src: "switch.mp4", frames: 30 },
      display: { src: "display.mp4", frames: 30 },
      battery: { src: "battery.mp4", frames: 30 }
    },
    // Features (nur in Schwarz): Transition-Video (aus files) + Overlay-Bild, das danach langsam einblendet
    features: {
      display: { video: "display", overlay: "display-overlay.jpg" },
      battery: { video: "battery", overlay: "battery-overlay.jpg" }
    },
    startColor: "black",
    snapMs: 380,         // Dauer des Zurückschnappens bei Farb-/Feature-Wechsel (ohne Bounce, 0 = sofort)
    springSpeed: 240,    // Beim Loslassen: Federsteifigkeit (höher = schneller zurück, 150 = gemütlich, 320 = knackig)
    springDamping: 0.72, // Beim Loslassen: Dämpfung (1 = kein Bounce, 0.72 = subtil, 0.55 = deutlich)
    leftWraps: true,     // links: 1 → 60 → 59 → … (gespiegelte Drehrichtung)
    softStart: 0.75,     // ab hier (0–1 des Wegs) wird der Slider zum Ende hin immer langsamer
    maxReach: 0.96,      // Grenzwert, dem er sich nähert, aber nie erreicht (0.96 ≈ Frame 58 von 60)
    smoothing: 0.28,     // Nachlauf des Sliders beim Ziehen, pro 60-Hz-Frame (0.1 = sehr weich, 1 = direkt)
    slowHintMs: 8000,    // wenn so lange KEIN Ladefortschritt kommt, erscheint der "Erneut versuchen"-Button
    seekTimeoutMs: 1500, // Sicherheitsnetz: ein hängender Seek darf die Bedienung nie blockieren
    switchBlackToWhite: "forward" // Switch-Video läuft Schwarz→Weiß vorwärts, Weiß→Schwarz rückwärts
  };
  /* ============================================== */

  var root   = document.getElementById("bbViewer");
  var slider = root.querySelector(".bb-slider");
  var thumb  = root.querySelector(".bb-thumb");
  var loader = root.querySelector(".bb-loading");
  var loadText = root.querySelector(".bb-loading-text");
  var retryBtn = root.querySelector(".bb-retry");
  var progressBar = root.querySelector(".bb-progress");
  var progressFill = root.querySelector(".bb-progress-fill");
  var btns  = root.querySelectorAll(".bb-color");
  var controls = root.querySelector(".bb-controls");
  var stage = root.querySelector(".bb-stage");
  var dummyOptions = root.querySelectorAll('[data-feature^="dummy-"]');
  var exitButton = root.querySelector(".bb-exit");
  var rotateHint = root.querySelector(".bb-rotate-hint");
  var hintTimer = null;
  var featureBusy = false, featureMode = false;
  var vids   = {};
  root.querySelectorAll(".bb-vid").forEach(function(v){ vids[v.dataset.key] = v; });

  var THUMB = 24;
  var current = CONFIG.startColor;
  var busy = false;          // Switch läuft
  var snapRAF = null, tickRAF = null;
  var dragging = false;
  var rRaw = 0;              // Roh-Position des Fingers/Cursors (-1 … 1)
  var sTarget = 0, sCur = 0; // Ziel- und aktuelle Position nach Soft-Limit

  /* ---------- Video-Setup ---------- */
  // Die Videos bekommen ihre src NICHT sofort: Zuerst lädt nur die Startfarbe,
  // alle anderen danach nacheinander im Hintergrund (schont Handy-Bandbreite
  // und die begrenzten Video-Decoder von iOS/Safari).
  Object.keys(vids).forEach(function(k){
    var v = vids[k];
    v._seeking = false; v._started = false; v._failed = false; v._primed = false; v._prep = null;
    v._progress = 0; v._unknown = false; v._gen = 0; v._blobUrl = null; v._abort = null;
    v.addEventListener("seeked", function(){
      clearTimeout(v._wd);
      v._seeking = false;
      if(v._pending !== undefined && Math.abs(v._pending - v.currentTime) > 1e-4){
        var t = v._pending; v._pending = undefined; seekRaw(v, t);
      }
    });
  });

  /* ---------- Laden mit Fortschritt ---------- */
  // Über http(s): Video per fetch laden (echter Byte-Fortschritt) und als Blob abspielen.
  // Das ist auch in Safari zuverlässiger, weil keine Range-Requests nötig sind.
  // Per Doppelklick (file://) geht das nicht, dann wird normal geladen und der Puffer gemessen.
  var loaderKeys = [], lastProgressAt = Date.now();
  function canFetchBlob(){
    return /^https?:$/.test(location.protocol) && !!window.fetch && !!window.ReadableStream && !!window.URL && !!URL.createObjectURL;
  }
  function isReady(k){
    var v = vids[k];
    return v._started && !v._failed && v.readyState >= 1 && v._primed;
  }
  function loadingNote(k){
    var v = vids[k];
    return (v._unknown || !v._progress) ? T("Loading","Lädt") : Math.round(v._progress * 100) + " %";
  }
  function updateColorPending(){
    btns.forEach(function(b){
      var c = b.dataset.color;
      b.classList.toggle("bb-pending", c !== current && !(isReady(c) && isReady("switch")));
    });
  }
  function refreshLoadState(){ updateFeatureAvailability(); updateColorPending(); }
  function renderLoader(){
    if(loader.classList.contains("bb-hide") || loader.classList.contains("bb-error") || !loaderKeys.length) return;
    retryBtn.hidden = true;
    var sum = 0, indet = true;
    loaderKeys.forEach(function(k){
      var v = vids[k];
      sum += v._progress;
      if(!(v._unknown && v._progress < 1)) indet = false;
    });
    var pct = Math.round(Math.min(1, sum / loaderKeys.length) * 100);
    progressBar.classList.toggle("bb-indet", indet);
    progressFill.style.width = indet ? "" : pct + "%";
    progressBar.setAttribute("aria-valuenow", indet ? 0 : pct);
    loadText.textContent = T("Loading","Lädt") + (indet ? " …" : " " + pct + " %");
  }
  function setProgress(k, p, unknown){
    var v = vids[k];
    var np = Math.max(v._progress, Math.min(1, p));
    var changed = Math.round(np * 100) !== Math.round(v._progress * 100) || !!unknown !== v._unknown;
    v._progress = np; v._unknown = !!unknown;
    lastProgressAt = Date.now();
    if(changed){ renderLoader(); refreshLoadState(); }
  }
  function fetchToBlob(k, v, url){        // → Blob-URL, oder null (dann normal laden)
    return new Promise(function(resolve){
      var ctrl = window.AbortController ? new AbortController() : null;
      v._abort = ctrl;
      fetch(url, ctrl ? { signal: ctrl.signal } : {}).then(function(r){
        if(!r.ok || !r.body || !r.body.getReader) throw new Error("no stream");
        var total = +r.headers.get("content-length") || 0;
        var ct = r.headers.get("content-type") || "";
        var reader = r.body.getReader(), chunks = [], got = 0;
        setProgress(k, 0, !total);
        return (function pump(){
          return reader.read().then(function(d){
            if(d.done) return;
            chunks.push(d.value); got += d.value.length;
            if(total) setProgress(k, Math.min(.99, got / total), false); else lastProgressAt = Date.now();
            return pump();
          });
        })().then(function(){
          var blob = new Blob(chunks, { type: /^video\//.test(ct) ? ct : "video/mp4" });
          resolve(URL.createObjectURL(blob));
        });
      }).catch(function(){ resolve(null); });
    });
  }
  function waitBuffered(k, v){            // nur ohne Blob: warten, bis das Video (fast) komplett gepuffert ist
    return new Promise(function(res){
      var t0 = Date.now(), lastGrow = Date.now(), last = -1;
      (function poll(){
        var d = v.duration, b = 0;
        try { if(v.buffered.length) b = v.buffered.end(v.buffered.length - 1); } catch(_) {}
        var frac = d > 0 ? b / d : 0;
        setProgress(k, Math.min(.99, frac), false);
        if(frac !== last){ last = frac; lastGrow = Date.now(); }
        if(v.error){ res(); return; }
        if(frac >= .985 || (v.readyState >= 3 && Date.now() - lastGrow > 2500) || Date.now() - t0 > 30000){
          setProgress(k, 1, false); res(); return;
        }
        setTimeout(poll, 200);
      })();
    });
  }
  function attach(k, v, src, isBlob){
    return new Promise(function(res){
      function cleanup(){ v.removeEventListener("loadedmetadata", ok); v.removeEventListener("error", bad); }
      function ok(){
        cleanup();
        if(isBlob){ setProgress(k, 1, false); res(true); }
        else { waitBuffered(k, v).then(function(){ res(true); }); }
      }
      function bad(){ cleanup(); v._failed = true; res(false); }
      v.addEventListener("loadedmetadata", ok);
      v.addEventListener("error", bad);
      if(!isBlob) setProgress(k, 0, true);
      v.preload = "auto";
      v.src = src;
      try { v.load(); } catch(_) {}
    });
  }
  function loadVideo(k){                 // startet den Download genau einmal (bei Fehler erneut)
    var v = vids[k];
    if(v._started && !v._failed) return v._ready;
    v._started = true; v._failed = false; v._progress = 0; v._unknown = false;
    var gen = v._gen, url = CONFIG.folder + encodeURI(CONFIG.files[k].src);
    v._ready = (canFetchBlob() ? fetchToBlob(k, v, url) : Promise.resolve(null)).then(function(blobUrl){
      if(gen !== v._gen){ if(blobUrl) URL.revokeObjectURL(blobUrl); return false; }
      v._blobUrl = blobUrl;
      return attach(k, v, blobUrl || url, !!blobUrl);
    });
    return v._ready;
  }
  // iOS/Safari lädt Videodaten oft erst, wenn einmal play() versucht wurde.
  // Kurz (stumm) anspielen und wieder pausieren, damit Seeks danach Daten haben.
  function prime(v){
    return new Promise(function(res){
      var p, t = setTimeout(finish, 700);
      function finish(){ clearTimeout(t); try { v.pause(); } catch(_) {} res(); }
      try { p = v.play(); } catch(_) {}
      if(p && p.then){ p.then(function(){ setTimeout(finish, 60); }, finish); }
      else { setTimeout(finish, 60); }
    });
  }
  function prepare(k){                   // true = geladen + bereit, false = Fehler
    var v = vids[k];
    if(v._prep && !v._failed) return v._prep;
    v._prep = loadVideo(k).then(function(ok){
      if(!ok) return false;
      if(v._primed) return true;
      v._primed = true;
      return prime(v).then(function(){ refreshLoadState(); return true; });
    });
    return v._prep;
  }
  function resetVideo(k){
    var v = vids[k];
    v._gen++;
    if(v._abort){ try { v._abort.abort(); } catch(_) {} v._abort = null; }
    if(v._blobUrl){ try { URL.revokeObjectURL(v._blobUrl); } catch(_) {} v._blobUrl = null; }
    v._started = false; v._failed = false; v._primed = false; v._prep = null; v._seeking = false;
    v._progress = 0; v._unknown = false;
    v.removeAttribute("src");
    try { v.load(); } catch(_) {}
  }
  function showLoader(keys, soft){       // Overlay mit geblurrter UI + Fortschrittsbalken
    loaderKeys = keys;
    loader.classList.remove("bb-error");
    loader.classList.toggle("bb-soft", !!soft);
    loader.classList.remove("bb-hide");
    renderLoader();
  }
  function hideLoader(){ loader.classList.add("bb-hide"); }
  function loaderError(text, withRetry){
    loader.classList.add("bb-error");
    loadText.textContent = text;
    retryBtn.hidden = !withRetry;
  }
  // Stellt sicher, dass die gebrauchten Videos geladen sind (zeigt dabei das Lade-Overlay).
  async function ensure(keys){
    var pending = keys.filter(function(k){ return !isReady(k); });
    if(!pending.length) return true;
    showLoader(pending, true);
    var oks = await Promise.all(pending.map(prepare));
    if(oks.every(Boolean)){ hideLoader(); return true; }
    loaderError(T("The video could not be loaded. Please try again.","Das Video konnte nicht geladen werden. Versuch es nochmal."), false);
    window.setTimeout(hideLoader, 2400);
    return false;
  }

  function seekRaw(v, t){
    if(v.readyState < 1 || !isFinite(t)) return;   // noch keine Metadaten: nichts anfassen
    v._seeking = true; v.currentTime = t;
    clearTimeout(v._wd);                           // Watchdog: falls "seeked" nie kommt (iOS), nicht hängen bleiben
    v._wd = setTimeout(function(){
      v._seeking = false;
      if(v._pending !== undefined){ var p = v._pending; v._pending = undefined; seekRaw(v, p); }
    }, 600);
  }
  function seek(v, t){
    if(v._seeking){ v._pending = t; } else { seekRaw(v, t); }
  }
  function frameTime(key, f){            // f = 0-basiert
    var v = vids[key], n = CONFIG.files[key].frames;
    var d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
    return d ? Math.max(0, Math.min(d - 0.0005, (f + 0.5) / n * d)) : 0;
  }
  function seekAsync(v, t){
    return new Promise(function(res){
      if(v.readyState < 1){ res(); return; }
      var timer = setTimeout(done, CONFIG.seekTimeoutMs);
      function done(){ clearTimeout(timer); v.removeEventListener("seeked", done); res(); }
      v.addEventListener("seeked", done);
      v._pending = undefined; seekRaw(v, t);
    });
  }
  // Videowechsel ohne Überblendung: Das neue Video liegt sofort deckend OBEN,
  // das alte bleibt noch kurz darunter sichtbar und wird erst entfernt, wenn
  // das neue sicher gemalt wurde. So gibt es nie einen Moment ohne Bild.
  var showToken = 0;
  function show(key){
    var next = vids[key], token = ++showToken;
    Object.keys(vids).forEach(function(k){ vids[k].classList.remove("bb-top"); });
    next.classList.add("bb-show", "bb-top");
    requestAnimationFrame(function(){
      requestAnimationFrame(function(){
        if(token !== showToken) return;
        Object.keys(vids).forEach(function(k){ if(k !== key) vids[k].classList.remove("bb-show"); });
      });
    });
  }
  function safeFrameTime(key, frame){ return frameTime(key, frame); }
  /* ---------- Features (Display, Battery, …) ---------- */
  // Jedes Feature hat ein eigenes Transition-Video + Overlay-Bild und ist nur in Schwarz verfügbar.
  var FEATURE_KEYS = Object.keys(CONFIG.features);
  var featureState = {};
  var activeFeature = null;
  FEATURE_KEYS.forEach(function(name){
    featureState[name] = {
      option: root.querySelector('[data-feature="' + name + '"]'),
      overlay: root.querySelector('.bb-callouts[data-overlay="' + name + '"]'),
      mediaReady: false, mediaFailed: false, overlayReady: false, overlayFailed: false
    };
  });
  function updateFeatureAvailability(){
    var free = current === "black" && !featureBusy && !featureMode && !busy;
    FEATURE_KEYS.forEach(function(name){
      var s = featureState[name], ready = s.mediaReady && s.overlayReady;
      s.option.disabled = !(free && ready);
      s.option.classList.toggle("bb-available", free && ready);
      var note = current !== "black" ? T("Black only","Nur Schwarz") :
        (!s.mediaReady ? (s.mediaFailed ? T("Missing","Fehlt") : loadingNote(CONFIG.features[name].video)) :
        (!s.overlayReady ? (s.overlayFailed ? T("Missing","Fehlt") : T("Loading","Lädt")) : T("Show","Zeigen")));
      s.option.querySelector(".bb-feature-note").textContent = note;
    });
    dummyOptions.forEach(function(option){ option.disabled = true; });
  }
  FEATURE_KEYS.forEach(function(name){
    var s = featureState[name], v = vids[CONFIG.features[name].video];
    v.addEventListener("loadedmetadata", function(){ s.mediaReady = true; s.mediaFailed = false; updateFeatureAvailability(); });
    v.addEventListener("error", function(){ s.mediaReady = false; s.mediaFailed = true; updateFeatureAvailability(); });
    if(v.readyState >= 1) s.mediaReady = true;
    s.overlay.addEventListener("load", function(){ s.overlayReady = true; s.overlayFailed = false; updateFeatureAvailability(); });
    s.overlay.addEventListener("error", function(){ s.overlayReady = false; s.overlayFailed = true; updateFeatureAvailability(); });
    if(s.overlay.complete && s.overlay.naturalWidth > 0) s.overlayReady = true;
  });
  function fadeOverlay(el, incoming){
    return new Promise(function(resolve){
      el.classList.remove("bb-overlay-in","bb-overlay-out");
      void el.offsetWidth;
      el.classList.add(incoming ? "bb-overlay-in" : "bb-overlay-out");
      window.setTimeout(function(){
        el.classList.remove("bb-overlay-in","bb-overlay-out");
        el.style.opacity = incoming ? "1" : "0";
        resolve();
      }, 680);
    });
  }
  function playFeature(name, reverse){
    return new Promise(function(resolve){
      var key = CONFIG.features[name].video, v = vids[key], n = CONFIG.files[key].frames;
      var duration = Number.isFinite(v.duration) && v.duration > 0 ? v.duration * 1000 : n * 33.333;
      var start = reverse ? n - 1 : 0, end = reverse ? 0 : n - 1;
      var t0 = performance.now();
      (function step(now){
        var k = Math.min(1, (now - t0) / duration);
        var frame = Math.round(start + (end - start) * k);
        seek(v, safeFrameTime(key, frame));
        if(k < 1) requestAnimationFrame(step);
        else { seek(v, safeFrameTime(key, end)); resolve(); }
      })(t0);
    });
  }
  async function enterFeature(name){
    if(featureBusy || featureMode || current !== "black") return;
    var key = CONFIG.features[name].video, s = featureState[name];
    featureBusy = true;
    if(!(await ensure([key]))){ featureBusy = false; updateFeatureAvailability(); return; }
    activeFeature = name;
    stage.classList.add("bb-ui-hidden");          // Slider, Farben und Features sofort ausblenden
    updateFeatureAvailability();
    await snapToCenter(false);
    featureMode = true;
    stage.classList.add("bb-feature-mode");
    controls.classList.add("bb-controls-hidden");
    s.overlay.style.opacity = "0";
    await seekAsync(vids[key], safeFrameTime(key, 0));
    show(key);
    await playFeature(name, false);               // 1. Transition-Video
    await fadeOverlay(s.overlay, true);           // 2. Overlay langsam einblenden
    featureBusy = false;
    exitButton.focus({preventScroll:true});
  }
  async function exitFeature(){
    if(featureBusy || !featureMode || !activeFeature) return;
    var name = activeFeature, s = featureState[name];
    featureBusy = true;
    exitButton.disabled = true;
    await fadeOverlay(s.overlay, false);          // Overlay ausblenden
    await playFeature(name, true);                // Transition rückwärts
    await seekAsync(vids.black, frameTime("black", 0));
    current = "black";
    show("black");
    s.overlay.style.opacity = "0";
    featureMode = false;
    activeFeature = null;
    stage.classList.remove("bb-feature-mode");
    controls.classList.remove("bb-controls-hidden");
    stage.classList.remove("bb-ui-hidden");
    setS(0);
    exitButton.disabled = false;
    featureBusy = false;
    updateFeatureAvailability();
  }
  FEATURE_KEYS.forEach(function(name){
    featureState[name].option.addEventListener("click", function(){ enterFeature(name); });
  });
  exitButton.addEventListener("click", exitFeature);
  document.addEventListener("keydown", function(e){
    if(e.key === "Escape" && featureMode) exitFeature();
  });
  updateFeatureAvailability();

  /* ---------- First-visit 360° hint ---------- */
  var hintStorageKey = "bbViewer360HintSeen";
  var hintAlreadySeen = false;
  try { hintAlreadySeen = window.localStorage.getItem(hintStorageKey) === "1"; } catch(_) {}
  function hideRotateHint(){
    if(!rotateHint || !rotateHint.classList.contains("bb-hint-visible")) return;
    rotateHint.classList.remove("bb-hint-visible");
    rotateHint.classList.add("bb-hint-hidden");
    if(hintTimer) window.clearTimeout(hintTimer);
  }
  var hintStarted = false;
  function startRotateHint(){              // erst nach dem Laden zeigen, nicht darunter verpuffen lassen
    if(hintAlreadySeen || hintStarted) return;
    hintStarted = true;
    requestAnimationFrame(function(){
      rotateHint.classList.add("bb-hint-visible");
      try { window.localStorage.setItem(hintStorageKey, "1"); } catch(_) {}
      hintTimer = window.setTimeout(hideRotateHint, 5000);
    });
  }
  if(!hintAlreadySeen){
    slider.addEventListener("pointerdown", hideRotateHint, { once:true });
    btns.forEach(function(b){ b.addEventListener("click", hideRotateHint, { once:true }); });
    root.querySelectorAll(".bb-feature-live").forEach(function(o){ o.addEventListener("click", hideRotateHint, { once:true }); });
  }

  /* ---------- Soft-Limit ---------- */
  // Bis softStart linear, danach immer langsamer (exponentiell) in Richtung
  // maxReach. Der Zeiger darf über den Slider hinausgehen: der Slider läuft
  // dann weiter, aber nähert sich dem Grenzwert nur an und erreicht ihn nie.
  function soft(r){
    var a = Math.abs(r), T = CONFIG.softStart, L = CONFIG.maxReach, s;
    if(a <= T){ s = a; }
    else { s = T + (L - T) * (1 - Math.exp(-(a - T) / (L - T))); }
    return r < 0 ? -s : s;
  }

  /* ---------- Position → Frame ---------- */
  function half(){ return Math.max(1, (slider.clientWidth - THUMB) / 2); }
  function frameFor(p){                  // p: -1 … 1  →  Frame-Index 0 … N-1
    var n = CONFIG.files[current].frames;
    var o = p * (n - 1);
    if(o >= 0) return Math.round(o);
    return CONFIG.leftWraps ? (n - Math.round(-o)) % n : Math.round(-o);
  }
  function setS(s){
    sCur = s;
    thumb.style.transform = "translateX(" + (s * half()) + "px)";
    slider.setAttribute("aria-valuenow", s.toFixed(3));
    seek(vids[current], frameTime(current, frameFor(s)));
  }
  window.addEventListener("resize", function(){ setS(sCur); });

  /* ---------- Weiches Nachlaufen beim Ziehen ---------- */
  var lastTickT = 0, sVel = 0;           // sVel: aktuelle Geschwindigkeit (Slider-Einheiten pro Sekunde)
  function tick(now){
    tickRAF = null;
    var dt = lastTickT ? Math.min(50, now - lastTickT) : 16.667;
    lastTickT = now;
    var prev = sCur;
    // Zeitbasiert statt pro Frame: fühlt sich auf 60-, 90- und 120-Hz-Displays gleich an
    var f = 1 - Math.pow(1 - CONFIG.smoothing, dt / 16.667);
    sCur += (sTarget - sCur) * f;
    if(Math.abs(sTarget - sCur) < 0.0004) sCur = sTarget;
    sVel = (sCur - prev) / dt * 1000;
    setS(sCur);
    if(dragging || sCur !== sTarget) tickRAF = requestAnimationFrame(tick);
    else lastTickT = 0;
  }
  function startTick(){ if(!tickRAF){ lastTickT = 0; tickRAF = requestAnimationFrame(tick); } }
  function stopTick(){ cancelAnimationFrame(tickRAF); tickRAF = null; lastTickT = 0; }

  function fromPointer(e){
    var rect = slider.getBoundingClientRect();
    var r = (e.clientX - (rect.left + rect.width / 2)) / half();
    rRaw = Math.max(-8, Math.min(8, r));   // Zeiger darf weit über den Slider hinaus
    sTarget = soft(rRaw);
  }
  slider.addEventListener("pointerdown", function(e){
    if(busy) return;
    dragging = true;
    slider.classList.add("bb-grab");
    try{ slider.setPointerCapture(e.pointerId); }catch(_){}
    cancelAnimationFrame(snapRAF);
    fromPointer(e); startTick();
  });
  slider.addEventListener("pointermove", function(e){ if(dragging) fromPointer(e); });
  slider.addEventListener("pointerup", release);
  slider.addEventListener("pointercancel", release);

  slider.addEventListener("keydown", function(e){
    if(busy) return;
    if(e.key === "ArrowRight" || e.key === "ArrowLeft"){
      e.preventDefault();
      cancelAnimationFrame(snapRAF);
      rRaw = Math.max(-1, Math.min(1, rRaw + (e.key === "ArrowRight" ? 0.04 : -0.04)));
      sTarget = soft(rRaw); startTick();
    }
  });
  slider.addEventListener("keyup", function(e){
    if(e.key === "ArrowRight" || e.key === "ArrowLeft") release();
  });

  /* ---------- Zurückschnappen ---------- */
  function snapToCenter(withBounce){
    return new Promise(function(res){
      cancelAnimationFrame(snapRAF); stopTick();
      rRaw = 0; sTarget = 0;
      var from = sCur;
      if(from === 0 || CONFIG.snapMs <= 0){ sVel = 0; setS(0); return res(); }

      if(withBounce){
        // Beim Loslassen: gedämpfte Feder. Übernimmt die Geschwindigkeit vom Ziehen,
        // schwingt je nach springDamping minimal über die Mitte und kommt ruhig zum Stehen.
        var kS = CONFIG.springSpeed, c = 2 * CONFIG.springDamping * Math.sqrt(kS);
        var x = sCur, v = Math.max(-5, Math.min(5, sVel)), last = performance.now(), t0 = last;
        (function spring(now){
          var dt = Math.min(0.032, Math.max(0, (now - last) / 1000)); last = now;
          var n = Math.max(1, Math.ceil(dt / 0.004)), h = dt / n;
          for(var i = 0; i < n; i++){ v += (-kS * x - c * v) * h; x += v * h; }
          if((Math.abs(x) < 0.0006 && Math.abs(v) < 0.01) || now - t0 > 1800){ sVel = 0; setS(0); res(); return; }
          setS(x);
          snapRAF = requestAnimationFrame(spring);
        })(last);
        return;
      }

      // Bei Farb-/Feature-Wechsel: ruhiges Ausgleiten ohne Überschwingen
      var t1 = performance.now();
      (function step(now){
        var k = Math.min(1, (now - t1) / CONFIG.snapMs);
        setS(from * Math.pow(1 - k, 3));
        if(k < 1) snapRAF = requestAnimationFrame(step);
        else { sVel = 0; setS(0); res(); }
      })(t1);
    });
  }
  /* ---------- Direkt am Produkt ziehen ---------- */
  var area = root.querySelector(".bb-area"), grabX = 0;
  area.addEventListener("pointerdown", function(e){
    if(busy || featureBusy || featureMode || (e.button && e.button > 0)) return;
    dragging = true; grabX = e.clientX; hideRotateHint();
    slider.classList.add("bb-grab");
    try{ area.setPointerCapture(e.pointerId); }catch(_){}
    cancelAnimationFrame(snapRAF);
    rRaw = 0; sTarget = 0; startTick();
  });
  area.addEventListener("pointermove", function(e){
    if(!dragging) return;
    rRaw = Math.max(-8, Math.min(8, (e.clientX - grabX) / (stage.clientWidth * .5)));
    sTarget = soft(rRaw);
  });
  area.addEventListener("pointerup", release);
  area.addEventListener("pointercancel", release);
  window.bbRefresh = refreshLoadState;   // Sprache gewechselt

  function release(){
    if(!dragging && sCur === 0) return;
    dragging = false;
    slider.classList.remove("bb-grab");
    if(!busy) snapToCenter(true);
  }

  /* ---------- Farbwechsel mit Switch-Animation ---------- */
  function playSwitch(reverse){
    return new Promise(function(res){
      var v = vids["switch"], n = CONFIG.files["switch"].frames;
      var dur = v.duration * 1000, t0 = performance.now();
      (function step(now){
        var k = Math.min(1, (now - t0) / dur);
        var f = Math.min(n - 1, Math.floor((reverse ? 1 - k : k) * n));
        seek(v, frameTime("switch", f));
        if(k < 1) requestAnimationFrame(step); else res();
      })(t0);
    });
  }

  async function switchTo(target){
    if(busy || target === current) return;
    busy = true;
    dragging = false;
    slider.classList.add("bb-disabled");
    btns.forEach(function(b){ b.disabled = true; });
    updateFeatureAvailability();

    if(!(await ensure(["switch", target]))){           // Videos ggf. erst nachladen
      btns.forEach(function(b){ b.disabled = false; });
      slider.classList.remove("bb-disabled");
      busy = false;
      updateFeatureAvailability();
      return;
    }
    await snapToCenter(false);                         // 1. Slider in die Mitte (Frame 1), ohne Bounce

    var reverse = (target === "black");                // Weiß → Schwarz = rückwärts
    if(CONFIG.switchBlackToWhite === "reverse") reverse = !reverse;
    var sv = vids["switch"], n = CONFIG.files["switch"].frames;
    await seekAsync(sv, frameTime("switch", reverse ? n - 1 : 0));
    show("switch");                                    // 2. Switch-Video einblenden
    await playSwitch(reverse);                         //    und abspielen

    await seekAsync(vids[target], frameTime(target, 0));
    current = target;                                  // 3. Neue Farbe, Frame 1
    show(target);

    btns.forEach(function(b){ b.classList.toggle("bb-active", b.dataset.color === target); b.disabled = false; });
    slider.classList.remove("bb-disabled");
    busy = false;
    updateFeatureAvailability();
  }
  btns.forEach(function(b){ b.addEventListener("click", function(){ switchTo(b.dataset.color); }); });

  /* ---------- Start ---------- */
  var slowTimer = null;
  function loadOverlay(name){
    return new Promise(function(res){
      var img = featureState[name].overlay;
      if(img.getAttribute("src")){ res(); return; }
      img.addEventListener("load", res, { once:true });
      img.addEventListener("error", res, { once:true });
      img.src = CONFIG.folder + encodeURI(CONFIG.features[name].overlay);
    });
  }
  // Nach dem Start: Weiß, Switch, dann jedes Feature (Video + Overlay), strikt nacheinander.
  function loadBackground(){
    var steps = [function(){ return prepare("white"); }, function(){ return prepare("switch"); }];
    FEATURE_KEYS.forEach(function(name){
      steps.push(function(){ return prepare(CONFIG.features[name].video); });
      steps.push(function(){ return loadOverlay(name); });
    });
    (function next(i){
      if(i >= steps.length) return;
      steps[i]().then(function(){ next(i + 1); }, function(){ next(i + 1); });
    })(0);
  }
  function boot(){
    showLoader([current], false);
    lastProgressAt = Date.now();
    clearInterval(slowTimer);
    slowTimer = setInterval(function(){     // kommt lange nichts mehr an, kann man neu anstoßen
      if(!loader.classList.contains("bb-error") && Date.now() - lastProgressAt > CONFIG.slowHintMs){
        loadText.textContent = T("Taking longer than usual …","Dauert länger als gewöhnlich …");
        retryBtn.hidden = false;
      }
    }, 1000);
    prepare(current).then(function(ok){
      if(!ok){
        clearInterval(slowTimer);
        loaderError(T("Video not found: ","Video nicht gefunden: ") + CONFIG.files[current].src, true);
        return;
      }
      return seekAsync(vids[current], frameTime(current, 0)).then(function(){
        clearInterval(slowTimer);
        show(current);
        hideLoader();                        // UI wird normal sichtbar …
        startRotateHint();
        refreshLoadState();
        loadBackground();                    // … und der Rest lädt im Hintergrund
      });
    });
  }
  retryBtn.addEventListener("click", function(){
    resetVideo(current);
    boot();
  });
  boot();
})();
