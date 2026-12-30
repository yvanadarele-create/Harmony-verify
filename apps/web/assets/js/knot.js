/* Harmony Verify: the knot.
 *
 * The company's mark, made solid. One closed ribbon, woven over and under itself
 * into the four loops of the logo. It is steel until it has been checked and
 * gold once it has, so the object says what the product does.
 *
 *   <div data-knot="hero">     ties itself on load, turns gold, turns as you leave
 *   <div data-knot="checks">   one seventh of the ribbon is gold: the open question
 *   <div data-knot="vision">   starts close on the metal, pulls back as you scroll
 *
 * Each stage holds a <canvas>, an <img> that stands in when there is no WebGL2,
 * and optionally a [data-knot-spot] saying where in the canvas the knot sits.
 *
 * Written straight against WebGL2 with no library: the security policy allows
 * scripts from this origin only, and one ribbon does not need an engine. It
 * draws only while on screen. With reduced motion it draws the finished state.
 */
(function () {
  "use strict";

  var stages = document.querySelectorAll("[data-knot]");
  if (!stages.length) return;

  var still = window.matchMedia("(prefers-reduced-motion: reduce)");
  var SEG = 440;        // steps along the ribbon
  var DIST = 11;        // camera distance, in knot units (the knot is ~4.5 wide)
  var LIGHT = [-0.42, 0.62, 0.66];

  /* --- Shaders ------------------------------------------------------------ */

  var VERT =
    "#version 300 es\n" +
    "layout(location=0) in vec3 p;layout(location=1) in vec3 n;layout(location=2) in vec3 t;layout(location=3) in vec3 k;" +
    "uniform mat4 m,vp,sh;out vec3 w,nn,tt,kk,sc;" +
    "void main(){vec4 q=m*vec4(p,1.);w=q.xyz;nn=mat3(m)*n;tt=mat3(m)*t;kk=k;" +
    "vec4 s=sh*vec4(q.xyz+normalize(nn)*.055,1.);sc=s.xyz*.5+.5;gl_Position=vp*q;}";

  /* Metal is what it reflects, so the room matters more than the material. The
     room here is a photographer's: a long softbox overhead, a tall strip each
     side, a card in front, a dark floor. Reflections are traced to where those
     panels actually stand, which is what makes the light travel as it turns. */
  var FRAG =
    "#version 300 es\n" +
    "precision highp float;precision highp sampler2DShadow;" +
    "in vec3 w,nn,tt,kk,sc;out vec4 c;" +
    "uniform vec3 eye,key;uniform vec2 fill;uniform float day,edge;uniform sampler2DShadow depth;" +
    "float slab(vec2 q,vec2 h,float b){vec2 d=smoothstep(-b,b,h-abs(q));return d.x*d.y;}" +
    "float panel(vec3 o,vec3 r,int ax,float at,vec2 mid,vec2 half_,float b){" +
    " float dr=ax==0?r.x:(ax==1?r.y:r.z),da=at-(ax==0?o.x:(ax==1?o.y:o.z));float s=da/dr;" +
    " if(s<=0.||abs(dr)<1e-3)return 0.;vec3 h=o+r*s;vec2 q=ax==0?h.zy:(ax==1?h.xz:h.xy);" +
    " return slab(q-mid,half_,b*(1.+s*.12));}" +
    "vec3 room(vec3 o,vec3 r,float b){" +
    " vec3 k=mix(vec3(.008,.013,.028),vec3(.075,.10,.16),smoothstep(-.6,1.,r.y));" +
    " k=mix(k,vec3(.62,.67,.75)*(.55+.45*r.y),day*.42);" +
    " k+=vec3(1.,.97,.92)*2.1*panel(o,r,1,6.5,vec2(-1.,2.6),vec2(5.2,1.7),b);" +
    " k+=vec3(1.,.95,.88)*1.7*panel(o,r,0,-7.,vec2(3.2,.6),vec2(1.15,4.6),b);" +
    " k+=vec3(.62,.77,1.)*1.0*panel(o,r,0,7.5,vec2(1.2,0.),vec2(.8,5.),b);" +
    " k+=vec3(.9,.94,1.)*.30*panel(o,r,2,12.,vec2(3.6,2.6),vec2(2.8,3.4),b*2.4);" +
    " k+=vec3(.35,.45,.62)*.28*panel(o,r,1,-6.,vec2(0.,2.),vec2(7.,1.6),b*2.);" +
    " return k;}" +
    "float lit(){float s=0.;for(int i=0;i<9;i++){vec2 d=vec2(float(i%3)-1.,float(i/3)-1.)*.0022;" +
    " s+=texture(depth,vec3(sc.xy+d,sc.z-.007));}return s/9.;}" +
    "void main(){" +
    " vec3 N=normalize(nn),T=normalize(tt),V=normalize(eye-w);" +
    // drawn metal: fine lines running along the ribbon, tilting the normal across it
    " vec3 S=cross(N,T);float u=kk.y;" +
    " float g=sin(u*310.)*.5+sin(u*733.+1.7)*.3+sin(u*1291.+.4)*.2;" +
    " float fw=1.-smoothstep(.0008,.0045,fwidth(u));N=normalize(N+S*g*.028*fw);" +
    " float nv=max(dot(N,V),.001);" +
    // how much of the ribbon has been checked
    " float a=smoothstep(fill.x-.012,fill.x+.012,kk.x)*(1.-smoothstep(fill.y-.012,fill.y+.012,kk.x));" +
    " vec3 steel=mix(vec3(.20,.30,.46),vec3(.26,.36,.51),day),gold=vec3(.98,.60,.17);" +
    " vec3 f0=mix(steel,gold,a);float ao=kk.z,sun=lit();" +
    " vec3 F=f0+(vec3(1.)-f0)*pow(1.-nv,5.)*.55;" +
    " vec3 R=reflect(-V,N);" +
    " vec3 k=room(w,R,.55)*.72+room(w,normalize(R+S*.16),.95)*.14+room(w,normalize(R-S*.16),.95)*.14;" +
    // light that reaches a crevice has already bounced off the same metal
    " vec3 deep=mix(f0*f0*.4,vec3(1.),ao);" +
    " vec3 H=normalize(key+V);float nh=max(dot(N,H),0.),nl=max(dot(N,key),0.);" +
    " vec3 col=F*k*deep*mix(.52,1.,sun);" +
    " col+=F*pow(nh,90.)*2.4*nl*sun;" +
    " col+=f0*(nl*sun*.30+.045+day*.08)*ao;" +
    // the leading edge of the check, warm where it is working
    " col+=vec3(1.,.74,.32)*edge*(exp(-abs(kk.x-fill.y)*95.)*1.5);" +
    " col*=1.12;col=(col*(2.51*col+.03))/(col*(2.43*col+.59)+.14);" +
    " c=vec4(pow(clamp(col,0.,1.),vec3(1./2.2)),1.);}";

  var DVERT = "#version 300 es\nlayout(location=0) in vec3 p;uniform mat4 m,sh;void main(){gl_Position=sh*m*vec4(p,1.);}";
  var DFRAG = "#version 300 es\nprecision lowp float;void main(){}";

  /* --- Small maths --------------------------------------------------------- */

  function mul(a, b) {
    var o = new Float32Array(16);
    for (var c = 0; c < 4; c++)
      for (var r = 0; r < 4; r++)
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return o;
  }
  function rx(a) { var c = Math.cos(a), s = Math.sin(a); return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]); }
  function ry(a) { var c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]); }
  function rz(a) { var c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
  function move(x, y, z) { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]); }
  function clamp(t) { return t < 0 ? 0 : t > 1 ? 1 : t; }
  function mix(a, b, t) { return a + (b - a) * t; }
  function inOut(t) { t = clamp(t); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function smooth(t) { t = clamp(t); return t * t * (3 - 2 * t); }

  /* Orthographic view from the key light, for the ribbon's shadow on itself. */
  var SHADOW = (function () {
    var l = Math.hypot(LIGHT[0], LIGHT[1], LIGHT[2]);
    LIGHT = LIGHT.map(function (v) { return v / l; });
    var z = LIGHT, x = [z[2], 0, -z[0]], q = Math.hypot(x[0], x[2]);
    x = [x[0] / q, 0, x[2] / q];
    var y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    var e = 1 / 3.1, d = 1 / 5;
    return new Float32Array([x[0] * e, y[0] * e, -z[0] * d, 0, x[1] * e, y[1] * e, -z[1] * d, 0, x[2] * e, y[2] * e, -z[2] * d, 0, 0, 0, 0, 1]);
  })();

  /* --- The ribbon ----------------------------------------------------------- */

  /* A quarter of the mark: from one side, up across the centre and round the
     loop on the other. The other three are this one turned or mirrored. The
     last three numbers of each strand are its height where it sets out, at the
     centre, and where it arrives: that is the weave. */
  var KNOT = (function () {
    var q = [[-41, 10], [-1, 35], [37, 77], [75, 96], [109, 84], [122, 50], [109, 19], [75, 8]];
    var pts = [];
    [[-1, 1, 11, -9, 11], [1, 1, 11, 9, -11], [-1, -1, -11, 9, -11], [1, -1, -11, -9, 11]].forEach(function (s) {
      var z = [s[2], s[3], s[3] * 0.45, 0, 0, 0, s[4] * 0.55, s[4]];
      q.forEach(function (p, i) { pts.push([p[0] * s[0] / 52, p[1] * s[1] / 52, z[i] / 52]); });
    });
    var fine = [], n = pts.length, D = 400;
    for (var i = 0; i < n; i++) {
      var a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n], d = pts[(i + 2) % n];
      for (var j = 0; j < D; j++) {
        var t = j / D, u = t * t, v = u * t;
        fine.push([0, 1, 2].map(function (x) {
          return 0.5 * (2 * b[x] + (c[x] - a[x]) * t + (2 * a[x] - 5 * b[x] + 4 * c[x] - d[x]) * u + (3 * b[x] - a[x] - 3 * c[x] + d[x]) * v);
        }));
      }
    }
    // Even steps along the length, so light and gold travel at one speed.
    var len = [0], m = fine.length;
    for (i = 0; i < m; i++) {
      var A = fine[i], B = fine[(i + 1) % m];
      len.push(len[i] + Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]));
    }
    var out = new Float32Array(SEG * 3), k = 0;
    for (i = 0; i < SEG; i++) {
      var want = (i / SEG) * len[m];
      while (len[k + 1] < want) k++;
      var f = (want - len[k]) / (len[k + 1] - len[k]), P = fine[k], Q = fine[(k + 1) % m];
      for (j = 0; j < 3; j++) out[i * 3 + j] = mix(P[j], Q[j], f);
    }
    // Two light passes of smoothing take the last corners out of the spline.
    for (var pass = 0; pass < 6; pass++) {
      var src = out.slice();
      for (i = 0; i < SEG; i++)
        for (j = 0; j < 3; j++)
          out[i * 3 + j] = (src[((i + SEG - 1) % SEG) * 3 + j] + 2 * src[i * 3 + j] + src[((i + 1) % SEG) * 3 + j]) / 4;
    }
    return out;
  })();

  /* Cross-section: a flat bar with soft shoulders. [across, up, normal, normal] */
  var BAR = (function () {
    var out = [], W = 0.268, H = 0.074, R = 0.045;
    [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]].forEach(function (q) {
      for (var i = 0; i <= 4; i++) {
        var a = (q[2] + i / 4) * Math.PI / 2;
        out.push([q[0] * (W - R) + Math.cos(a) * R, q[1] * (H - R) + Math.sin(a) * R, Math.cos(a), Math.sin(a)]);
      }
    });
    return out;
  })();
  var RIM = BAR.length, VERTS = (SEG + 1) * RIM, BODY = SEG * RIM * 6;

  var INDEX = (function () {
    var out = new Uint16Array(BODY + (RIM - 2) * 6), o = 0;
    for (var i = 0; i < SEG; i++)
      for (var j = 0; j < RIM; j++) {
        var a = i * RIM + j, b = i * RIM + (j + 1) % RIM, c = a + RIM, d = b + RIM;
        out[o++] = a; out[o++] = b; out[o++] = c; out[o++] = b; out[o++] = d; out[o++] = c;
      }
    // Two cut ends, drawn only while the ribbon still has them.
    for (j = 1; j < RIM - 1; j++) {
      out[o++] = 0; out[o++] = j + 1; out[o++] = j;
      out[o++] = SEG * RIM; out[o++] = SEG * RIM + j; out[o++] = SEG * RIM + j + 1;
    }
    return out;
  })();

  /* Sweeps the bar along a centreline. 12 floats a vertex: position, normal,
     tangent, then (place along the ribbon, place across it, openness). */
  function sweep(line, out, open) {
    var n = SEG;
    // Untied, the ribbon has two ends; tied, it runs round for ever.
    function at(i, j) { return line[(open ? (i + n) % n : Math.max(0, Math.min(n - 1, i))) * 3 + j]; }
    for (var i = 0; i <= n; i++) {
      var e = open ? i % n : Math.min(i, n - 1);
      var tx = at(e + 1, 0) - at(e - 1, 0), ty = at(e + 1, 1) - at(e - 1, 1), tz = at(e + 1, 2) - at(e - 1, 2);
      var l = Math.hypot(tx, ty, tz) || 1; tx /= l; ty /= l; tz /= l;
      // Bank into the turns, as a ribbon does: the loops become shallow bowls.
      var ax = at(e + 7, 0) - at(e, 0), ay = at(e + 7, 1) - at(e, 1), bx = at(e, 0) - at(e - 7, 0), by = at(e, 1) - at(e - 7, 1);
      var turn = Math.atan2(bx * ay - by * ax, bx * ax + by * ay);
      var roll = Math.max(-0.42, Math.min(0.42, turn * 0.9)), cr = Math.cos(roll), sr = Math.sin(roll);
      var ux = -tz * tx, uy = -tz * ty, uz = 1 - tz * tz;
      l = Math.hypot(ux, uy, uz) || 1; ux /= l; uy /= l; uz /= l;
      var sx = uy * tz - uz * ty, sy = uz * tx - ux * tz, sz = ux * ty - uy * tx;
      var Ux = ux * cr + sx * sr, Uy = uy * cr + sy * sr, Uz = uz * cr + sz * sr;
      var Sx = sx * cr - ux * sr, Sy = sy * cr - uy * sr, Sz = sz * cr - uz * sr;
      for (var j = 0; j < RIM; j++) {
        var b = BAR[j], o = (i * RIM + j) * 12;
        out[o] = at(e, 0) + Sx * b[0] + Ux * b[1];
        out[o + 1] = at(e, 1) + Sy * b[0] + Uy * b[1];
        out[o + 2] = at(e, 2) + Sz * b[0] + Uz * b[1];
        out[o + 3] = Sx * b[2] + Ux * b[3];
        out[o + 4] = Sy * b[2] + Uy * b[3];
        out[o + 5] = Sz * b[2] + Uz * b[3];
        out[o + 6] = tx; out[o + 7] = ty; out[o + 8] = tz;
        out[o + 9] = i / n;
        out[o + 10] = b[0];
        out[o + 11] = open ? open[e * RIM + j] : 1;
      }
    }
    return out;
  }

  /* How open each point of the tied knot is to the room, worked out once. */
  var OPEN = null;
  function openness() {
    if (OPEN) return OPEN;
    var v = sweep(KNOT, new Float32Array(VERTS * 12)), out = new Float32Array(SEG * RIM);
    for (var i = 0; i < SEG; i++)
      for (var j = 0; j < RIM; j++) {
        var o = (i * RIM + j) * 12, sum = 0;
        for (var k = 0; k < SEG; k += 4) {
          var away = Math.abs(k - i); away = Math.min(away, SEG - away);
          if (away < 26) continue;
          var dx = KNOT[k * 3] - v[o], dy = KNOT[k * 3 + 1] - v[o + 1], dz = KNOT[k * 3 + 2] - v[o + 2];
          var d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > 1.2) continue;
          var f = (dx * v[o + 3] + dy * v[o + 4] + dz * v[o + 5]) / Math.sqrt(d2);
          if (f > 0) sum += f * 0.021 / (d2 + 0.03);
        }
        out[i * RIM + j] = 1 / (1 + sum * 1.5);
      }
    return (OPEN = out);
  }

  /* --- Poses for the seven questions: each turns its own stretch to the light */
  var POSE = [[-0.30, -0.42], [-0.16, 0.36], [-0.34, 0.50], [0.24, 0.40], [0.34, -0.30], [0.10, -0.52], [-0.22, -0.20]];

  /* Which question is open now, for a scene built after one was picked. */
  function asked() {
    var all = Array.prototype.slice.call(document.querySelectorAll("[data-checks] details"));
    return all.findIndex(function (d) { return d.open; });
  }

  function mount(stage) {
    var canvas = stage.querySelector("canvas"), kind = stage.dataset.knot;
    var gl = canvas && canvas.getContext("webgl2", { alpha: true, antialias: true, premultipliedAlpha: true });
    function fail() {
      stage.removeAttribute("data-live");
      stage.removeAttribute("data-on");
      stage.classList.add("no-gl");
    }
    if (!gl) return fail();

    function program(v, f) {
      var p = gl.createProgram();
      [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]].forEach(function (s) {
        var o = gl.createShader(s[0]);
        gl.shaderSource(o, s[1]);
        gl.compileShader(o);
        gl.attachShader(p, o);
      });
      gl.linkProgram(p);
      return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
    }
    var main = program(VERT, FRAG), cast = program(DVERT, DFRAG);
    if (!main || !cast) return fail();
    var U = {}, C = { m: gl.getUniformLocation(cast, "m"), sh: gl.getUniformLocation(cast, "sh") };
    ["m", "vp", "sh", "eye", "key", "fill", "day", "edge", "depth"].forEach(function (k) { U[k] = gl.getUniformLocation(main, k); });

    var data = sweep(KNOT, new Float32Array(VERTS * 12), openness());
    var line = new Float32Array(SEG * 3), tied = true;
    var buf = gl.createBuffer(), idx = gl.createBuffer();
    gl.bindVertexArray(gl.createVertexArray());
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    for (var a = 0; a < 4; a++) {
      gl.enableVertexAttribArray(a);
      gl.vertexAttribPointer(a, 3, gl.FLOAT, false, 48, a * 12);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, INDEX, gl.STATIC_DRAW);

    var SM = 1024, tex = gl.createTexture(), fbo = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SM, SM);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);

    /* The ribbon comes in from the right and threads itself: it slides along a
       lead-in that joins the knot where the first strand sets out, and follows
       the real path, over and under, until its ends meet. T runs 0 to 1. */
    var dir = [0, 1, 2].map(function (j) { return KNOT[3 + j] - KNOT[j]; });
    var step = Math.hypot(dir[0], dir[1], dir[2]), len = step * SEG;
    function thread(T) {
      if (T >= 1) {
        if (!tied) {
          sweep(KNOT, data, openness());
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
          tied = true;
        }
        return;
      }
      tied = false;
      for (var i = 0; i < SEG; i++) {
        var u = T - 1 + i / SEG, o = i * 3;
        if (u >= 0) {
          var f = u * SEG, e = Math.floor(f), g = ((e + 1) % SEG) * 3;
          f -= e;
          e = (e % SEG) * 3;
          for (var j = 0; j < 3; j++) line[o + j] = mix(KNOT[e + j], KNOT[g + j], f);
        } else {
          var d = -u * len;
          line[o] = KNOT[0] - dir[0] / step * d;
          line[o + 1] = KNOT[1] - dir[1] / step * d * 0.5 - dir[1] / step * 1.6 * (1 - Math.exp(-d / 3.2)) + 0.75 * (1 - Math.cos(d * 0.62));
          line[o + 2] = KNOT[2] - dir[2] / step * Math.min(d, 1) + 0.5 * (1 - Math.cos(d * 0.45));
        }
      }
      sweep(line, data, null);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    }

    var spot = stage.querySelector("[data-knot-spot]") || stage;
    var t0 = 0, last = 0, frame = 0, visible = false, px = 0, py = 0, gx = 0, gy = 0;
    var chosen = asked(), lo = 0, hi = 1 / 7, pose = POSE[0].slice(), scroll = 0, want = 0;

    function measure() {
      var r = stage.getBoundingClientRect();
      if (kind === "vision") {
        var track = stage.closest("[data-knot-track]").getBoundingClientRect();
        want = clamp(-track.top / Math.max(1, track.height - window.innerHeight));
      } else want = clamp(-r.top / Math.max(1, r.height));
    }

    function draw(now) {
      frame = 0;
      var w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      var dpr = Math.min(w > 900 ? 1.75 : 2, window.devicePixelRatio || 1);
      var W = Math.round(w * dpr), H = Math.round(h * dpr);
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      var quiet = still.matches;
      if (!t0) t0 = now;
      var dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
      last = now;
      var t = quiet ? 99 : (now - t0) / 1000;
      function follow(v, to, rate) { return quiet ? to : v + (to - v) * (1 - Math.exp(-dt * rate)); }

      measure();
      px = follow(px, gx, 3.5);
      py = follow(py, gy, 3.5);
      scroll = follow(scroll, quiet ? (kind === "vision" ? 1 : 0) : want, 9);

      var tilt, yaw, spinZ = 0, zoom = 1, fx = 0, fy = 0, range, edge = 0, busy = true;
      if (kind === "hero") {
        thread(1 - Math.pow(1 - clamp((t + 0.35) / 3), 2.4));
        var land = inOut(t / 3.4), pour = inOut((t - 2.1) / 2.3);
        tilt = mix(0.35, -0.24, land) + Math.sin(t * 0.42) * 0.045 + py * 0.14 + scroll * 0.5;
        yaw = mix(-0.95, -0.46, land) + Math.sin(t * 0.31) * 0.12 + px * 0.26 + scroll * 1.5;
        spinZ = mix(0.22, 0.05, land);
        range = [-1, mix(-0.03, 1.03, pour)];
        edge = 4 * pour * (1 - pour);
      } else if (kind === "checks") {
        var to = POSE[Math.max(0, chosen)];
        pose[0] = follow(pose[0], to[0], 4.5);
        pose[1] = follow(pose[1], to[1], 4.5);
        lo = follow(lo, chosen < 0 ? 0 : chosen / 7, 5.5);
        hi = follow(hi, chosen < 0 ? 0 : (chosen + 1) / 7, 5.5);
        tilt = pose[0] + py * 0.08;
        yaw = pose[1] + px * 0.14;
        range = [lo <= 0.004 ? -1 : lo, hi >= 0.996 ? 2 : hi];
        busy = Math.abs(to[0] - pose[0]) + Math.abs(to[1] - pose[1]) + Math.abs(chosen < 0 ? hi : (chosen + 1) / 7 - hi) + Math.abs(gx - px) + Math.abs(gy - py) > 0.002;
      } else {
        // From the metal itself out to the whole mark, square on.
        var q = smooth(scroll / 0.72);
        zoom = Math.exp(mix(Math.log(5.2), 0, q));
        fx = mix(0.55, 0, q); fy = mix(0.6, 0, q);
        tilt = mix(-0.75, 0, q) + py * 0.07 + (quiet ? 0 : Math.sin(t * 0.4) * 0.02);
        yaw = mix(1.05, 0, q) + px * 0.12 + (quiet ? 0 : Math.sin(t * 0.3) * 0.05);
        spinZ = mix(-0.7, 0, q);
        range = [-1, mix(0.10, 1.03, smooth((scroll - 0.08) / 0.62))];
        edge = range[1] < 1 ? 0.8 : 0;
        stage.style.setProperty("--shown", smooth((scroll - 0.56) / 0.2).toFixed(3));
      }

      var world = mul(mul(rx(tilt), ry(yaw)), mul(rz(spinZ), move(-fx, -fy, 0)));

      gl.useProgram(cast);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, SM, SM);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(C.m, false, world);
      gl.uniformMatrix4fv(C.sh, false, SHADOW);
      gl.drawElements(gl.TRIANGLES, tied ? BODY : INDEX.length, gl.UNSIGNED_SHORT, 0);

      gl.useProgram(main);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, W, H);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      // Fit the knot to its spot: the same lens everywhere, aimed off-centre.
      var c = canvas.getBoundingClientRect(), s = spot.getBoundingClientRect();
      var unit = Math.min(s.width / 5.3, s.height / 4.5) * zoom;
      var sx = 2 * DIST * unit / w, sy = 2 * DIST * unit / h;
      var ox = (s.left + s.width / 2 - c.left - w / 2) * 2 / w, oy = -(s.top + s.height / 2 - c.top - h / 2) * 2 / h;
      var near = 4, far = 40, d = 1 / (near - far);
      var proj = new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, -ox, -oy, (far + near) * d, -1, 0, 0, 2 * far * near * d, 0]);
      gl.uniformMatrix4fv(U.vp, false, mul(proj, move(0, 0, -DIST)));
      gl.uniformMatrix4fv(U.m, false, world);
      gl.uniformMatrix4fv(U.sh, false, SHADOW);
      gl.uniform3f(U.eye, 0, 0, DIST);
      gl.uniform3fv(U.key, LIGHT);
      gl.uniform2f(U.fill, range[0], range[1]);
      gl.uniform1f(U.day, kind === "checks" ? 1 : 0);
      gl.uniform1f(U.edge, edge);
      gl.uniform1i(U.depth, 0);
      gl.drawElements(gl.TRIANGLES, tied ? BODY : INDEX.length, gl.UNSIGNED_SHORT, 0);

      if (!stage.hasAttribute("data-live")) stage.setAttribute("data-live", "");
      if (busy && !quiet) next();
      else last = 0;
    }

    function next() {
      if (!frame && visible && !document.hidden) frame = requestAnimationFrame(draw);
    }

    new IntersectionObserver(function (e) {
      visible = e[e.length - 1].isIntersecting;
      last = 0;
      next();
    }).observe(canvas);
    document.addEventListener("visibilitychange", function () { last = 0; next(); });
    window.addEventListener("resize", next, { passive: true });
    window.addEventListener("scroll", next, { passive: true });
    still.addEventListener("change", next);

    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
      window.addEventListener("pointermove", function (e) {
        if (!visible || still.matches) return;
        gx = (e.clientX / window.innerWidth) * 2 - 1;
        gy = (e.clientY / window.innerHeight) * 2 - 1;
        next();
      }, { passive: true });
    }
    stage.addEventListener("knot:select", function (e) { chosen = e.detail; next(); });
    canvas.addEventListener("webglcontextlost", function () { visible = false; fail(); });
  }

  /* The opening is needed at once. The others are built as the reader nears them,
     so a phone never pays for three scenes to show one. */
  stages.forEach(function (stage) {
    stage.setAttribute("data-on", "");
    if (stage.dataset.knot === "hero" || !window.IntersectionObserver) return mount(stage);
    var io = new IntersectionObserver(function (e) {
      if (!e[e.length - 1].isIntersecting) return;
      io.disconnect();
      mount(stage);
    }, { rootMargin: "80% 0px" });
    io.observe(stage);
  });

  /* The list of questions drives the second knot. The list is a set of
     exclusive <details>, so it works, and says everything, without this. */
  var list = document.querySelector("[data-checks]");
  var target = document.querySelector('[data-knot="checks"]');
  if (list && target) {
    Array.prototype.forEach.call(list.querySelectorAll("details"), function (d, i, all) {
      d.addEventListener("toggle", function () {
        if (d.open) {
          // Older browsers ignore <details name>, so exclusivity is kept here too.
          Array.prototype.forEach.call(all, function (o) { if (o !== d) o.open = false; });
          target.dispatchEvent(new CustomEvent("knot:select", { detail: i }));
        } else if (!list.querySelector("details[open]")) {
          target.dispatchEvent(new CustomEvent("knot:select", { detail: -1 }));
        }
      });
    });
  }
})();
