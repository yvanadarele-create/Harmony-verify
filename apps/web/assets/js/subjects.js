/* Harmony Verify: what goes under examination.
 *
 * Four objects, built as solids with an inside: a chest, an airliner, a bridge
 * and a bank. Nothing here is a picture. Every piece is a closed surface with a
 * density, and instrument.js adds up how much material each line of sight passes
 * through, which is what an X-ray does. Turn the object and bones slide over
 * each other the way they really would.
 *
 * The chest is drawn from general anatomy. It is nobody's scan.
 *
 * Each builder returns { v, ix }: v holds x, y, z, density for every vertex.
 * A hollow is a second surface inside the first with the density taken off.
 */
(function () {
  "use strict";

  function solid() {
    var v = [], ix = [];

    /* Adds a grid of points wrapped round one way, closed at both ends. */
    function wrap(rows, dens) {
      var base = v.length / 4, n = rows[0].length, m = rows.length, start = ix.length;
      rows.forEach(function (r) { r.forEach(function (p) { v.push(p[0], p[1], p[2], dens); }); });
      function mid(r) { return [0, 1, 2].map(function (k) { return r.reduce(function (s, p) { return s + p[k]; }, 0) / n; }); }
      var a = mid(rows[0]), b = mid(rows[m - 1]), ia = v.length / 4, ib = ia + 1;
      v.push(a[0], a[1], a[2], dens, b[0], b[1], b[2], dens);
      for (var i = 0; i < m - 1; i++) for (var j = 0; j < n; j++) {
        var p = base + i * n + j, q = base + i * n + (j + 1) % n;
        ix.push(p, p + n, q, q, p + n, q + n);
      }
      for (j = 0; j < n; j++) {
        ix.push(ia, base + j, base + (j + 1) % n);
        ix.push(ib, base + (m - 1) * n + (j + 1) % n, base + (m - 1) * n + j);
      }
      // Outside must face out, or thickness would come out negative.
      var vol = 0;
      for (i = start; i < ix.length; i += 3) {
        var A = ix[i] * 4, B = ix[i + 1] * 4, C = ix[i + 2] * 4;
        vol += v[A] * (v[B + 1] * v[C + 2] - v[B + 2] * v[C + 1]) - v[A + 1] * (v[B] * v[C + 2] - v[B + 2] * v[C]) + v[A + 2] * (v[B] * v[C + 1] - v[B + 1] * v[C]);
      }
      if (vol < 0) for (i = start; i < ix.length; i += 3) { var t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; }
    }

    /* A rod along a path. a: half-height, b: half-width, each a number or a
       function of how far along. up says which way the height points. */
    function tube(path, a, b, dens, sides, up) {
      up = up || [0, 1, 0];
      function at(f, t) { return typeof f === "function" ? f(t) : f; }
      var n = path.length;
      wrap(path.map(function (p, i) {
        var q = path[Math.min(n - 1, i + 1)], o = path[Math.max(0, i - 1)];
        var t = unit([q[0] - o[0], q[1] - o[1], q[2] - o[2]]), d = up[0] * t[0] + up[1] * t[1] + up[2] * t[2];
        var A = unit([up[0] - t[0] * d, up[1] - t[1] * d, up[2] - t[2] * d]);
        var B = [t[1] * A[2] - t[2] * A[1], t[2] * A[0] - t[0] * A[2], t[0] * A[1] - t[1] * A[0]], s = i / (n - 1), row = [];
        for (var j = 0; j < sides; j++) {
          var w = j / sides * Math.PI * 2, c = Math.cos(w) * at(a, s), e = Math.sin(w) * at(b, s);
          row.push([p[0] + A[0] * c + B[0] * e, p[1] + A[1] * c + B[1] * e, p[2] + A[2] * c + B[2] * e]);
        }
        return row;
      }), dens);
    }
    /* A bone: hard outside, softer within. */
    function bone(path, a, b, dens, sides, up, wall) {
      wall = wall || 0.68;
      function thin(f) { return function (t) { return (typeof f === "function" ? f(t) : f) * wall; }; }
      tube(path, a, b, dens, sides, up);
      tube(path, thin(a), thin(b), -dens * 0.62, sides, up);
    }
    /* A rounded body. e below 1 squares its shoulders; tilt leans it in plan. */
    function blob(c, r, dens, n, tilt, e) {
      var rows = [], k = e || 1, ct = Math.cos(tilt || 0), st = Math.sin(tilt || 0);
      function pw(x) { return Math.sign(x) * Math.pow(Math.abs(x), k); }
      for (var i = 1; i < n; i++) {
        var f = i / n * Math.PI, row = [];
        for (var j = 0; j < n * 2; j++) {
          var g = j / n * Math.PI, x = pw(Math.sin(f)) * pw(Math.cos(g)) * r[0], y = pw(Math.cos(f)) * r[1], z = pw(Math.sin(f)) * pw(Math.sin(g)) * r[2];
          row.push([c[0] + x * ct - y * st, c[1] + x * st + y * ct, c[2] + z]);
        }
        rows.push(row);
      }
      wrap(rows, dens);
    }
    function box(c, h, dens) {
      var r = function (y) { return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(function (q) { return [c[0] + q[0] * h[0], y, c[2] + q[1] * h[2]]; }); };
      wrap([r(c[1] - h[1]), r(c[1] + h[1])], dens);
    }
    return {
      tube: tube, bone: bone, blob: blob, box: box, wrap: wrap,
      done: function () { return { v: new Float32Array(v), ix: new Uint32Array(ix) }; }
    };
  }

  function unit(v) { var l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
  function run(n, f) { var o = []; for (var i = 0; i <= n; i++) o.push(f(i / n)); return o; }
  function mix(a, b, t) { return a + (b - a) * t; }
  function ease(t) { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); }
  /* The same scatter every time: nothing here may change between two visits. */
  function dice(seed) { return function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }; }

  /* --- The chest. Seen from the front, so its left is on the right. ---------- */
  function chest() {
    var s = solid(), i;

    // Soft tissue, and the air that takes its place.
    s.blob([0, -0.10, 0], [1.16, 1.75, 0.66], 0.36, 26, 0, 0.72);
    s.tube(run(8, function (t) { return [0, mix(0.95, 1.6, t), -0.05]; }), 0.27, 0.27, 0.5, 20, [0, 0, 1]);
    [-1, 1].forEach(function (d) {
      s.blob([d * 1.02, 0.98, -0.05], [0.42, 0.34, 0.30], 0.42, 16, d * -0.5);
      var tall = d < 0 ? 0.86 : 0.90;
      s.blob([d * 0.455, 0.16, 0.0], [0.415, tall, 0.48], -0.315, 26, d * 0.10, 0.86);
    });
    // The diaphragm: two domes, the liver's side a little higher.
    s.blob([-0.47, -1.18, 0.02], [0.53, 0.62, 0.52], 0.30, 22);
    s.blob([0.47, -1.27, 0.02], [0.52, 0.60, 0.52], 0.26, 22);
    // Heart, great vessels, and the airway down the middle.
    s.blob([0.19, -0.30, 0.16], [0.43, 0.33, 0.30], 0.50, 22, -0.62);
    s.blob([0.02, -0.12, 0.10], [0.24, 0.42, 0.26], 0.55, 18);
    s.blob([0.115, 0.43, 0.02], [0.115, 0.12, 0.16], 0.95, 14);
    s.blob([-0.02, 0.46, 0.0], [0.15, 0.40, 0.18], 0.45, 16);
    s.tube(run(10, function (t) { return [0.012, mix(1.35, 0.42, t), -0.02]; }), 0.056, 0.052, -1.7, 12, [0, 0, 1]);
    s.tube(run(8, function (t) { return [mix(0.0, -0.21, t), mix(0.43, 0.20, t), -0.03]; }), 0.042, 0.042, -1.3, 10, [0, 0, 1]);
    s.tube(run(8, function (t) { return [mix(0.02, 0.26, t), mix(0.43, 0.22, t), -0.03]; }), 0.038, 0.038, -1.3, 10, [0, 0, 1]);

    // Vessels branch out from the root of each lung and thin as they go.
    var r = dice(4177);
    [-1, 1].forEach(function (d) {
      [1.35, 0.95, 0.45, 0.02, -0.42, -0.85, -1.2].forEach(function (a) {
        (function grow(p, dir, w, left) {
          var len = 0.12 + w * 3.6 + r() * 0.06, bend = (r() - 0.5) * 0.5, path = [];
          for (var k = 0; k <= 5; k++) {
            var q = dir + bend * k / 5;
            path.push([p[0] + d * Math.cos(q) * len * k / 5, p[1] + Math.sin(q) * len * k / 5, p[2]]);
          }
          var e = path[5], x = (Math.abs(e[0]) - 0.455) / 0.40, y = (e[1] - 0.12) / 0.84;
          if (x * x + y * y > 1) return;
          s.tube(path, function (t) { return w * (1 - t * 0.35); }, function (t) { return w * (1 - t * 0.35); }, 3.3, 6, [0, 0, 1]);
          if (left) [-1, 1].forEach(function (side) { grow([e[0], e[1], e[2] + (r() - 0.5) * 0.12], dir + bend + side * (0.26 + r() * 0.42), w * (0.56 + r() * 0.16), left - 1); });
        })([d * 0.16, mix(0.02, 0.24, (a + 1.2) / 2.5), -0.02], a, 0.034, 5);
      });
      s.blob([d * 0.20, 0.13, -0.02], [0.085, 0.15, 0.09], 1.1, 12, d * -0.2);
    });

    // The spine.
    for (i = 0; i < 15; i++) {
      var y = 1.30 - i * 0.185, w = mix(0.095, 0.150, i / 14), z = -0.34 - 0.08 * Math.sin(i / 14 * Math.PI);
      s.bone([[0, y - 0.072, z], [0, y - 0.055, z], [0, y, z], [0, y + 0.055, z], [0, y + 0.072, z]],
        function (t) { return 0.11 * (1 - 0.10 * Math.sin(t * Math.PI)); }, (function (q) { return function (t) { return q * (1 - 0.13 * Math.sin(t * Math.PI)); }; })(w), 2.6, 18, [0, 0, 1], 0.86);
      [-1, 1].forEach(function (d) {
        s.tube([[d * w * 0.55, y + 0.02, z - 0.08], [d * w * 0.58, y + 0.02, z - 0.17]], 0.034, 0.022, 4.2, 10);
        s.bone(run(4, function (t) { return [d * mix(0.05, 0.21, t), y + 0.01 + t * 0.02, z - 0.15 - t * 0.04]; }), 0.028, 0.026, 2.6, 8);
      });
      s.tube([[0, y - 0.01, z - 0.15], [0, y - 0.10, z - 0.30]], 0.018, 0.045, 4.4, 8, [0, 0, 1]);
    }

    // Twelve pairs of ribs: round the back nearly level, down across the front.
    var wide = [0.40, 0.58, 0.72, 0.82, 0.885, 0.93, 0.955, 0.96, 0.94, 0.90, 0.80, 0.62];
    var end = [2.55, 2.55, 2.5, 2.45, 2.42, 2.36, 2.28, 2.16, 2.02, 1.86, 1.45, 1.10];
    for (i = 0; i < 12; i++) [-1, 1].forEach(function (d) {
      var top = 1.10 - i * 0.170, fall = mix(0.20, 0.80, Math.min(1, i / 7)), W = wide[i], E = end[i];
      s.bone(run(40, function (t) {
        var a = t * E, x = Math.pow(Math.sin(Math.min(a, 3.1)), 0.82) * W;
        return [d * (0.10 + Math.max(0, x) * (1 - 0.10 * (W > 0.5 ? 1 : 0))), top + 0.05 * Math.sin(Math.min(1, t * 3) * Math.PI) - fall * ease(a / 2.7), -0.50 * Math.cos(a) * (0.75 + 0.25 * W) - 0.02];
      }), function (t) { return mix(0.030, 0.041, t) + 0.004 * Math.sin(i); }, 0.017, 4.6, 10, [0, 1, 0], 0.66);
    });

    // Shoulders: collar bones, shoulder blades, the tops of the arms.
    [-1, 1].forEach(function (d) {
      s.bone(run(24, function (t) { return [d * mix(0.09, 1.02, t), 0.985 + 0.05 * Math.sin(t * 2.6) + t * 0.10, 0.46 - 0.40 * t + 0.09 * Math.sin(t * Math.PI * 1.9)]; }),
        function (t) { return 0.040 + 0.018 * Math.pow(Math.abs(t - 0.5) * 2, 3); }, 0.036, 3.4, 12, [0, 1, 0], 0.70);
      var A = [d * 0.74, 0.92, -0.52], B = [d * 0.90, 0.02, -0.52], C = [d * 1.05, 0.80, -0.38];
      [[A, B, 0.015], [B, C, 0.026], [[d * 0.76, 0.76, -0.56], [d * 1.10, 1.04, -0.30], 0.026]].forEach(function (e) {
        s.bone(run(10, function (t) { return [mix(e[0][0], e[1][0], t) + d * 0.02 * Math.sin(t * Math.PI), mix(e[0][1], e[1][1], t), mix(e[0][2], e[1][2], t)]; }), e[2], e[2], 3.4, 8, [0, 0, 1]);
      });
      s.wrap(run(12, function (t) {
        var l = mix(A[0], B[0], t), q = mix(C[0], B[0], t), h = mix(0.90, 0.03, t);
        return [[l, h, -0.525], [q, h, -0.44], [q, h, -0.425], [l, h, -0.51]];
      }), 1.7);
      s.blob([d * 1.20, 0.90, -0.12], [0.150, 0.155, 0.15], 1.5, 16);
      s.blob([d * 1.20, 0.90, -0.12], [0.10, 0.105, 0.10], -0.5, 16);
      s.bone(run(10, function (t) { return [d * mix(1.23, 1.34, t), mix(0.84, -0.4, t), -0.10]; }), 0.082, 0.082, 3.0, 14, [0, 0, 1], 0.66);
    });
    s.bone([[0, 0.92, 0.50], [0, 0.78, 0.53], [0, 0.3, 0.56], [0, 0.02, 0.55]], 0.022, function (t) { return mix(0.12, 0.07, t); }, 0.9, 12, [0, 0, 1]);

    // The thing worth a second look.
    s.blob([-0.50, -0.23, 0.06], [0.070, 0.064, 0.070], 3.4, 12, 0.4);
    s.blob([-0.53, -0.20, 0.06], [0.100, 0.085, 0.080], 1.0, 12, 0.7);
    return s.done();
  }

  /* --- An airliner from above, nose up. ----------------------------------------- */
  function airliner() {
    var s = solid(), i;
    function skin(t) { return 0.150 * Math.pow(Math.min(1, Math.sin(Math.min(1, t * 5.2) * Math.PI / 2)), 0.62) * (t > 0.66 ? 1 - 0.86 * Math.pow((t - 0.66) / 0.34, 1.4) : 1); }
    var body = run(60, function (t) { return [0, 1.12 - 2.26 * t, 0.02 * t]; });
    s.tube(body, skin, skin, 1.0, 28, [0, 0, 1]);
    s.tube(body, function (t) { return skin(t) * 0.93; }, function (t) { return skin(t) * 0.93; }, -0.86, 28, [0, 0, 1]);
    // Hoops and the cabin floor, then rows of seats.
    for (i = 3; i < 56; i++) {
      var t = i / 58, y = 1.12 - 2.26 * t, R = skin(t) * 0.955;
      s.tube(run(28, function (u) { return [Math.cos(u * Math.PI * 2) * R, y, Math.sin(u * Math.PI * 2) * R]; }), 0.0065, 0.0065, 7, 5);
    }
    s.box([0, 0.12, 0.02], [0.118, 0.82, 0.004], 5);
    for (i = 0; i < 30; i++) [-1, 1].forEach(function (d) { s.box([d * 0.064, 0.80 - i * 0.046, 0.05], [0.040, 0.011, 0.022], 3.2); });
    // A wing: skin, two spars, ribs across, tanks inside.
    function wing(root, tip, cr, ct, z, thick, n) {
      [-1, 1].forEach(function (d) {
        function sec(t, k) {
          var x = d * mix(root[0], tip[0], t), y0 = mix(root[1], tip[1], t), c = mix(cr, ct, Math.pow(t, 0.8)), h = mix(thick, thick * 0.35, t);
          return run(15, function (u) { return u; }).slice(0, 15).map(function (u, j) {
            var a = j / 15 * Math.PI * 2;
            return [x, y0 - c * (0.5 - 0.5 * Math.cos(a)) * k - c * (1 - k) / 2, z + t * 0.06 + Math.sin(a) * h * k * (1 - 0.45 * (0.5 - 0.5 * Math.cos(a)))];
          });
        }
        s.wrap(run(16, function (t) { return sec(t, 1); }), 2.6);
        s.wrap(run(16, function (t) { return sec(t, 0.90); }), -2.0);
        [0.16, 0.62].forEach(function (f) {
          s.tube(run(16, function (t) { return [d * mix(root[0], tip[0], t), mix(root[1], tip[1], t) - mix(cr, ct, Math.pow(t, 0.8)) * f, z + t * 0.06]; }), 0.011, function (t) { return mix(thick, thick * 0.4, t); }, 6, 6, [0, 1, 0]);
        });
        for (var i = 1; i < n; i++) {
          var t = i / n, x = d * mix(root[0], tip[0], t), y0 = mix(root[1], tip[1], t), c = mix(cr, ct, Math.pow(t, 0.8));
          s.tube([[x, y0 - c * 0.06, z + t * 0.06], [x, y0 - c * 0.94, z + t * 0.06]], 0.0045, mix(thick, thick * 0.4, t) * 0.8, 6.5, 6, [1, 0, 0]);
        }
      });
    }
    wing([0.10, 0.34], [1.00, -0.34], 0.50, 0.12, -0.05, 0.036, 17);
    wing([0.03, -0.80], [0.40, -1.02], 0.24, 0.10, 0.05, 0.018, 7);
    s.wrap(run(8, function (t) {
      var c = mix(0.30, 0.13, t), y = mix(-0.74, -1.0, t);
      return [[-0.012, y, 0.05 + t * 0.42], [0.012, y, 0.05 + t * 0.42], [0.012, y - c, 0.05 + t * 0.42], [-0.012, y - c, 0.05 + t * 0.42]];
    }), 3.5);
    // Engines: a nacelle, the fan, and the core behind it.
    [-1, 1].forEach(function (d) {
      var x = d * 0.36, line = run(14, function (t) { return [x, 0.36 - t * 0.36, -0.15]; });
      function n(t) { return 0.074 * (1 - 0.28 * t * t); }
      s.tube(line, n, n, 3.0, 20, [0, 0, 1]);
      s.tube(line, function (t) { return n(t) * 0.86; }, function (t) { return n(t) * 0.86; }, -2.9, 20, [0, 0, 1]);
      s.tube(run(10, function (t) { return [x, 0.33 - t * 0.33, -0.15]; }), function (t) { return 0.012 + 0.030 * Math.sin(Math.min(1, t * 1.25) * Math.PI); }, function (t) { return 0.012 + 0.030 * Math.sin(Math.min(1, t * 1.25) * Math.PI); }, 9, 14, [0, 0, 1]);
      for (var k = 0; k < 5; k++) s.tube([[x, 0.315 - k * 0.045, -0.15], [x, 0.307 - k * 0.045, -0.15]], 0.060 - k * 0.006, 0.060 - k * 0.006, 13, 18, [0, 0, 1]);
      s.tube([[x, 0.22, -0.10], [x, 0.02, -0.06]], 0.02, 0.012, 5, 8, [0, 0, 1]);
    });
    return s.done();
  }

  /* --- A cable-stayed bridge, looking along the road to its tower. ----------------- */
  function bridge() {
    var s = solid(), i;
    function leg(d, k) {
      return [[d * 0.60, -1.22, 0], [d * 0.60, -0.62, 0], [d * 0.44, -0.10, 0], [d * 0.13, 0.62, 0], [d * 0.075, 0.95, 0], [d * 0.075, 1.12, 0]].map(function (p) { return p; });
    }
    [-1, 1].forEach(function (d) {
      s.tube(leg(d), function (t) { return mix(0.095, 0.060, t); }, function (t) { return mix(0.080, 0.050, t); }, 1.7, 4, [0, 0, 1]);
      s.tube(leg(d), function (t) { return mix(0.070, 0.042, t); }, function (t) { return mix(0.055, 0.032, t); }, -1.35, 4, [0, 0, 1]);
      // Steel in the concrete.
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(function (q) {
        s.tube(leg(d).map(function (p) { return [p[0] + q[0] * 0.040, p[1], p[2] + q[1] * 0.045]; }), 0.0055, 0.0055, 16, 5, [0, 0, 1]);
      });
      for (i = 0; i < 46; i++) {
        var y = -1.18 + i * 0.049, x = y < -0.62 ? 0.60 : y < -0.10 ? mix(0.60, 0.44, (y + 0.62) / 0.52) : y < 0.62 ? mix(0.44, 0.13, (y + 0.10) / 0.72) : y < 0.95 ? mix(0.13, 0.075, (y - 0.62) / 0.33) : 0.075;
        s.box([d * x, y, 0], [0.052, 0.0035, 0.056], 3.4);
      }
      s.box([d * 0.60, -1.24, 0], [0.17, 0.07, 0.17], 1.4);
      for (i = 0; i < 3; i++) s.bone([[d * (0.50 + i * 0.10), -1.30, 0], [d * (0.50 + i * 0.10), -1.70, 0]], 0.034, 0.034, 3, 10, [0, 0, 1]);
    });
    s.box([0, -0.60, 0], [0.62, 0.045, 0.060], 1.5);
    s.box([0, 0.66, 0], [0.12, 0.035, 0.05], 1.6);
    s.box([0, 1.10, 0], [0.10, 0.03, 0.05], 1.6);
    // The deck runs towards us and away, on a truss you can see through.
    var L = 1.5;
    s.box([0, -0.43, 0], [0.50, 0.014, L], 0.42);
    s.box([0, -0.43, 0], [0.012, 0.030, L], 1.4);
    [-1, 1].forEach(function (d) {
      s.box([d * 0.49, -0.40, 0], [0.012, 0.045, L], 0.9);
      s.box([d * 0.30, -0.47, 0], [0.010, 0.035, L], 0.9);
      // Cables, from the tower head to the edges of the road, front and back.
      for (i = 0; i < 9; i++) [-1, 1].forEach(function (f) {
        s.tube([[d * 0.075, 1.06 - i * 0.052, 0], [d * 0.49, -0.40, f * (1.46 - i * 0.145)]], 0.0055, 0.0055, 15, 5, [1, 0, 0]);
      });
    });
    for (i = 0; i <= 14; i++) {
      var z = -L + i * L / 7;
      s.box([0, -0.475, z], [0.49, 0.012, 0.010], 5);
      if (i < 14) [-1, 1].forEach(function (d) { s.tube([[-0.48 * d, -0.475, z], [0.48 * d, -0.475, z + L / 7]], 0.006, 0.006, 8, 5); });
    }
    return s.done();
  }

  /* --- A bank: columns outside, a vault inside. --------------------------------------- */
  function bank() {
    var s = solid(), i;
    for (i = 0; i < 5; i++) s.box([0, -1.10 + i * 0.055, 0.02], [0.98 - i * 0.035, 0.0275, 0.62 - i * 0.04], 0.5);
    for (i = 0; i < 6; i++) [0.42, -0.42].forEach(function (z) {
      var x = -0.75 + i * 0.30;
      s.tube(run(12, function (t) { return [x, mix(-0.80, 0.36, t), z]; }), function (t) { return 0.070 * (1 - 0.16 * t) + 0.004 * Math.sin(t * Math.PI); }, function (t) { return 0.070 * (1 - 0.16 * t) + 0.004 * Math.sin(t * Math.PI); }, 2.2, 20, [0, 0, 1]);
      s.tube(run(12, function (t) { return [x, mix(-0.80, 0.36, t), z]; }), 0.044, 0.044, -1.5, 16, [0, 0, 1]);
      for (var k = 0; k < 4; k++) { var a = k * Math.PI / 2 + 0.78; s.tube([[x + Math.cos(a) * 0.05, -0.8, z + Math.sin(a) * 0.05], [x + Math.cos(a) * 0.044, 0.36, z + Math.sin(a) * 0.044]], 0.004, 0.004, 14, 5, [0, 0, 1]); }
      s.box([x, -0.835, z], [0.095, 0.035, 0.095], 1.6);
      s.box([x, 0.395, z], [0.095, 0.035, 0.095], 1.6);
    });
    s.box([0, 0.48, 0], [0.92, 0.050, 0.54], 0.62);
    s.box([0, 0.555, 0], [0.97, 0.022, 0.58], 0.8);
    // The roof is hollow, on trusses.
    function gable(k, dens) {
      s.wrap([0.57, -0.57].map(function (z) { return [[-0.97 * k, 0.60 + (1 - k) * 0.12, z * k], [0.97 * k, 0.60 + (1 - k) * 0.12, z * k], [0, 0.60 + 0.42 * k + (1 - k) * 0.12, z * k]]; }), dens);
    }
    gable(1, 1.15); gable(0.88, -0.95);
    [-0.45, 0, 0.45].forEach(function (z) {
      [[-0.80, 0, 0.60, 0.94], [0.80, 0, 0.60, 0.94], [-0.4, -0.4, 0.62, 0.84], [0.4, 0.4, 0.62, 0.84], [0, 0, 0.62, 0.98], [-0.4, 0, 0.62, 0.96], [0.4, 0, 0.62, 0.96]].forEach(function (b) {
        s.tube([[b[0], b[2], z], [b[1], b[3], z]], 0.010, 0.010, 7, 5, [0, 0, 1]);
      });
    });
    // The vault: a thick box, a round door with its bolts, and what it keeps.
    s.box([0, -0.42, -0.02], [0.40, 0.36, 0.26], 1.3);
    s.box([0, -0.42, -0.02], [0.33, 0.29, 0.20], -1.25);
    function disc(r, z0, z1, dens) { s.tube([[0, -0.42, z0], [0, -0.42, z1]], r, r, dens, 36, [0, 1, 0]); }
    disc(0.235, 0.22, 0.32, 2.6); disc(0.200, 0.235, 0.32, -1.9); disc(0.050, 0.22, 0.36, 5);
    for (i = 0; i < 12; i++) {
      var a = i / 12 * Math.PI * 2, c = Math.cos(a), n = Math.sin(a);
      s.tube([[c * 0.05, -0.42 + n * 0.05, 0.28], [c * 0.255, -0.42 + n * 0.255, 0.28]], 0.012, 0.012, 9, 8, [0, 0, 1]);
    }
    return s.done();
  }

  window.HarmonySubjects = { chest: chest, airliner: airliner, bridge: bridge, bank: bank };
})();
