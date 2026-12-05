/* Harmony Verify — the mark, assembling.
 *
 * A single spark, a field of points that finds its own edges, and the Harmony
 * knot resolving out of the mesh in gold. One canvas, no library, no video.
 *
 * The geometry is the real logo. assets/img/mark.svg is drawn once to an
 * offscreen canvas and its alpha channel sampled, so the points land on the
 * actual stroke rather than on a shape traced by hand. Change the logo and this
 * follows it.
 *
 * It runs once and stops. A loop would mean a canvas repainting for as long as
 * the tab is open, which is a real cost for an ornament; the animation resolves,
 * cancels its frame loop and leaves the finished mark on screen. A replay
 * control is there for anyone who wants to watch it again.
 *
 * Reduced motion gets the settled frame immediately — no spark, no travel, no
 * sweep. Not a degraded version: the same final image, arrived at directly.
 */
(function () {
  "use strict";

  var stage = document.querySelector("[data-logomark]");
  if (!stage) return;

  var canvas = stage.querySelector("canvas");
  var button = stage.querySelector("[data-logomark-replay]");
  if (!canvas) return;

  var ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  var GOLD = "212, 175, 55";
  var GOLD_LIGHT = "240, 214, 128";

  /* Timeline, in seconds. Each phase overlaps the next so nothing starts from
     a standstill. */
  var T = {
    spark: [0.0, 0.7],
    scatter: [0.45, 1.7],
    mesh: [1.1, 4.4],
    converge: [2.1, 4.1],
    resolve: [3.6, 5.0],
    sweep: [4.6, 5.8],
    end: 6.0,
  };

  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");

  var points = [];
  var targets = [];
  var logo = null;
  var ready = false;
  var raf = null;
  var startedAt = 0;
  var dpr = 1;
  var W = 0;
  var H = 0;
  var played = false;

  /* --- Geometry from the real mark --------------------------------------- */

  /** Sample the drawn logo's alpha on a grid; every lit cell becomes a target. */
  function sampleTargets(img, w, h) {
    var off = document.createElement("canvas");
    var scale = Math.min(w, h) * 0.62;
    off.width = Math.max(1, Math.round(scale));
    off.height = Math.max(1, Math.round(scale));
    var octx = off.getContext("2d", { willReadFrequently: true });
    if (!octx) return [];
    octx.drawImage(img, 0, 0, off.width, off.height);

    var data;
    try {
      data = octx.getImageData(0, 0, off.width, off.height).data;
    } catch (e) {
      return []; // readback refused; the mark still draws, just without points
    }

    var step = Math.max(2, Math.round(off.width / 74));
    var found = [];
    for (var y = 0; y < off.height; y += step) {
      for (var x = 0; x < off.width; x += step) {
        if (data[(y * off.width + x) * 4 + 3] > 110) {
          found.push({
            x: (x / off.width - 0.5) * scale + w / 2,
            y: (y / off.height - 0.5) * scale + h / 2,
          });
        }
      }
    }
    return found;
  }

  function build() {
    targets = logo ? sampleTargets(logo, W, H) : [];
    points = targets.map(function (t, i) {
      var a = (i / Math.max(1, targets.length)) * Math.PI * 2 + Math.random() * 0.9;
      var r = Math.min(W, H) * (0.34 + Math.random() * 0.42);
      return {
        // where it drifts in from
        sx: W / 2 + Math.cos(a) * r,
        sy: H / 2 + Math.sin(a) * r * 0.78,
        tx: t.x,
        ty: t.y,
        x: W / 2,
        y: H / 2,
        // staggered so the field does not arrive as one block
        delay: Math.random() * 0.55,
        twinkle: Math.random() * Math.PI * 2,
        size: 0.7 + Math.random() * 1.1,
      };
    });
  }

  /* --- Easing -------------------------------------------------------------- */

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  /** Progress through a [start, end] window, 0–1. */
  function at(now, span) {
    return clamp01((now - span[0]) / (span[1] - span[0]));
  }

  var easeOut = function (t) {
    return 1 - Math.pow(1 - t, 3);
  };
  var easeInOut = function (t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  };

  /* --- Painting ------------------------------------------------------------ */

  function paint(now) {
    ctx.clearRect(0, 0, W, H);

    var cx = W / 2;
    var cy = H / 2;
    var minSide = Math.min(W, H);

    // 1. The spark the whole thing grows out of.
    var spark = at(now, T.spark);
    if (spark > 0 && now < T.mesh[1]) {
      var fade = now < T.scatter[1] ? 1 : clamp01(1 - (now - T.scatter[1]) / 1.2);
      var sr = minSide * (0.012 + easeOut(spark) * 0.1);
      var g = ctx.createRadialGradient(cx, cy, 0, cx, cy, sr);
      g.addColorStop(0, "rgba(" + GOLD_LIGHT + "," + 0.55 * fade * easeOut(spark) + ")");
      g.addColorStop(1, "rgba(" + GOLD + ",0)");
      ctx.fillStyle = g;
      ctx.fillRect(cx - sr, cy - sr, sr * 2, sr * 2);
    }

    // 2. Points travel from the scatter ring to the mark.
    var conv = easeInOut(at(now, T.converge));
    var scatter = at(now, T.scatter);
    var meshFade = at(now, T.mesh);
    var resolve = at(now, T.resolve);

    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      var appear = clamp01((scatter - p.delay) / Math.max(0.05, 1 - p.delay));
      if (appear <= 0) continue;
      var k = clamp01((conv - p.delay * 0.25) / Math.max(0.05, 1 - p.delay * 0.25));
      p.x = p.sx + (p.tx - p.sx) * easeInOut(k);
      p.y = p.sy + (p.ty - p.sy) * easeInOut(k);
      p.a = appear * (1 - resolve * 0.82);
    }

    // 3. The mesh: short links between neighbours, densest while they converge.
    if (meshFade > 0 && resolve < 1) {
      var link = minSide * (0.16 - 0.08 * conv);
      var linkAlpha = 0.5 * (1 - resolve) * easeOut(meshFade);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (var a1 = 0; a1 < points.length; a1 += 2) {
        var p1 = points[a1];
        if (!p1.a) continue;
        for (var b = a1 + 2; b < Math.min(points.length, a1 + 26); b += 2) {
          var p2 = points[b];
          if (!p2.a) continue;
          var dx = p1.x - p2.x;
          var dy = p1.y - p2.y;
          if (dx * dx + dy * dy > link * link) continue;
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
        }
      }
      ctx.strokeStyle = "rgba(" + GOLD + "," + linkAlpha * 0.5 + ")";
      ctx.stroke();
    }

    // 4. The points themselves.
    for (var j = 0; j < points.length; j++) {
      var q = points[j];
      if (!q.a) continue;
      var tw = 0.65 + 0.35 * Math.sin(now * 2.4 + q.twinkle);
      ctx.fillStyle = "rgba(" + GOLD_LIGHT + "," + q.a * tw * 0.9 + ")";
      ctx.fillRect(q.x - q.size / 2, q.y - q.size / 2, q.size, q.size);
    }

    // 5. The mark itself, fading up through the settling points.
    if (logo && resolve > 0) {
      var side = minSide * 0.62;
      ctx.save();
      ctx.globalAlpha = easeOut(resolve);
      ctx.shadowColor = "rgba(" + GOLD + ",0.5)";
      ctx.shadowBlur = minSide * 0.05 * easeOut(resolve);
      ctx.drawImage(logo, cx - side / 2, cy - side / 2, side, side);
      ctx.restore();
    }

    // 6. One light sweep across the finished mark, then nothing.
    var sweep = at(now, T.sweep);
    if (sweep > 0 && sweep < 1) {
      var band = minSide * 0.42;
      var travel = -band + (W + band * 2) * easeInOut(sweep);
      var lg = ctx.createLinearGradient(travel - band, 0, travel + band, H);
      lg.addColorStop(0, "rgba(" + GOLD_LIGHT + ",0)");
      lg.addColorStop(0.5, "rgba(" + GOLD_LIGHT + "," + 0.16 * Math.sin(sweep * Math.PI) + ")");
      lg.addColorStop(1, "rgba(" + GOLD_LIGHT + ",0)");
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = lg;
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = "source-over";
    }
  }

  /** The finished image, with no timeline behind it. */
  function paintSettled() {
    ctx.clearRect(0, 0, W, H);
    if (!logo) return;
    var minSide = Math.min(W, H);
    var side = minSide * 0.62;
    ctx.save();
    ctx.shadowColor = "rgba(" + GOLD + ",0.5)";
    ctx.shadowBlur = minSide * 0.05;
    ctx.drawImage(logo, (W - side) / 2, (H - side) / 2, side, side);
    ctx.restore();
  }

  /* --- Running ------------------------------------------------------------- */

  function frame(ts) {
    if (!startedAt) startedAt = ts;
    var now = (ts - startedAt) / 1000;
    paint(now);
    if (now < T.end) {
      raf = window.requestAnimationFrame(frame);
    } else {
      raf = null;
      paintSettled();
      stage.dataset.state = "settled";
    }
  }

  function stop() {
    if (raf) window.cancelAnimationFrame(raf);
    raf = null;
  }

  function play() {
    if (!ready) return;
    stop();
    startedAt = 0;
    played = true;
    stage.dataset.state = "playing";
    raf = window.requestAnimationFrame(frame);
  }

  function settle() {
    stop();
    played = true;
    paintSettled();
    stage.dataset.state = "settled";
  }

  /* --- Size ---------------------------------------------------------------- */

  function resize() {
    var rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    // Capped at 2: a 3x buffer on a phone is four times the fill rate for no
    // visible gain on a shape this soft.
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = rect.width;
    H = rect.height;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = W + "px";
    canvas.style.height = H + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    build();
    if (stage.dataset.state === "settled" || !played) paintSettled();
  }

  /* --- Boot ---------------------------------------------------------------- */

  var img = new Image();
  img.decoding = "async";
  img.addEventListener("load", function () {
    logo = img;
    ready = true;
    resize();

    if (reduced && reduced.matches) {
      settle();
      return;
    }

    // Play when it is actually on screen, once.
    if (!("IntersectionObserver" in window)) {
      play();
      return;
    }
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting || played) return;
          io.disconnect();
          play();
        });
      },
      { threshold: 0.4 }
    );
    io.observe(stage);
  });
  img.addEventListener("error", function () {
    // No mark, no animation. The caption still describes it and nothing breaks.
    stage.dataset.state = "unavailable";
  });
  img.src = stage.dataset.logomark || "assets/img/mark.svg";

  if (button) {
    button.addEventListener("click", function () {
      if (!ready) return;
      play();
    });
  }

  var resizeTimer = null;
  window.addEventListener("resize", function () {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resize, 160);
  });

  // A canvas painting behind a hidden tab is pure waste.
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) stop();
    else if (stage.dataset.state === "playing") play();
  });
})();
