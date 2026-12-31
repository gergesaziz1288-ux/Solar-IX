/* ============================================================================
   SOLAR IX — site behaviour
   No dependencies. Everything is drawn locally so the site works offline from
   a USB stick at the booth and equally when served by server.mjs.
   ========================================================================= */
(function () {
  "use strict";

  var D = window.SOLARIX_DATA || {};
  var I18N = window.SOLARIX_I18N || {};
  var ROUTES = ["/", "/system", "/models", "/results", "/dashboard", "/connect"];
  var LANG_KEY = "solarix.lang";

  /* ------------------------------------------------------------- helpers -- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function mean(list) { return list.length ? list.reduce(function (a, b) { return a + b; }, 0) / list.length : 0; }
  function n1(v) { return (Math.round(v * 10) / 10).toFixed(1); }
  function n0(v) { return String(Math.round(v)); }
  function pct(v) { return '<bdi dir="ltr">' + (v >= 0 ? "+" : "") + n1(v) + "%</bdi>"; }
  function ltr(html) { return '<bdi dir="ltr">' + html + "</bdi>"; }

  function store(key, val) {
    try { if (val === undefined) return window.localStorage.getItem(key); window.localStorage.setItem(key, val); } catch (e) { return null; }
  }

  var isApp = (function () {
    var q = new URLSearchParams(location.search);
    if (q.has("app")) return true;
    if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) return true;
    return navigator.standalone === true;
  })();

  var lang = (function () {
    var q = new URLSearchParams(location.search).get("lang");
    if (q && I18N[q]) return q;
    var saved = store(LANG_KEY);
    return I18N[saved] ? saved : "en";
  })();

  function t(path, vars) {
    var parts = path.split(".");
    var node = I18N[lang];
    for (var i = 0; i < parts.length && node != null; i++) node = node[parts[i]];
    if (node == null) {
      node = I18N.en;
      for (var j = 0; j < parts.length && node != null; j++) node = node[parts[j]];
    }
    if (typeof node !== "string") return node;
    if (vars) node = node.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; });
    return node;
  }
  function arrow() { return lang === "ar" ? "\u2190" : "\u2192"; }

  /* --------------------------------------------------------- derived data -- */
  var S = {};
  S.soiling = (D.soilingTrials || []).map(function (r) {
    return { trial: r.trial, before: r.before, after: r.after, removed: r.before ? (1 - r.after / r.before) * 100 : 0 };
  });
  S.power = (D.powerTrials || []).map(function (r) {
    return { trial: r.trial, before: r.before, after: r.after, recovery: r.before ? (r.after / r.before - 1) * 100 : 0 };
  });
  S.soilingMean = {
    before: mean(S.soiling.map(function (r) { return r.before; })),
    after: mean(S.soiling.map(function (r) { return r.after; })),
    removed: mean(S.soiling.map(function (r) { return r.removed; }))
  };
  S.powerMean = {
    before: mean(S.power.map(function (r) { return r.before; })),
    after: mean(S.power.map(function (r) { return r.after; })),
    recovery: mean(S.power.map(function (r) { return r.recovery; }))
  };
  S.rulGain = (D.rul.afterYears || 0) - (D.rul.beforeYears || 0);

  /* ------------------------------------------------------------ language -- */
  function applyLang(next) {
    lang = next;
    var html = document.documentElement;
    html.lang = lang;
    html.dir = I18N[lang].dir;
    store(LANG_KEY, lang);
    var btn = $("#langBtn");
    if (btn) {
      btn.textContent = t("langButton");
      btn.setAttribute("aria-label", t("langAria"));
    }
    renderAll();
    if (window.SOLARIX_LIVE) window.SOLARIX_LIVE.refresh();
    if (push.state === "on" && push.sub) sendSubscriptionToServer(push.sub);
  }

  function applyStaticText() {
    $$("[data-i18n]").forEach(function (el) { el.textContent = t(el.getAttribute("data-i18n")); });
    $$("[data-i18n-aria]").forEach(function (el) { el.setAttribute("aria-label", t(el.getAttribute("data-i18n-aria"))); });
    $$("[data-i18n-alt]").forEach(function (el) { el.setAttribute("alt", t(el.getAttribute("data-i18n-alt"))); });
  }

  /* ---------------------------------------------------------------- nav --- */
  function renderNav() {
    var nav = $("#nav");
    if (!nav) return;
    var items = isApp
      ? [["/dashboard", "nav.dashboard"], ["/results", "nav.results"], ["/system", "nav.system"], ["/models", "nav.models"]]
      : [["/", "nav.home"], ["/system", "nav.system"], ["/models", "nav.models"], ["/results", "nav.results"], ["/dashboard", "nav.dashboard"]];
    nav.innerHTML = items.map(function (it) {
      return '<a href="#' + it[0] + '" data-nav="' + it[0] + '">' + esc(t(it[1])) + "</a>";
    }).join("");
    markNav();
  }
  function markNav() {
    var cur = currentRoute();
    $$("#nav a").forEach(function (a) {
      if (a.getAttribute("data-nav") === cur) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
  }

  /* -------------------------------------------------------------- router -- */
  function currentRoute() {
    var h = location.hash.replace(/^#/, "");
    if (!h) return "/";
    if (ROUTES.indexOf(h) === -1) return "/";
    return h;
  }
  function renderRoute() {
    var r = currentRoute();
    $$(".route").forEach(function (sec) {
      sec.classList.toggle("is-active", sec.getAttribute("data-route") === r);
    });
    markNav();
    var nav = $("#nav");
    if (nav && nav.classList.contains("open")) { nav.classList.remove("open"); $("#burger").setAttribute("aria-expanded", "false"); }
    document.title = "SOLAR IX — " + t("nav." + (r === "/" ? "home" : r.slice(1)));
    if (r === "/results" || r === "/") { drawCharts(); renderLife(); }
    if (r === "/dashboard") { drawCrackMap(); startStream(); }
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  /* --------------------------------------------------------------- stats -- */
  function renderStats() {
    var el = $("#stats");
    if (!el) return;
    var rows = [
      { label: "stats.soilingLabel", note: "stats.soilingNote", value: ltr(n1(S.soilingMean.before) + "%") + " <em>" + arrow() + "</em> <b>" + ltr(n1(S.soilingMean.after) + "%") + "</b>" },
      { label: "stats.powerLabel", note: "stats.powerNote", value: "<b>" + pct(S.powerMean.recovery) + "</b>" },
      { label: "stats.removalLabel", note: "stats.removalNote", value: "<b>" + ltr(n0(S.soilingMean.removed) + "%") + "</b>" },
      { label: "stats.lifeLabel", note: "stats.lifeNote", value: ltr(n1(D.rul.beforeYears)) + " <em>" + arrow() + "</em> <b>" + ltr(n1(D.rul.afterYears)) + "</b> <em>" + esc(t("results.years")) + "</em>" }
    ];
    el.innerHTML = rows.map(function (r) {
      return '<div class="stat"><span class="stat-value">' + r.value + "</span>" +
        '<span class="stat-label">' + esc(t(r.label)) + "</span>" +
        '<span class="stat-note">' + esc(t(r.note)) + "</span></div>";
    }).join("");
    var chipB = $("#chipBefore"), chipA = $("#chipAfter");
    if (chipB) chipB.textContent = n1(D.soilingTrials[0].before) + "%";
    if (chipA) chipA.textContent = n1(D.soilingTrials[0].after) + "%";
  }

  /* ------------------------------------------------------------ machine --- */
  var ICONS = {
    brush: '<svg class="mech-icon" viewBox="0 0 48 48" fill="none" aria-hidden="true"><rect x="6" y="13" width="36" height="9" rx="4.5" stroke="currentColor" stroke-width="1.4"/><path d="M9 22v13M15 22v15M21 22v16M27 22v16M33 22v15M39 22v13" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity=".55"/><circle cx="24" cy="17.5" r="1.8" fill="currentColor"/></svg>',
    fan: '<svg class="mech-icon" viewBox="0 0 48 48" fill="none" aria-hidden="true"><circle cx="24" cy="24" r="16" stroke="currentColor" stroke-width="1.4"/><path d="M24 24c0-6 3-9 6.5-8.5C34 16 33 22 28 24c6 0 9 3 8.5 6.5C36 34 30 33 24 28c0 6-3 9-6.5 8.5C14 36 15 30 20 24c-6 0-9-3-8.5-6.5C12 14 18 15 24 24Z" stroke="currentColor" stroke-width="1.2" opacity=".8"/><circle cx="24" cy="24" r="2" fill="currentColor"/></svg>',
    bolt: '<svg class="mech-icon" viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="M26 6 13 27h9l-2 15 14-22h-9l1-14Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6 40h36" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity=".5"/><path d="M9 34.5h6M33 34.5h6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity=".5"/></svg>'
  };
  var ICON_ORDER = ["brush", "fan", "bolt"];

  function renderMech() {
    var el = $("#mechList");
    if (!el) return;
    var items = t("system.items");
    if (!Array.isArray(items)) items = [];
    el.innerHTML = items.map(function (it, i) {
      return '<article class="mech-card">' + (ICONS[ICON_ORDER[i]] || "") +
        '<span class="mech-n">' + esc(it.n) + "</span>" +
        "<h2>" + esc(it.title) + "</h2><p>" + esc(it.body) + "</p></article>";
    }).join("");
  }

  var HW_ICONS = {
    roller: ICONS.brush,
    fan: ICONS.fan,
    wheel: '<svg class="hw-ico" viewBox="0 0 48 48" fill="none" aria-hidden="true"><circle cx="24" cy="24" r="15" stroke="currentColor" stroke-width="1.4"/><circle cx="24" cy="24" r="4" stroke="currentColor" stroke-width="1.4"/><path d="M24 9v11M24 28v11M9 24h11M28 24h11" stroke="currentColor" stroke-width="1.2" opacity=".55"/></svg>',
    sensor: '<svg class="hw-ico" viewBox="0 0 48 48" fill="none" aria-hidden="true"><rect x="8" y="17" width="13" height="14" rx="3" stroke="currentColor" stroke-width="1.4"/><path d="M26 20c3 2.4 3 5.6 0 8M31 16c6 5 6 11 0 16M36 12c9 7 9 17 0 24" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" opacity=".65"/></svg>'
  };

  function renderHardware() {
    var el = $("#hwList");
    if (!el) return;
    el.innerHTML = (D.components || []).map(function (c) {
      var media = c.img
        ? '<img src="' + esc(c.img) + '" alt="' + esc(c.name) + '" loading="lazy">'
        : (HW_ICONS[c.icon] || "");
      return '<li class="hw-card"><div class="hw-media">' + media + "</div>" +
        '<span class="hw-name">' + esc(c.name) + "</span></li>";
    }).join("");
  }

  function renderModels() {
    var el = $("#modelList");
    if (!el) return;
    var cards = t("models.cards");
    if (!Array.isArray(cards)) cards = [];
    el.innerHTML = cards.map(function (c) {
      return '<article class="model">' +
        '<div class="model-top"><span class="n">' + esc(c.n) + '</span><span class="m">' + esc(c.model) + "</span></div>" +
        "<h2>" + esc(c.name) + "</h2>" +
        "<dl>" +
        "<div><dt>" + esc(t("models.ioIn")) + "</dt><dd>" + esc(c.input) + "</dd></div>" +
        "<div><dt>" + esc(t("models.ioOut")) + "</dt><dd>" + esc(c.output) + "</dd></div>" +
        "<div><dt>" + esc(t("models.ioSends")) + "</dt><dd>" + esc(c.sends) + "</dd></div>" +
        "</dl></article>";
    }).join("");
  }

  /* -------------------------------------------------------------- charts -- */
  function niceMax(v) {
    if (v <= 0) return 1;
    var exp = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
    var f = v / exp;
    var steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    for (var i = 0; i < steps.length; i++) if (f <= steps[i]) return steps[i] * exp;
    return 10 * exp;
  }
  function niceStep(v) {
    if (v <= 0) return 1;
    var exp = Math.pow(10, Math.floor(Math.log(v) / Math.LN10));
    var f = v / exp;
    var steps = [1, 2, 2.5, 5, 10];
    for (var i = 0; i < steps.length; i++) if (f <= steps[i]) return steps[i] * exp;
    return 10 * exp;
  }
  function axis(maxRaw, wantTicks) {
    var step = niceStep(maxRaw / wantTicks);
    var ticks = Math.max(2, Math.ceil(maxRaw / step));
    return { maxV: step * ticks, ticks: ticks, step: step };
  }
  function elWidth(el, fallback) {
    var w = el.clientWidth;
    if (!w) {
      var p = el.parentElement;
      while (p && !p.clientWidth) p = p.parentElement;
      w = p ? p.clientWidth : 0;
    }
    return w || fallback || 340;
  }

  function svgOpen(w, h) { return '<svg viewBox="0 0 ' + w + " " + h + '" width="' + w + '" height="' + h + '" role="img" preserveAspectRatio="xMidYMid meet">'; }

  function gridAndAxis(w, h, pad, maxV, unitLabel, ticks) {
    var out = "";
    var plotW = w - pad.l - pad.r, plotH = h - pad.t - pad.b;
    for (var i = 0; i <= ticks; i++) {
      var y = pad.t + plotH - (plotH * i) / ticks;
      out += '<line class="grid" x1="' + pad.l + '" y1="' + y.toFixed(1) + '" x2="' + (pad.l + plotW) + '" y2="' + y.toFixed(1) + '"/>';
      var v = (maxV * i) / ticks;
      var lab = Math.abs(v - Math.round(v)) < 0.05 ? n0(v) : n1(v);
      out += '<text class="tick" x="' + (pad.l - 7) + '" y="' + (y + 3.2).toFixed(1) + '" text-anchor="end">' + lab + "</text>";
    }
    if (unitLabel) out += '<text class="axis-label" x="' + pad.l + '" y="' + (pad.t - 10) + '">' + esc(unitLabel) + "</text>";
    return out;
  }

  function pairChart(el, rows, aKey, bKey, unitLabel, tickCount) {
    if (!el) return;
    var w = elWidth(el, 360);
    var h = w < 420 ? 208 : 244;
    var pad = { l: 40, r: 10, t: 24, b: 26 };
    var plotW = w - pad.l - pad.r, plotH = h - pad.t - pad.b;
    var ax = axis(Math.max.apply(null, rows.map(function (r) { return Math.max(r[aKey], r[bKey]); })) * 1.06, tickCount || 4);
    var maxV = ax.maxV;
    var g = gridAndAxis(w, h, pad, maxV, unitLabel, ax.ticks);
    var gw = plotW / rows.length;
    var bw = Math.max(7, Math.min(24, gw * 0.26));
    var gap = Math.max(3, gw * 0.05);
    var body = "";
    rows.forEach(function (r, i) {
      var cx = pad.l + gw * i + gw / 2;
      var hb = (r[aKey] / maxV) * plotH;
      var ha = (r[bKey] / maxV) * plotH;
      var xb = cx - gap / 2 - bw, xa = cx + gap / 2;
      if (lang === "ar") { xb = cx - gap / 2 - bw; xa = cx + gap / 2; }
      body += '<rect class="bar-before" x="' + xb.toFixed(1) + '" y="' + (pad.t + plotH - hb).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + hb.toFixed(1) + '" rx="2"><title>' + esc(t("results.before") + " " + n1(r[aKey])) + "</title></rect>";
      body += '<rect class="bar-after" x="' + xa.toFixed(1) + '" y="' + (pad.t + plotH - ha).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + ha.toFixed(1) + '" rx="2"><title>' + esc(t("results.after") + " " + n1(r[bKey])) + "</title></rect>";
      var showBoth = w >= 380;
      body += '<text class="val-mute" x="' + (xb + bw / 2).toFixed(1) + '" y="' + (pad.t + plotH - hb - 5).toFixed(1) + '" text-anchor="middle">' + (showBoth ? n1(r[aKey]) : "") + "</text>";
      body += '<text class="val" x="' + (xa + bw / 2).toFixed(1) + '" y="' + (pad.t + plotH - ha - 5).toFixed(1) + '" text-anchor="middle">' + n1(r[bKey]) + "</text>";
      body += '<text class="tick" x="' + cx.toFixed(1) + '" y="' + (pad.t + plotH + 16) + '" text-anchor="middle">' + esc(String(r.trial)) + "</text>";
    });
    body += '<line class="baseline" x1="' + pad.l + '" y1="' + (pad.t + plotH) + '" x2="' + (pad.l + plotW) + '" y2="' + (pad.t + plotH) + '"/>';
    el.innerHTML = svgOpen(w, h) + g + body + "</svg>" +
      '<div class="legend"><span><i class="l-before"></i>' + esc(t("results.before")) + "</span><span><i class=\"l-after\"></i>" + esc(t("results.after")) + "</span></div>";
  }

  function removalChart(el) {
    if (!el) return;
    var w = elWidth(el, 600);
    var h = w < 520 ? 210 : 236;
    var pad = { l: 40, r: 10, t: 24, b: 26 };
    var plotW = w - pad.l - pad.r, plotH = h - pad.t - pad.b;
    var maxV = 100;
    var g = gridAndAxis(w, h, pad, maxV, t("results.chartRemovalAxis"), 4);
    var gw = plotW / S.soiling.length;
    var bw = Math.max(10, Math.min(46, gw * 0.34));
    var body = "";
    S.soiling.forEach(function (r, i) {
      var cx = pad.l + gw * i + gw / 2;
      var hh = (r.removed / maxV) * plotH;
      body += '<rect class="bar-removal" x="' + (cx - bw / 2).toFixed(1) + '" y="' + (pad.t + plotH - hh).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + hh.toFixed(1) + '" rx="2"><title>' + esc(n1(r.removed) + "%") + "</title></rect>";
      body += '<text class="val" x="' + cx.toFixed(1) + '" y="' + (pad.t + plotH - hh - 6).toFixed(1) + '" text-anchor="middle">' + n1(r.removed) + "%</text>";
      body += '<text class="tick" x="' + cx.toFixed(1) + '" y="' + (pad.t + plotH + 16) + '" text-anchor="middle">' + esc(String(r.trial)) + "</text>";
    });
    var my = pad.t + plotH - (S.soilingMean.removed / maxV) * plotH;
    body += '<line x1="' + pad.l + '" y1="' + my.toFixed(1) + '" x2="' + (pad.l + plotW) + '" y2="' + my.toFixed(1) + '" stroke="rgba(240,236,226,.5)" stroke-width="1" stroke-dasharray="4 4"/>';
    body += '<text class="val" x="' + (pad.l + plotW) + '" y="' + (my - 6).toFixed(1) + '" text-anchor="end" fill="rgba(240,236,226,.75)">' + esc(t("results.mean") + " " + n1(S.soilingMean.removed) + "%") + "</text>";
    body += '<line class="baseline" x1="' + pad.l + '" y1="' + (pad.t + plotH) + '" x2="' + (pad.l + plotW) + '" y2="' + (pad.t + plotH) + '"/>';
    el.innerHTML = svgOpen(w, h) + g + body + "</svg>";
  }

  function drawCharts() {
    pairChart($("#chartSoiling"), S.soiling, "before", "after", t("results.chartSoilingAxis"));
    pairChart($("#chartPower"), S.power, "before", "after", t("results.chartPowerAxis"));
    removalChart($("#chartRemoval"));
  }

  /* -------------------------------------------------------------- tables -- */
  function renderTables() {
    var ts = $("#tblSoiling");
    if (ts) {
      var head = "<thead><tr><th>" + esc(t("results.colTrial")) + "</th><th>" + esc(t("results.colSoilingBefore")) +
        "</th><th>" + esc(t("results.colSoilingAfter")) + "</th><th>" + esc(t("results.colRemoved")) + "</th></tr></thead>";
      var body = S.soiling.map(function (r) {
        return "<tr><td>" + esc(String(r.trial)) + "</td><td>" + n1(r.before) + "</td><td>" + n1(r.after) + "</td><td>" + n1(r.removed) + "</td></tr>";
      }).join("");
      body += '<tr class="mean"><td>' + esc(t("results.mean")) + "</td><td>" + n1(S.soilingMean.before) + "</td><td>" + n1(S.soilingMean.after) + "</td><td>" + n1(S.soilingMean.removed) + "</td></tr>";
      ts.innerHTML = head + "<tbody>" + body + "</tbody>";
    }
    var tp = $("#tblPower");
    if (tp) {
      var h2 = "<thead><tr><th>" + esc(t("results.colTrial")) + "</th><th>" + esc(t("results.colPowerBefore")) +
        "</th><th>" + esc(t("results.colPowerAfter")) + "</th><th>" + esc(t("results.colRecovery")) + "</th></tr></thead>";
      var b2 = S.power.map(function (r) {
        return "<tr><td>" + esc(String(r.trial)) + "</td><td>" + n1(r.before) + "</td><td>" + n1(r.after) + "</td><td>" + pct(r.recovery) + "</td></tr>";
      }).join("");
      b2 += '<tr class="mean"><td>' + esc(t("results.mean")) + "</td><td>" + n1(S.powerMean.before) + "</td><td>" + n1(S.powerMean.after) + "</td><td>" + pct(S.powerMean.recovery) + "</td></tr>";
      tp.innerHTML = h2 + "<tbody>" + b2 + "</tbody>";
    }
  }

  function renderLife() {
    var el = $("#lifeVis");
    if (!el) return;
    var w = elWidth(el, 420);
    var h = 122;
    var trackW = Math.max(90, w - 4);
    var maxY = D.rul.afterYears * 1.03;
    var beforeW = trackW * D.rul.beforeYears / maxY;
    var afterW = trackW * D.rul.afterYears / maxY;
    var barY = 24, barH = 26;
    var body = "";
    body += '<text class="lbl" x="2" y="12">' + esc(t("results.lifeBefore")) + "</text>";
    body += '<text class="lbl" x="' + (trackW).toFixed(1) + '" y="12" text-anchor="end">' + esc(t("results.lifeAfter")) + "</text>";
    body += '<rect class="track" x="2" y="' + barY + '" width="' + trackW.toFixed(1) + '" height="' + barH + '" rx="' + (barH / 2) + '"/>';
    body += '<rect class="fill-b" x="2" y="' + barY + '" width="' + (beforeW + 12).toFixed(1) + '" height="' + barH + '" rx="' + (barH / 2) + '"/>';
    body += '<rect class="fill-a" x="' + (2 + beforeW - 12).toFixed(1) + '" y="' + barY + '" width="' + (afterW - beforeW + 12).toFixed(1) + '" height="' + barH + '" rx="' + (barH / 2) + '"/>';
    body += '<text class="num" x="' + (2 + beforeW).toFixed(1) + '" y="' + (barY + barH + 20) + '" text-anchor="middle">' + n1(D.rul.beforeYears) + "</text>";
    body += '<text class="num num-a" x="' + (2 + afterW).toFixed(1) + '" y="' + (barY + barH + 20) + '" text-anchor="end">' + n1(D.rul.afterYears) + "</text>";
    body += '<text class="num num-a" x="' + (2 + (beforeW + afterW) / 2).toFixed(1) + '" y="' + (barY + barH + 48) + '" text-anchor="middle" font-size="14">+' + n1(S.rulGain) + " " + esc(t("results.years")) + "</text>";
    el.innerHTML = svgOpen(w, h) + body + "</svg>";
  }

  /* ----------------------------------------------------------- dashboard -- */
  var state = { runs: [], selected: null, mode: "demo", demoIdx: 0, es: null, filter: "all" };

  function fmtTime(iso) {
    try {
      var d = new Date(iso);
      var opts = lang === "ar"
        ? { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }
        : { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false };
      // ar-EG formats with bidi control marks; strip them so the stamp stays one
      // left-to-right run inside an Arabic page
      return new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", opts)
        .format(d).replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, "");
    } catch (e) { return iso; }
  }

  function crackLabel(n) {
    return n === 1 ? t("dash.crackOne", { n: n }) : t("dash.crackMany", { n: n });
  }

  function sortRuns() {
    state.runs.sort(function (a, b) { return new Date(b.ts) - new Date(a.ts); });
  }

  function addRun(run, notify) {
    if (!run || !run.id) return;
    var i = state.runs.findIndex(function (r) { return r.id === run.id; });
    if (i === -1) state.runs.push(run);
    else state.runs[i] = run;
    sortRuns();
    renderFeed();
    if (state.selected === run.id) renderDetail();
    if (notify) toast(run);
  }

  function renderFeed() {
    var list = $("#runList");
    if (!list) return;
    var count = $("#runCount");
    if (count) count.textContent = t("dash.runsCount", { n: state.runs.length });
    if (!state.runs.length) {
      list.innerHTML = '<li class="runs-empty">' + esc(t("dash.empty")) + "</li>";
      return;
    }
    var shown = state.filter === "cracks"
      ? state.runs.filter(function (r) { return (r.cracks || []).length > 0; })
      : state.runs;
    if (!shown.length) {
      list.innerHTML = '<li class="runs-empty">' + esc(t("dash.empty")) + "</li>";
      return;
    }
    list.innerHTML = shown.map(function (r) {
      var cracks = (r.cracks || []).length;
      var sel = state.selected === r.id;
      return "<li><button class=\"run-btn\" type=\"button\" data-run=\"" + esc(r.id) + '" aria-pressed="' + (sel ? "true" : "false") + '">' +
        '<span class="run-panel">' + esc(r.panel || "—") + "</span>" +
        '<span class="run-time"><bdi dir="ltr">' + esc(fmtTime(r.ts)) + "</bdi></span>" +
        '<span class="run-sub"><span>' + ltr(n1(r.soilingBefore) + "% " + arrow() + " " + n1(r.soilingAfter) + "%") + "</span>" +
        "<span" + (cracks ? ' class="bad"' : "") + ">" + esc(crackLabel(cracks)) + "</span></span>" +
        "</button></li>";
    }).join("");
    $$("#runList .run-btn").forEach(function (b) {
      b.addEventListener("click", function () {
        state.selected = b.getAttribute("data-run");
        renderFeed();
        renderDetail();
      });
    });
  }

  function crackPolyline(c, w, h, pad) {
    var x = pad + (c.x / 100) * (w - pad * 2);
    var y = pad + (c.y / 100) * (h - pad * 2);
    var scale = (w - pad * 2) / 1600; // panel is ~1600 mm wide
    var len = Math.max(22, (c.lengthMm || 40) * scale);
    var a = ((c.angle || 0) * Math.PI) / 180;
    var x2 = x + Math.cos(a) * len, y2 = y + Math.sin(a) * len;
    var mx = (x + x2) / 2 + Math.sin(a) * 4, my = (y + y2) / 2 - Math.cos(a) * 4;
    return { d: "M" + x.toFixed(1) + " " + y.toFixed(1) + " L" + mx.toFixed(1) + " " + my.toFixed(1) + " L" + x2.toFixed(1) + " " + y2.toFixed(1), x: x, y: y };
  }

  var SEV_COLOR = { low: "#9fb3a8", medium: "#f0c682", high: "#e0705c" };

  function drawCrackMap() {
    var el = $("#crackMap");
    if (!el) return;
    var run = state.runs.find(function (r) { return r.id === state.selected; });
    if (!run) { el.innerHTML = ""; return; }
    var w = elWidth(el, 360);
    var h = Math.max(160, w * 0.6);
    var cols = 6, rows = 4;
    var padX = 18, padTop = 16, padBot = 16;
    var gw = w - padX * 2, gh = h - padTop - padBot;
    var body = "";
    body += '<rect x="0.5" y="0.5" width="' + (w - 1) + '" height="' + (h - 1) + '" rx="8" fill="#0c1119" stroke="rgba(255,255,255,.14)"/>';
    for (var c = 1; c < cols; c++) body += '<line x1="' + (padX + (gw / cols) * c).toFixed(1) + '" y1="' + padTop + '" x2="' + (padX + (gw / cols) * c).toFixed(1) + '" y2="' + (padTop + gh) + '" stroke="rgba(150,190,235,.15)"/>';
    for (var rr = 1; rr < rows; rr++) body += '<line x1="' + padX + '" y1="' + (padTop + (gh / rows) * rr).toFixed(1) + '" x2="' + (padX + gw) + '" y2="' + (padTop + (gh / rows) * rr).toFixed(1) + '" stroke="rgba(150,190,235,.15)"/>';
    for (var ci = 0; ci < cols; ci++) {
      body += '<text x="' + (padX + (gw / cols) * (ci + 0.5)).toFixed(1) + '" y="' + (padTop - 6) + '" text-anchor="middle" font-size="8" fill="rgba(255,255,255,.32)" font-family="ui-monospace, monospace">' + "ABCDEF"[ci] + "</text>";
    }
    for (var ri = 0; ri < rows; ri++) {
      body += '<text x="' + (padX - 7) + '" y="' + (padTop + (gh / rows) * (ri + 0.5) + 3).toFixed(1) + '" text-anchor="middle" font-size="8" fill="rgba(255,255,255,.32)" font-family="ui-monospace, monospace">' + (ri + 1) + "</text>";
    }
    (run.cracks || []).forEach(function (cr) {
      var scaled = { x: cr.x, y: cr.y };
      var px = padX + (cr.x / 100) * gw, py = padTop + (cr.y / 100) * gh;
      var scale = gw / 1600;
      var len = Math.max(22, (cr.lengthMm || 40) * scale);
      var a = ((cr.angle || 0) * Math.PI) / 180;
      var x2 = px + Math.cos(a) * len, y2 = py + Math.sin(a) * len;
      var mx = (px + x2) / 2 + Math.sin(a) * 4, my = (py + y2) / 2 - Math.cos(a) * 4;
      var col = SEV_COLOR[cr.severity] || SEV_COLOR.medium;
      body += '<path d="M' + px.toFixed(1) + " " + py.toFixed(1) + " L" + mx.toFixed(1) + " " + my.toFixed(1) + " L" + x2.toFixed(1) + " " + y2.toFixed(1) + '" fill="none" stroke="' + col + '" stroke-width="1.8" stroke-linecap="round"/>';
      body += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="5" fill="none" stroke="' + col + '" stroke-width="1" opacity=".55"/>';
      body += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="2" fill="' + col + '"/>';
      body += '<text x="' + (px + 8).toFixed(1) + '" y="' + (py - 7).toFixed(1) + '" font-size="9" fill="' + col + '" font-family="ui-monospace, monospace">' + esc(cr.id) + "</text>";
    });
    var legend = '<div class="map-legend">' + ["low", "medium", "high"].map(function (k) {
      return '<span><i style="background:' + SEV_COLOR[k] + '"></i>' + esc(t("dash.severity." + k)) + "</span>";
    }).join("") + "</div>";
    el.innerHTML = svgOpen(w, h) + body + "</svg>" + legend;
  }

  function renderDetail() {
    var el = $("#runDetail");
    if (!el) return;
    var run = state.runs.find(function (r) { return r.id === state.selected; });
    if (!run) {
      el.innerHTML = '<div class="detail-empty">' + esc(t("dash.selectRun")) + "</div>";
      drawCrackMap();
      return;
    }
    var cracks = run.cracks || [];
    var drop = run.soilingBefore ? (1 - run.soilingAfter / run.soilingBefore) * 100 : 0;
    var html = '<div class="d-head"><div><h2>' + esc(run.panel || "—") + '</h2><p class="d-sub"><bdi dir="ltr">' + esc(fmtTime(run.ts)) + " · " + esc(run.id) + "</bdi></p></div>" +
      '<span class="tag ' + (run.inspectionProvenance === "measured" ? "tag-measured" : "tag-sample") + '">' + esc(t(run.inspectionProvenance === "measured" ? "prov.measuredInspection" : "prov.sampleInspection")) + "</span></div>";
    html += '<div class="d-metrics">' +
      '<div class="d-metric"><span>' + esc(t("dash.soilingDrop")) + "</span><b>" + ltr(n1(run.soilingBefore) + "%") + " " + arrow() + " " + ltr(n1(run.soilingAfter) + "%") + "</b></div>" +
      '<div class="d-metric hi"><span>' + esc(t("dash.crackCount")) + "</span><b>" + cracks.length + "</b></div>" +
      '<div class="d-metric"><span>' + esc(t("dash.health")) + "</span><b>" +
        (run.health != null ? ltr(n0(run.health) + "<small>/100</small>") : '<span class="none">—</span>') + "</b></div>" +
      '<div class="d-metric"><span>' + esc(t("dash.rul")) + "</span><b>" +
        (run.rulYears != null ? ltr(n1(run.rulYears) + "<small>" + esc(t("results.years")) + "</small>") : '<span class="none">—</span>') + "</b></div>" +
      "</div>";
    if (run.frame) {
      html += '<figure class="d-frame"><img src="' + esc(run.frame) + '" alt="' + esc(t("cam.finalFrameAlt")) + '" loading="lazy" decoding="async">' +
        '<figcaption>' + esc(t(run.frameAnnotated ? "cam.finalFrameAnnotated" : "cam.finalFrameRaw")) + "</figcaption></figure>";
    }
    html += '<div class="map-wrap"><div><h3 class="map-title">' + esc(t("dash.panelMap")) + '</h3><p class="map-note">' + esc(t("dash.panelMapNote")) + '</p><div id="crackMap"></div></div>';
    html += "<div><ul class=\"crack-list\">";
    if (cracks.length) {
      cracks.forEach(function (c) {
        var detail = esc(t("dash.crackTypes." + c.type) || c.type);
        if (c.lengthMm != null) detail += " · " + esc(String(c.lengthMm)) + " mm";
        else if (c.w != null && c.h != null) detail += " · " + esc(n1(c.w)) + "% × " + esc(n1(c.h)) + "%";
        if (c.conf != null) detail += " · " + esc(String(Math.round(c.conf * 100))) + "%";
        html += "<li><span><b>" + esc(c.id) + "</b> · " + detail + " · x " + esc(String(c.x)) + "% y " + esc(String(c.y)) + "%</span>" +
          '<span class="sev sev-' + esc(c.severity) + '">' + esc(t("dash.severity." + c.severity)) + "</span></li>";
      });
    } else {
      html += '<li class="nocracks">' + esc(t("dash.noCracks")) + "</li>";
    }
    html += "</ul>";
    html += '<ul class="crack-list" style="margin-top:10px"><li><span>' + esc(t("dash.duration")) + "</span><span>" + esc(String(run.durationS || "—")) + " s</span></li>" +
      "<li><span>" + esc(t("dash.area")) + "</span><span>" + esc(String(run.area || "—")) + " m²</span></li>" +
      "<li><span>" + esc(t("dash.cleaned")) + "</span><span>" + esc(n1(drop)) + " %</span></li></ul>";
    html += "</div></div>";
    el.innerHTML = html;
    drawCrackMap();
  }

  function toast(run) {
    var wrap = $("#toasts");
    if (!wrap) return;
    var cracks = (run.cracks || []).length;
    var body = t(run.rulYears != null ? "dash.notifyBody" : "dash.notifyBodyNoRul", {
      panel: esc(run.panel || "—"),
      before: n1(run.soilingBefore),
      after: n1(run.soilingAfter),
      cracks: cracks ? crackLabel(cracks) : t("dash.notifyNoCracks"),
      rul: n1(run.rulYears || 0)
    });
    var el = document.createElement("div");
    el.className = "toast";
    el.setAttribute("role", "status");
    el.innerHTML = '<div class="toast-icon" aria-hidden="true">IX</div>' +
      '<div class="toast-body"><p class="toast-title">' + esc(t("dash.notifyTitle")) + '</p><p class="toast-text">' + body + "</p></div>" +
      '<button class="toast-close" type="button" aria-label="' + esc(t("toast.dismiss")) + '">×</button>';
    wrap.appendChild(el);
    var kill = function () {
      if (!el.parentNode) return;
      el.classList.add("out");
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 320);
    };
    el.querySelector(".toast-close").addEventListener("click", kill);
    setTimeout(kill, 9000);
  }

  function initFilter() {
    $$(".feed-filter .chip-btn").forEach(function (b) {
      b.addEventListener("click", function () {
        state.filter = b.getAttribute("data-filter");
        $$(".feed-filter .chip-btn").forEach(function (o) {
          o.classList.toggle("is-on", o === b);
          o.setAttribute("aria-pressed", o === b ? "true" : "false");
        });
        renderFeed();
      });
      b.setAttribute("aria-pressed", b.classList.contains("is-on") ? "true" : "false");
    });
  }

  function renderMode() {
    var badge = $("#modeBadge");
    var note = $("#modeNote");
    if (!badge || !note) return;
    badge.className = "mode" + (state.mode === "live" ? " live" : "");
    badge.innerHTML = "<i></i><b>" + esc(t(state.mode === "live" ? "dash.modeLive" : "dash.modeDemo")) + "</b>";
    note.textContent = t(state.mode === "live" ? "dash.modeLiveNote" : "dash.modeDemoNote");
  }

  function detectMode() {
    if (!/^https?:$/.test(location.protocol)) return Promise.resolve("demo");
    return fetch("api/health", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { return j && j.ok ? "live" : "demo"; })
      .catch(function () { return "demo"; });
  }

  function bootDashboard() {
    state.runs = (D.runs || []).slice();
    sortRuns();
    state.selected = state.runs.length ? state.runs[0].id : null;
    renderMode();
    renderFeed();
    renderDetail();

    detectMode().then(function (mode) {
      state.mode = mode;
      renderMode();
      if (mode !== "live") return;
      /* the history endpoint serves the stored runs (SQLite, or the JSONL
         files on an older Node); api/runs stays as the fallback */
      fetch("api/history", { cache: "no-store" })
        .then(function (r) { if (!r.ok) throw new Error("no history endpoint"); return r.json(); })
        .catch(function () { return fetch("api/runs", { cache: "no-store" }).then(function (r) { return r.json(); }); })
        .then(function (j) {
          (j.runs || []).forEach(function (r) { addRun(r, false); });
          if (state.runs.length && !state.selected) state.selected = state.runs[0].id;
          renderFeed(); renderDetail();
        })
        .catch(function () {});
      if (currentRoute() === "/dashboard") startStream();
    });
  }

  function startStream() {
    if (state.es || state.mode !== "live") return;
    try {
      state.es = new EventSource("api/stream");
      state.es.onmessage = function (ev) {
        try { addRun(JSON.parse(ev.data), true); } catch (e) {}
      };
      state.es.onerror = function () { /* the browser reconnects on its own */ };
    } catch (e) {}
  }

  function simulate() {
    var queue = D.demoQueue || [];
    if (!queue.length) return;
    var base = queue[state.demoIdx % queue.length];
    state.demoIdx++;
    var run = JSON.parse(JSON.stringify(base));
    var stamp = new Date().toTimeString().slice(0, 5).replace(":", "");
    run.id = "run-" + (run.panel || "demo") + "-" + stamp;
    run.ts = new Date().toISOString();
    if (state.mode === "live") {
      fetch("api/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(run) })
        .then(function (r) { if (!r.ok) throw new Error("post failed"); return r.json(); })
        .then(function (j) { state.selected = (j.run && j.run.id) || run.id; })
        .catch(function () { addRun(run, true); state.selected = run.id; renderFeed(); renderDetail(); });
    } else {
      state.selected = run.id;
      addRun(run, true);
      renderDetail();
    }
  }

  /* ---------------------------------------------------------------- push -- */
  var push = {
    supported:
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1"),
    reg: null,
    sub: null,
    state: "checking",
    error: "",
    devices: null
  };

  function b64ToUint8(base64) {
    var pad = "=".repeat((4 - (base64.length % 4)) % 4);
    var raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function subscriptionBody(sub) {
    var json = sub.toJSON ? sub.toJSON() : { endpoint: sub.endpoint, keys: {} };
    return { endpoint: json.endpoint, keys: json.keys || {}, lang: lang };
  }

  function sendSubscriptionToServer(sub) {
    var body = subscriptionBody(sub);
    if (!body.keys || !body.keys.p256dh) return Promise.resolve();
    return fetch("api/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && typeof j.subscribers === "number") { push.devices = j.subscribers; renderPushCard(); } })
      .catch(function () {});
  }

  function initPush() {
    if (!push.supported) {
      push.state = /^https?:$/.test(location.protocol) ? "unsupported" : "offline";
      renderPushCard();
      return;
    }
    navigator.serviceWorker
      .register("sw.js", { scope: "./" })
      .then(function (reg) {
        push.reg = reg;
        return reg.pushManager.getSubscription();
      })
      .then(function (sub) {
        push.sub = sub;
        if (sub) {
          push.state = "on";
          sendSubscriptionToServer(sub);
        } else if (window.Notification && Notification.permission === "granted") {
          subscribeToPush();
        } else if (window.Notification && Notification.permission === "denied") {
          push.state = "denied";
        } else {
          push.state = "off";
        }
        renderPushCard();
      })
      .catch(function (err) {
        push.state = "error";
        push.error = err.message || String(err);
        renderPushCard();
      });

    navigator.serviceWorker.addEventListener("message", function (ev) {
      var d = ev.data || {};
      if (d.type === "push-received" || d.type === "notification-click") {
        if (d.data && d.data.runId) state.selected = d.data.runId;
        refreshRuns();
      }
    });
  }

  function subscribeToPush() {
    push.state = "working";
    renderPushCard();
    return fetch("api/vapid-public-key")
      .then(function (r) { return r.json(); })
      .then(function (j) {
        return push.reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: b64ToUint8(j.key)
        });
      })
      .then(function (sub) {
        push.sub = sub;
        push.state = "on";
        return sendSubscriptionToServer(sub);
      })
      .then(function () { renderPushCard(); })
      .catch(function (err) {
        push.state = "error";
        push.error = err.message || String(err);
        renderPushCard();
      });
  }

  function refreshRuns() {
    if (state.mode !== "live") { renderFeed(); renderDetail(); return; }
    fetch("api/runs", { cache: "no-store" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        (j.runs || []).forEach(function (run) { addRun(run, false); });
        renderFeed();
        renderDetail();
      })
      .catch(function () {});
  }

  function renderPushCard() {
    var el = $("#pushCard");
    if (!el) return;
    if (push.state === "checking") { el.hidden = true; return; }
    el.hidden = false;
    var inner = "";
    if (push.state === "on") {
      inner =
        '<span class="pc-icon on" aria-hidden="true">&#10003;</span>' +
        '<div class="pc-body"><b>' + esc(t("push.on")) + "</b><p>" + esc(t("push.onNote")) +
        (push.devices != null ? " " + esc(t("push.devices", { n: push.devices })) : "") + "</p></div>" +
        '<button class="btn btn-ghost btn-sm" type="button" id="pushTest">' + esc(t("push.test")) + "</button>";
    } else if (push.state === "off") {
      inner =
        '<span class="pc-icon" aria-hidden="true">&#9679;</span>' +
        '<div class="pc-body"><b>' + esc(t("push.title")) + "</b><p>" + esc(t("push.lead")) + "</p></div>" +
        '<button class="btn btn-solid btn-sm" type="button" id="pushEnable">' + esc(t("push.enable")) + "</button>";
    } else if (push.state === "working") {
      inner = '<div class="pc-body"><p>' + esc(t("push.working")) + "</p></div>";
    } else if (push.state === "denied") {
      inner = '<div class="pc-body"><b>' + esc(t("push.denied")) + "</b><p>" + esc(t("push.deniedNote")) + "</p></div>";
    } else if (push.state === "offline") {
      inner = '<div class="pc-body"><b>' + esc(t("push.offline")) + "</b><p>" + esc(t("push.offlineNote")) + "</p></div>";
    } else if (push.state === "unsupported") {
      inner = '<div class="pc-body"><b>' + esc(t("push.unsupported")) + "</b><p>" + esc(t("push.unsupportedNote")) + "</p></div>";
    } else {
      inner = '<div class="pc-body"><b>' + esc(t("push.error")) + "</b><p>" + esc(push.error || "") + "</p></div>";
    }
    el.innerHTML = inner;

    var enable = $("#pushEnable");
    if (enable) enable.addEventListener("click", function () {
      if (!window.Notification) { push.state = "unsupported"; renderPushCard(); return; }
      Notification.requestPermission().then(function (perm) {
        if (perm === "granted") subscribeToPush();
        else { push.state = perm === "denied" ? "denied" : "off"; renderPushCard(); }
      });
    });
    var test = $("#pushTest");
    if (test) test.addEventListener("click", function () {
      test.disabled = true;
      test.textContent = t("push.sending");
      fetch("api/test-push", { method: "POST" })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          test.textContent = t("push.testSent", { n: (j && j.sent) || 0 });
          setTimeout(function () { test.disabled = false; test.textContent = t("push.test"); }, 4000);
        })
        .catch(function () { test.disabled = false; test.textContent = t("push.test"); });
    });
  }

  /* ------------------------------------------------------- install prompt -- */
  var installEvent = null;
  function initInstall() {
    var btn = $("#installBtn");
    if (!btn) return;
    window.addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault();
      installEvent = e;
      btn.hidden = false;
    });
    window.addEventListener("appinstalled", function () {
      installEvent = null;
      btn.hidden = true;
    });
    btn.addEventListener("click", function () {
      if (!installEvent) return;
      installEvent.prompt();
      installEvent.userChoice.then(function () { installEvent = null; btn.hidden = true; });
    });
  }

  /* ------------------------------------------------------------- connect -- */

  function renderConnect() {
    var code = $("#payloadCode");
    if (code) {
      var sample = (D.runs && D.runs[0]) || {};
      code.textContent = JSON.stringify({
        panel: sample.panel || "B-02",
        ts: sample.ts || "2026-12-14T09:12:00+02:00",
        area: sample.area || 1.6,
        durationS: sample.durationS || 128,
        soilingBefore: sample.soilingBefore || 40.0,
        soilingAfter: sample.soilingAfter || 6.0,
        cracks: (sample.cracks || []).slice(0, 2),
        health: sample.health || 84,
        rulYears: sample.rulYears || 32.1
      }, null, 2);
    }
    var fields = $("#tblFields");
    if (fields) {
      var rows = t("connect.fields") || [];
      fields.innerHTML = "<tbody>" + rows.map(function (r) {
        return "<tr><td>" + esc(r[0]) + "</td><td>" + esc(r[1]) + "</td><td>" + esc(r[2]) + "</td></tr>";
      }).join("") + "</tbody>";
    }
    var modes = $("#modeList");
    if (modes) {
      var list = t("connect.modes") || [];
      modes.innerHTML = list.map(function (m) { return "<li><b>" + esc(m[0]) + "</b>" + esc(m[1]) + "</li>"; }).join("");
    }
    var steps = $("#notifySteps");
    if (steps) {
      var st = t("connect.notifySteps") || [];
      steps.innerHTML = st.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("");
    }
    var needs = $("#needsList");
    if (needs) {
      var items = t("connect.needs") || [];
      needs.innerHTML = items.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("");
    }
  }

  /* ---------------------------------------------------------------- boot -- */
  function renderAll() {
    applyStaticText();
    renderNav();
    renderStats();
    renderMech();
    renderHardware();
    renderModels();
    renderTables();
    renderLife();
    renderMode();
    renderFeed();
    renderDetail();
    renderConnect();
    renderPushCard();
    drawCharts();
    document.title = "SOLAR IX — " + t("nav." + (currentRoute() === "/" ? "home" : currentRoute().slice(1)));
  }

  var resizeTimer = null;
  window.addEventListener("resize", function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { drawCharts(); drawCrackMap(); renderLife(); }, 140);
  });

  document.addEventListener("DOMContentLoaded", function () {
    var footDate = $("#footDate");
    if (footDate && D.meta) footDate.textContent = D.meta.updated;

    if (isApp) {
      document.body.classList.add("app-mode");
      if (!location.hash || location.hash === "#/" || location.hash === "#") {
        location.replace(location.pathname + location.search + "#/dashboard");
      }
    }

    $("#langBtn").addEventListener("click", function () {
      applyLang(lang === "en" ? "ar" : "en");
    });
    var burger = $("#burger"), nav = $("#nav");
    if (burger) burger.addEventListener("click", function () {
      var open = nav.classList.toggle("open");
      burger.setAttribute("aria-expanded", open ? "true" : "false");
    });
    var simBtn = $("#simBtn");
    if (simBtn) simBtn.addEventListener("click", simulate);

    window.addEventListener("hashchange", renderRoute);
    applyLang(lang);
    renderRoute();
    bootDashboard();
    initPush();
    initInstall();
    initFilter();
    if (new URLSearchParams(location.search).has("demo")) {
      setTimeout(simulate, 900);
    }
  });
})();
