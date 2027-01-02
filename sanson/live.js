/* ============================================================================
   SOLAR IX — live camera panel
   No dependencies. Draws the newest frame the robot's camera sent, with the
   crack model's findings on top, at the coordinates the model reports.

   How it gets a frame:
     - the sender posts JPEGs to POST /api/live/frame
     - this panel listens on GET /api/live/stream (server-sent events) and, on
       each "frame" event, asks for /api/live/frame.jpg?seq=N. Only the newest
       frame is ever held, so a slow page never falls behind a queue.
     - detections arrive on the same stream as "detections" events, in percent
       of the frame, which is the coordinate space the models use.

   Opened as a file (file://) there is no server, so the panel shows a labelled
   no-feed state. It never shows a stand-in picture.
   ========================================================================= */
(function () {
  "use strict";

  var I18N = window.SOLARIX_I18N || {};
  var KEY_LOW = "solarix.live.lowbw";
  var STALE_MS = 6000;      /* no frame for this long -> "no new frames" */
  var WAIT_MS = 7000;       /* connected but nothing yet -> "waiting" */
  var MAX_FPS = 12;         /* never pull faster than this, whatever is posted */

  var SEV = { low: "#9fb3a8", medium: "#f0c682", high: "#e0705c" };

  var S = {
    built: false,
    es: null,
    connected: false,
    seq: 0,
    shown: 0,
    frames: 0,
    lastFrameAt: 0,
    lastLoadAt: 0,
    connectedAt: 0,
    det: null,
    detAt: 0,
    w: 0,
    h: 0,
    fps: 0,
    fpsStamp: [],
    low: false,
    active: false,
    panel: null,
    runId: null,
    mode: "unknown",      /* file | noserver | idle | live | stale */
    loading: false,
    pendingSeq: 0,
    timer: null
  };

  /* ------------------------------------------------------------- helpers -- */
  function $(sel) { return document.querySelector(sel); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function lang() {
    var l = document.documentElement.getAttribute("lang");
    return I18N[l] ? l : "en";
  }
  function t(path, vars) {
    var parts = path.split(".");
    var node = I18N[lang()];
    for (var i = 0; i < parts.length && node != null; i++) node = node[parts[i]];
    if (node == null) {
      node = I18N.en;
      for (var j = 0; j < parts.length && node != null; j++) node = node[parts[j]];
    }
    if (typeof node !== "string") return node == null ? "" : node;
    if (vars) node = node.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; });
    return node;
  }
  function store(key, val) {
    try {
      if (val === undefined) return window.localStorage.getItem(key);
      window.localStorage.setItem(key, val);
    } catch (e) { return null; }
  }
  function route() {
    var h = location.hash.replace(/^#/, "");
    return h || "/";
  }
  function isFile() { return !/^https?:$/.test(location.protocol); }

  /* --------------------------------------------------------------- build -- */
  function build() {
    var host = $("#camPanel");
    if (!host || S.built) return;
    host.innerHTML =
      '<div class="cam-head">' +
        '<div class="cam-title">' +
          '<h2 id="camTitle"></h2>' +
          '<p class="cam-lead"></p>' +
        "</div>" +
        '<span class="cam-state" id="camState"><i aria-hidden="true"></i><b></b></span>' +
      "</div>" +
      '<div class="cam-stage" id="camStage">' +
        '<canvas id="camView" role="img"></canvas>' +
        '<canvas id="camOverlay" aria-hidden="true"></canvas>' +
        '<span class="cam-run" id="camRun" hidden></span>' +
        '<span class="cam-meta" id="camMeta"></span>' +
        '<div class="cam-readouts" id="camReadouts" hidden>' +
          '<div class="cam-ro"><span class="cam-ro-lbl" id="roLblSoil"></span><b class="cam-ro-val" id="roSoil">—</b></div>' +
          '<div class="cam-ro"><span class="cam-ro-lbl" id="roLblCrack"></span><b class="cam-ro-val" id="roCrack">—</b></div>' +
        '</div>' +
        '<div class="cam-empty" id="camEmpty"><div class="cam-empty-in">' +
          '<svg class="cam-empty-icon" viewBox="0 0 48 48" fill="none" aria-hidden="true">' +
            '<rect x="5" y="12" width="27" height="24" rx="3.5" stroke="currentColor" stroke-width="1.5"/>' +
            '<path d="M32 20l10-6v20l-10-6" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>' +
            '<path d="M9 39L39 9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".7"/>' +
          "</svg>" +
          '<p class="cam-empty-title"></p>' +
          '<p class="cam-empty-body"></p>' +
          '<pre class="cam-empty-cmd" hidden><code></code></pre>' +
        "</div></div>" +
      "</div>" +
      '<div class="cam-foot">' +
        '<label class="cam-switch">' +
          '<input type="checkbox" id="camLow">' +
          "<span class=\"cam-switch-track\" aria-hidden=\"true\"><span></span></span>" +
          "<b></b>" +
        "</label>" +
        '<p class="cam-note" id="camNote"></p>' +
        '<div class="cam-legend" id="camLegend"></div>' +
      "</div>";
    S.built = true;

    $("#camLow").addEventListener("change", function (e) {
      setLow(!!e.target.checked);
    });
    var stage = $("#camStage");
    if (window.ResizeObserver) {
      new ResizeObserver(function () { repaint(); }).observe(stage);
    } else {
      window.addEventListener("resize", drawOverlay);
    }
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && S.mode === "live" && S.seq) requestFrame(true);
    });
  }

  /* ---------------------------------------------------------------- text -- */
  function paintText() {
    if (!S.built) return;
    var host = $("#camPanel");
    host.querySelector(".cam-title h2").textContent = t("cam.title");
    host.querySelector(".cam-lead").textContent = t("cam.lead");
    $("#camLow").parentNode.querySelector("b").textContent = t("cam.lowLabel");
    var stageEl = $("#camStage");
    if (stageEl) stageEl.setAttribute("aria-label", t("cam.imgAlt"));
    $("#camNote").textContent = S.low ? t("cam.lowNote") : t("cam.fullNote");
    var ls = $("#roLblSoil"), lc = $("#roLblCrack");
    if (ls) ls.textContent = t("cam.soilLabel");
    if (lc) lc.textContent = t("cam.crackLabel");
    renderReadouts();
    renderLegend();
    renderState();
    renderEmpty();
  }

  function toNum(v) {
    if (v === null || v === undefined || v === "") return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  /* share of the frame the crack boxes cover, used when the sender does not
     send a crack percentage of its own */
  function crackShare(det) {
    if (!det) return null;
    var list = (det.cracks || []).concat(det.points || []);
    var sum = 0;
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      var w = toNum(c.w), h = toNum(c.h);
      if (w && h) sum += Math.abs(w * h);
    }
    if (!sum) return null;
    return Math.max(0, Math.min(100, sum));
  }

  function renderReadouts() {
    var box = $("#camReadouts");
    if (!box) return;
    var det = S.det || {};
    var soil = toNum(det.soiling);
    var crack = toNum(det.crackPct);
    if (crack === null) crack = crackShare(det);
    if (soil === null && crack === null) { box.hidden = true; return; }
    box.hidden = false;
    var a = $("#roSoil"), b = $("#roCrack");
    if (a) a.textContent = soil === null ? "—" : soil.toFixed(1) + "%";
    if (b) b.textContent = crack === null ? "—" : crack.toFixed(1) + "%";
  }

  function renderLegend() {
    var el = $("#camLegend");
    if (!el) return;
    var cracks = (S.det && S.det.cracks) || [];
    var points = (S.det && S.det.points) || [];
    var n = { low: 0, medium: 0, high: 0 };
    cracks.concat(points).forEach(function (c) {
      if (n[c.severity] != null) n[c.severity]++;
    });
    var total = cracks.length + points.length;
    if (!total) {
      el.innerHTML = '<span class="cam-legend-empty">' + esc(t("cam.noFindings")) + "</span>";
      return;
    }
    el.innerHTML = ["low", "medium", "high"].map(function (k) {
      return '<span class="cam-key"><i style="background:' + SEV[k] + '"></i>' +
        esc(t("dash.severity." + k)) + " <b>" + n[k] + "</b></span>";
    }).join("") + '<span class="cam-key-total">' + esc(t("cam.findings", { n: total })) + "</span>";
  }

  function renderState() {
    var pill = $("#camState");
    if (!pill) return;
    var label, cls;
    if (S.mode === "file") { label = t("cam.stateFile"); cls = "off"; }
    else if (S.mode === "noserver") { label = t("cam.stateNoServer"); cls = "off"; }
    else if (S.mode === "stale") { label = t("cam.stateStale"); cls = "stale"; }
    else if (S.mode === "live") { label = S.active ? t("cam.stateRunning") : t("cam.stateLive"); cls = "on"; }
    else { label = t("cam.stateWaiting"); cls = "wait"; }
    pill.className = "cam-state " + cls;
    pill.querySelector("b").textContent = label;

    /* with no feed there is nothing to switch or count */
    var foot = hostFoot();
    if (foot) foot.hidden = (S.mode === "file" || S.mode === "noserver" || S.mode === "idle");

    var run = $("#camRun");
    if (!run) return;
    if (S.mode === "live" && S.active) {
      run.hidden = false;
      run.textContent = t("cam.runBadge", { panel: S.panel || t("cam.unknownPanel") });
    } else {
      run.hidden = true;
    }
    renderMeta();
  }

  function hostFoot() { return document.querySelector("#camPanel .cam-foot"); }

  function renderMeta() {
    var el = $("#camMeta");
    if (!el) return;
    if (S.mode !== "live" && S.mode !== "stale") { el.textContent = ""; return; }
    var bits = [];
    if (S.w && S.h) bits.push(S.w + "×" + S.h);
    if (S.mode === "live") bits.push(S.low ? t("cam.rateLow") : t("cam.rateFull", { n: S.fps || "—" }));
    else bits.push(t("cam.age", { s: Math.max(1, Math.round((Date.now() - S.lastFrameAt) / 1000)) }));
    if (S.shown) bits.push(t("cam.frameNo", { n: S.shown }));
    el.textContent = bits.join(" · ");
  }

  function renderEmpty() {
    var box = $("#camEmpty");
    if (!box) return;
    var title, body, cmd = "";
    if (S.mode === "file") {
      title = t("cam.emptyFileTitle");
      body = t("cam.emptyFileBody");
    } else if (S.mode === "noserver") {
      title = t("cam.emptyNoServerTitle");
      body = t("cam.emptyNoServerBody");
      cmd = "node server.mjs";
    } else if (S.mode === "idle") {
      title = t("cam.emptyWaitTitle");
      body = t("cam.emptyWaitBody");
      cmd = "python3 api/live_camera.py --demo";
    } else {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    var stage = $("#camStage");
    if (stage && !S.shown) stage.classList.add("is-empty");
    box.querySelector(".cam-empty-title").textContent = title;
    box.querySelector(".cam-empty-body").textContent = body;
    var pre = box.querySelector(".cam-empty-cmd");
    pre.hidden = !cmd;
    pre.querySelector("code").textContent = cmd;
  }

  /* ---------------------------------------------------------- low / full -- */
  function setLow(low, silent) {
    S.low = low;
    store(KEY_LOW, low ? "low" : "full");
    var cb = $("#camLow");
    if (cb && cb.checked !== low) cb.checked = low;
    if (!silent) paintText();
    if (low && S.seq) requestFrame(true);
  }

  /* ------------------------------------------------------------ network --- */
  function probe() {
    fetch("api/live/state", { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("no api"); return r.json(); })
      .then(function (j) {
        S.connected = true;
        S.connectedAt = Date.now();
        if (j && j.seq) {
          S.seq = j.seq;
          S.w = j.w || 0;
          S.h = j.h || 0;
          S.det = j.detections || S.det;
          S.active = !!j.active;
          S.panel = j.panel || null;
          S.runId = j.runId || null;
          S.lastFrameAt = j.at || 0;
          if (Date.now() - S.lastFrameAt < STALE_MS) {
            S.mode = "live";
            requestFrame(true);
          } else {
            S.mode = "stale";
          }
        } else {
          S.mode = "idle";
        }
        connect();
        paintText();
      })
      .catch(function () {
        S.mode = "noserver";
        paintText();
      });
  }

  function connect() {
    if (S.es || isFile()) return;
    try {
      S.es = new EventSource("api/live/stream");
      S.es.addEventListener("frame", function (ev) {
        var d = {};
        try { d = JSON.parse(ev.data); } catch (e) { return; }
        onFrameEvent(d);
      });
      S.es.addEventListener("detections", function (ev) {
        try { S.det = JSON.parse(ev.data); } catch (e) { return; }
        S.detAt = Date.now();
        renderReadouts();
        renderLegend();
        drawOverlay();
      });
      S.es.addEventListener("live", function (ev) {
        var d = {};
        try { d = JSON.parse(ev.data); } catch (e) { return; }
        S.active = !!d.active;
        S.panel = d.panel || null;
        S.runId = d.runId || null;
        renderState();
      });
      S.es.onerror = function () { /* the browser reconnects on its own */ };
    } catch (e) { /* EventSource missing: the panel stays in its no-feed state */ }
  }

  function disconnect() {
    if (S.es) { try { S.es.close(); } catch (e) {} S.es = null; }
    S.connected = false;
  }

  function onFrameEvent(d) {
    S.connectedAt = S.connectedAt || Date.now();
    S.lastFrameAt = d.at || Date.now();
    if (d.seq) S.seq = d.seq;
    if (d.w && d.h) { S.w = d.w; S.h = d.h; }
    if (d.runId) S.runId = d.runId;
    if (d.active != null) S.active = !!d.active;
    if (d.panel) S.panel = d.panel;
    var now = Date.now();
    S.fpsStamp.push(now);
    while (S.fpsStamp.length && now - S.fpsStamp[0] > 3000) S.fpsStamp.shift();
    S.fps = S.fpsStamp.length > 1
      ? Math.max(1, Math.round(((S.fpsStamp.length - 1) * 1000) / (now - S.fpsStamp[0])))
      : 0;

    if (S.mode !== "live") S.mode = "live";
    renderState();
    if (document.hidden) return;

    var minGap = S.low ? 950 : Math.round(1000 / MAX_FPS);
    if (now - S.lastLoadAt < minGap) { S.pendingSeq = d.seq || S.seq; return; }
    requestFrame(false);
  }

  function requestFrame(force) {
    if (!S.built) return;
    var now = Date.now();
    var minGap = S.low ? 950 : Math.round(1000 / MAX_FPS);
    if (!force && now - S.lastLoadAt < minGap) return;
    if (S.loading && !force) return;
    S.lastLoadAt = now;
    S.loading = true;
    var seqAtRequest = S.seq || 0;
    var url = "api/live/frame.jpg?t=" + now + "&seq=" + seqAtRequest;
    var incoming = new Image();
    incoming.onload = function () {
      S.loading = false;
      if (incoming.naturalWidth) { S.w = incoming.naturalWidth; S.h = incoming.naturalHeight; }
      S.frames++;
      S.shown = seqAtRequest || S.frames;
      S.mode = "live";
      if (!S.connectedAt) S.connectedAt = now;
      setAspect();
      lastFrameImg = incoming;
      paintFrame(incoming);
      drawOverlay();
      renderState();
      var box = $("#camEmpty");
      if (box) box.hidden = true;
    };
    incoming.onerror = function () {
      S.loading = false;
      if (S.mode === "live" && Date.now() - S.lastFrameAt > STALE_MS) {
        S.mode = "stale";
        renderState();
      }
    };
    incoming.src = url;
  }

  /* the picture goes into a canvas, so swapping frames never shows a blank
     element for a moment (an <img> does, at eight frames a second) */
  function paintFrame(img) {
    var cv = $("#camView");
    if (!cv) return;
    var box = cv.getBoundingClientRect();
    if (!box.width || !box.height) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(box.width * dpr);
    cv.height = Math.round(box.height * dpr);
    var ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.drawImage(img, 0, 0, box.width, box.height);
  }

  var lastFrameImg = null;
  function repaint() {
    if (lastFrameImg) paintFrame(lastFrameImg);
    drawOverlay();
  }

  function setAspect() {
    var stage = $("#camStage");
    if (!stage) return;
    if (S.w && S.h) stage.style.setProperty("--cam-aspect", (S.w / S.h).toFixed(4));
    stage.classList.toggle("is-empty", !S.shown);
  }

  /* ------------------------------------------------------------- overlay -- */
  function drawOverlay() {
    var cv = $("#camOverlay");
    if (!cv || !S.shown) return;
    var box = cv.getBoundingClientRect();
    if (!box.width || !box.height) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(box.width * dpr);
    cv.height = Math.round(box.height * dpr);
    var ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box.width, box.height);
    var det = S.det;
    if (!det) return;
    var W = box.width, H = box.height;

    (det.cracks || []).forEach(function (c) {
      var col = SEV[c.severity] || SEV.medium;
      var x = (Number(c.x) || 0) / 100 * W;
      var y = (Number(c.y) || 0) / 100 * H;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = col;
      if (Number.isFinite(Number(c.w)) && Number.isFinite(Number(c.h)) && Number(c.w) > 0) {
        var bw = Math.max(10, (Number(c.w) / 100) * W);
        var bh = Math.max(10, (Number(c.h) / 100) * H);
        var bx = x - bw / 2, by = y - bh / 2;
        ctx.fillStyle = "rgba(0,0,0,.18)";
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeRect(bx + .5, by + .5, bw - 1, bh - 1);
        label(ctx, String(c.id || ""), bx, by - 5, col, W);
      } else {
        /* a point with a length and angle, the same shape the panel map uses */
        var scale = W / 1600;
        var len = Math.max(16, (Number(c.lengthMm) || 40) * scale);
        var a = ((Number(c.angle) || 0) * Math.PI) / 180;
        var x2 = x + Math.cos(a) * len, y2 = y + Math.sin(a) * len;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo((x + x2) / 2 + Math.sin(a) * 3, (y + y2) / 2 - Math.cos(a) * 3);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, 7, 0, Math.PI * 2);
        ctx.globalAlpha = .55;
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(x, y, 2.4, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
        label(ctx, String(c.id || ""), x + 9, y - 7, col, W);
      }
    });

    (det.points || []).forEach(function (p) {
      var col = SEV[p.severity] || SEV.medium;
      var x = (Number(p.x) || 0) / 100 * W;
      var y = (Number(p.y) || 0) / 100 * H;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(x, y, 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
      label(ctx, String(p.label || p.id || ""), x + 10, y - 8, col, W);
    });
  }

  function label(ctx, text, x, y, col, W) {
    if (!text) return;
    var size = W < 420 ? 9 : 10.5;
    ctx.font = size + "px ui-monospace, SFMono-Regular, Menlo, monospace";
    var pad = 3;
    var w = ctx.measureText(text).width;
    var bx = Math.min(Math.max(2, x), W - w - pad * 2 - 2);
    var by = Math.max(size + 1, y);
    ctx.fillStyle = "rgba(6,8,11,.72)";
    ctx.fillRect(bx - pad, by - size - 1, w + pad * 2, size + pad);
    ctx.fillStyle = col;
    ctx.fillText(text, bx, by - 1);
  }

  /* -------------------------------------------------------------- timing -- */
  function tick() {
    if (!S.built) return;
    if (S.mode === "live" && S.lastFrameAt && Date.now() - S.lastFrameAt > STALE_MS) {
      S.mode = "stale";
      renderState();
      var st = $("#camStage");
      if (st) st.classList.add("is-stale");
    } else if (S.mode === "stale" && S.lastFrameAt && Date.now() - S.lastFrameAt <= STALE_MS) {
      S.mode = "live";
      renderState();
      var st2 = $("#camStage");
      if (st2) st2.classList.remove("is-stale");
    }
    if (S.mode === "idle" && S.connectedAt && Date.now() - S.connectedAt > WAIT_MS) renderState();
    if (S.mode === "live" || S.mode === "stale") renderMeta();
  }

  /* ---------------------------------------------------------------- mount -- */
  function mount() {
    var host = $("#camPanel");
    if (!host) return;
    build();
    host.hidden = false;
    var stage = $("#camStage");
    if (stage) stage.classList.add("is-empty");
    var q = new URLSearchParams(location.search).get("live");
    var saved = store(KEY_LOW);
    setLow(q === "low" ? true : q === "full" ? false : saved === "low", true);
    paintText();

    if (isFile()) {
      S.mode = "file";
      renderState();
      renderEmpty();
      return;
    }
    probe();
  }

  function unmount() {
    disconnect();
    var host = $("#camPanel");
    if (host) host.hidden = true;
  }

  function onRoute() {
    if (route() === "/dashboard") mount();
    else unmount();
  }

  window.SOLARIX_LIVE = {
    refresh: function () { if (route() === "/dashboard") paintText(); },
    mount: mount
  };

  document.addEventListener("DOMContentLoaded", function () {
    if (!S.timer) S.timer = setInterval(tick, 1000);
    onRoute();
  });
  window.addEventListener("hashchange", function () { setTimeout(onRoute, 0); });
})();
