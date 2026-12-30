/* Harmony Verify — the rings.
 *
 * Seven rings around one answer. Each ring is one of the seven questions the
 * platform asks of an AI output, in the order the page lists them, innermost
 * first. Out of line, nothing has been checked; in one plane, everything has.
 * That is the whole idea of the product, so the object is the explanation and
 * not an ornament beside it.
 *
 * Written directly against WebGL2, about 9KB, no library: the page's security
 * policy only allows scripts from this origin, and a scene of seven lathe-turned
 * rings and one sheet does not justify a 600KB engine.
 *
 *   <div data-rings="hero"><canvas></canvas></div>    aligns once, on load
 *   <div data-rings="checks"><canvas></canvas></div>  raises one ring at a time;
 *        select with el.dispatchEvent(new CustomEvent("rings:select", {detail: 0}))
 *
 * It draws only while on screen and while something is moving. With reduced
 * motion it draws the finished state and nothing moves. Without WebGL2 the SVG
 * already in the markup stays, and the page loses nothing but the depth.
 */
(function () {
  "use strict";

  var stages = document.querySelectorAll("[data-rings]");
  if (!stages.length) return;

  var still = window.matchMedia("(prefers-reduced-motion: reduce)");

  var VERT =
    "#version 300 es\n" +
    "in vec3 p;in vec3 n;uniform mat4 m;uniform mat4 vp;" +
    "out vec3 w;out vec3 nn;out vec3 o;out vec3 on;" +
    "void main(){vec4 q=m*vec4(p,1.);w=q.xyz;o=p;on=n;nn=mat3(m)*n;gl_Position=vp*q;}";

  /* Turned metal. The highlight on a lathe-finished face is not a dot, it is a
     pair of bright wedges that swing as the disc tilts, because the micro-grooves
     run around the circle. That is the T term: the tangent of the groove. */
  var FRAG =
    "#version 300 es\n" +
    "precision highp float;" +
    "in vec3 w;in vec3 nn;in vec3 o;in vec3 on;out vec4 c;" +
    "uniform mat4 m;uniform vec3 eye;uniform vec3 tint;uniform float gold;uniform float kind;" +
    "uniform float ticks;uniform vec2 rad;uniform float seal;uniform float sweep;uniform float day;" +
    "float line(float d,float hw){float a=fwidth(d)*.75+1e-5;return 1.-smoothstep(hw-a,hw+a,abs(d));}" +
    "vec3 env(vec3 d){" +
    " vec3 k=mix(vec3(.035,.06,.12),vec3(.30,.38,.50),smoothstep(-.7,.9,d.y));" +
    " k=mix(k,vec3(.62,.68,.76),day*.42);" +
    " k+=vec3(1.,.98,.94)*1.15*smoothstep(.72,.95,dot(d,normalize(vec3(-.55,.75,.6))));" +
    " k+=vec3(.55,.70,.95)*.55*smoothstep(.6,.96,dot(d,normalize(vec3(.9,.15,.45))));" +
    " return k;}" +
    "float aniso(vec3 T,vec3 V,vec3 L,float e){float h=dot(T,normalize(V+L));return pow(max(0.,sqrt(max(0.,1.-h*h))),e);}" +
    "void main(){" +
    " vec3 N=normalize(nn),V=normalize(eye-w);if(dot(N,V)<0.)N=-N;" +
    " vec3 L1=normalize(vec3(-.55,.8,.75)),L2=normalize(vec3(.95,-.1,.6));" +
    " if(kind<.5){" +
    "  float r=length(o.xy),a=atan(o.y,o.x);" +
    "  vec3 T=normalize(mat3(m)*vec3(-o.y,o.x,0.));" +
    "  float face=step(.9,abs(on.z));" +
    "  float groove=face*(sin(r*620.)*.5+.5)*.05;" +
    "  vec3 steel=tint;vec3 au=vec3(.90,.62,.17);vec3 b=mix(steel,au,gold);" +
    "  vec3 e=env(reflect(-V,N));" +
    "  float f=pow(1.-max(dot(N,V),0.),4.);" +
    "  float d=max(dot(N,L1),0.)*.20+max(dot(N,L2),0.)*.10+.06+day*.10;" +
    "  float a1=aniso(T,V,L1,70.),a2=aniso(T,V,L2,46.);vec3 hot=mix(b*1.5,vec3(1.),.42*(1.-gold));vec3 k=b*d*(1.-groove)+b*e*(.62+f*1.4)+hot*(pow(a1,1.4)*.95+a2*.24)*(face*.8+.2);" +
    // engraved graduations on the face, longer every fifth
    "  float u=a/6.2831853*ticks;float near=u-floor(u+.5);" +
    "  float five=step(abs(mod(floor(u+.5)+.5,5.)-.5),.01);" +
    "  float mid=(r-rad.x)/(rad.y-rad.x);" +
    "  float len=mix(.20,.40,five);" +
    "  float t=line(near*(6.2831853*r/ticks),.0042)*step(1.-len,mid)*step(mid,.93)*face;" +
    "  k=mix(k,k*.30,t*.85);" +
    "  k+=b*pow(max(0.,1.-abs(a-sweep)*2.4),3.)*.9*step(-9.,sweep);" +
    "  k=k*(1.+k*.18)/(1.+k*.62);" +
    "  c=vec4(pow(k,vec3(.80)),1.);" +
    " }else{" +
    // the answer: a sheet with lines of text on it
    "  float face=step(.9,on.z);float d=max(dot(N,L1),0.)*.34+.68;" +
    "  vec3 k=vec3(.965,.975,.99)*d;k+=vec3(1.)*pow(max(dot(reflect(-V,N),L1),0.),40.)*.12;" +
    "  vec2 q=o.xy;float ink=0.;" +
    "  for(int i=0;i<6;i++){float y=.26-float(i)*.098;" +
    "   float e=i==0?.02:(i==3?.13:(i==5?-.05:.235));" +
    "   float s=-.235;float hh=i==0?.017:.0115;" +
    "   vec2 z=vec2(max(s-q.x,q.x-e),abs(q.y-y)-hh);float dd=max(z.x,z.y);" +
    "   ink=max(ink,(1.-smoothstep(-.002,fwidth(dd)+.001,dd))*(i==0?1.:.62));}" +
    "  k=mix(k,vec3(.10,.19,.33),ink*face*.86);" +
    // the line that was checked, underlined once the rings agree
    "  float uy=.26-2.*.098-.034;float ue=mix(-.235,.235,seal);" +
    "  vec2 z=vec2(max(-.235-q.x,q.x-ue),abs(q.y-uy)-.0075);float g=max(z.x,z.y);" +
    "  k=mix(k,vec3(.80,.60,.16),(1.-smoothstep(-.001,fwidth(g)+.001,g))*face*step(.004,seal));" +
    "  c=vec4(min(k,vec3(1.)),1.);" +
    " }" +
    "}";

  /* --- Matrices, column-major ------------------------------------------- */

  function mul(a, b) {
    var o = new Float32Array(16);
    for (var c = 0; c < 4; c++)
      for (var r = 0; r < 4; r++) {
        var s = 0;
        for (var k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
    return o;
  }

  function rotate(x, y, z, a) {
    var c = Math.cos(a), s = Math.sin(a), t = 1 - c;
    return new Float32Array([
      t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
      t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
      t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
      0, 0, 0, 1
    ]);
  }

  function shift(x, y, z) {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  }

  function lens(fov, aspect, near, far) {
    var f = 1 / Math.tan(fov / 2), d = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * d, -1, 0, 0, 2 * far * near * d, 0]);
  }

  /* --- Geometry ---------------------------------------------------------- */

  /* A flat band with chamfered edges, swept around the circle. */
  function band(r0, r1, h) {
    var b = 0.016, z = h / 2;
    var prof = [[r0 + b, z], [r1 - b, z], [r1, z - b], [r1, -z + b], [r1 - b, -z], [r0 + b, -z], [r0, -z + b], [r0, z - b]];
    var out = [], N = 180;
    for (var i = 0; i < 8; i++) {
      var A = prof[i], B = prof[(i + 1) % 8];
      var nx = B[1] - A[1], nz = -(B[0] - A[0]);
      var l = Math.hypot(nx, nz);
      nx = -nx / l; nz = -nz / l;
      for (var k = 0; k < N; k++) {
        var a = (k / N) * Math.PI * 2, e = ((k + 1) / N) * Math.PI * 2;
        var q = [[A, a], [B, a], [B, e], [A, a], [B, e], [A, e]];
        for (var j = 0; j < 6; j++) {
          var P = q[j][0], t = q[j][1], c = Math.cos(t), s = Math.sin(t);
          out.push(P[0] * c, P[0] * s, P[1], nx * c, nx * s, nz);
        }
      }
    }
    return new Float32Array(out);
  }

  function sheet(w, h, d, r) {
    var pts = [], out = [], S = 8;
    [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]].forEach(function (q) {
      for (var i = 0; i <= S; i++) {
        var a = (q[2] + i / S) * Math.PI / 2;
        pts.push([q[0] * (w / 2 - r) + Math.cos(a) * r, q[1] * (h / 2 - r) + Math.sin(a) * r, Math.cos(a), Math.sin(a)]);
      }
    });
    for (var i = 0; i < pts.length; i++) {
      var A = pts[i], B = pts[(i + 1) % pts.length], z = d / 2;
      out.push(0, 0, z, 0, 0, 1, A[0], A[1], z, 0, 0, 1, B[0], B[1], z, 0, 0, 1);
      out.push(0, 0, -z, 0, 0, -1, B[0], B[1], -z, 0, 0, -1, A[0], A[1], -z, 0, 0, -1);
      out.push(A[0], A[1], z, A[2], A[3], 0, A[0], A[1], -z, A[2], A[3], 0, B[0], B[1], -z, B[2], B[3], 0);
      out.push(A[0], A[1], z, A[2], A[3], 0, B[0], B[1], -z, B[2], B[3], 0, B[0], B[1], z, B[2], B[3], 0);
    }
    return new Float32Array(out);
  }

  /* --- The seven ---------------------------------------------------------- */

  // Where each ring starts: how far out of line, and about which axis.
  var START = [
    [1.35, 0.2], [-1.05, 1.5], [1.2, 2.5], [-1.4, 0.9], [0.95, 2.0], [-1.15, 2.9], [0.8, 0.55]
  ];
  var TICKS = [40, 60, 60, 80, 100, 100, 120];
  // Steel, stepping lighter toward the rim so neighbours separate.
  var STEEL = [
    [0.27, 0.39, 0.55], [0.36, 0.47, 0.62], [0.30, 0.42, 0.58], [0.44, 0.54, 0.67],
    [0.35, 0.46, 0.61], [0.52, 0.61, 0.72], [0.42, 0.52, 0.65]
  ];

  function ease(t) {
    t = Math.min(1, Math.max(0, t));
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function mount(stage) {
    var canvas = stage.querySelector("canvas");
    var gl = canvas && canvas.getContext("webgl2", { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: "low-power" });
    if (!gl) {
      stage.classList.add("no-gl");
      return;
    }

    var checks = stage.dataset.rings === "checks";

    function shader(type, src) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    }
    var prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      stage.classList.add("no-gl");
      return;
    }
    gl.useProgram(prog);
    var U = {};
    ["m", "vp", "eye", "tint", "gold", "kind", "ticks", "rad", "seal", "sweep", "day"].forEach(function (k) {
      U[k] = gl.getUniformLocation(prog, k);
    });

    function mesh(data) {
      var vao = gl.createVertexArray(), buf = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      [["p", 0], ["n", 12]].forEach(function (a) {
        var loc = gl.getAttribLocation(prog, a[0]);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 24, a[1]);
      });
      return { vao: vao, count: data.length / 6 };
    }

    var rings = START.map(function (_, i) {
      var r0 = 0.64 + i * 0.205;
      return { r0: r0, r1: r0 + 0.168, mesh: mesh(band(r0, r0 + 0.168, 0.11)), lift: 0, gold: 0 };
    });
    var paper = mesh(sheet(0.62, 0.8, 0.03, 0.045));

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);

    var t0 = 0, last = 0, frame = 0, seen = false, visible = false;
    var px = 0, py = 0, tx = 0, ty = 0, apart = 0, wantApart = 0, chosen = checks ? 0 : -1;

    function draw(now) {
      frame = 0;
      var w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      var quiet = still.matches;
      if (!t0) t0 = now;
      var dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
      last = now;
      var t = quiet ? 99 : (now - t0) / 1000;
      var follow = quiet ? 1 : 1 - Math.exp(-dt * 7);

      px += (tx - px) * (quiet ? 1 : 1 - Math.exp(-dt * 4));
      py += (ty - py) * (quiet ? 1 : 1 - Math.exp(-dt * 4));
      apart += (wantApart - apart) * follow;

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      var asp = w / h, dist = 7.5 * Math.max(1, 1 / asp);
      gl.uniformMatrix4fv(U.vp, false, mul(lens(0.62, asp, 1, 30), shift(0, 0, -dist)));
      gl.uniform3f(U.eye, 0, 0, dist);
      gl.uniform1f(U.day, checks ? 1 : 0);

      var breathe = quiet || checks ? 0 : Math.sin(t * 0.45) * 0.03;
      var world = mul(
        rotate(1, 0, 0, -0.72 + py * 0.16 + breathe),
        rotate(0, 0, 1, -0.34 + px * 0.14)
      );
      world = mul(rotate(0, 1, 0, 0.3 + px * 0.2), world);

      var settling = false;
      rings.forEach(function (r, i) {
        var k = checks ? 1 : ease((t - 0.25 - i * 0.13) / 2.1);
        if (k < 1) settling = true;
        var on = i === chosen ? 1 : 0;
        r.lift += (on - r.lift) * follow;
        r.gold += ((checks ? on : i === 4 ? k : 0) - r.gold) * follow;
        if (Math.abs(on - r.lift) > 0.002) settling = true;

        var ax = Math.cos(START[i][1]), ay = Math.sin(START[i][1]);
        var spin = quiet || checks ? 0 : t * (i % 2 ? -0.02 : 0.026);
        var z = r.lift * 0.42 + apart * (i - 2) * 0.2;
        var m = mul(mul(world, shift(0, 0, z)), mul(rotate(ax, ay, 0, START[i][0] * (1 - k)), rotate(0, 0, 1, spin + i)));

        gl.uniformMatrix4fv(U.m, false, m);
        gl.uniform1f(U.kind, 0);
        gl.uniform3fv(U.tint, STEEL[i]);
        gl.uniform1f(U.gold, r.gold);
        gl.uniform1f(U.ticks, TICKS[i]);
        gl.uniform2f(U.rad, r.r0, r.r1);
        gl.uniform1f(U.sweep, -99);
        gl.bindVertexArray(r.mesh.vao);
        gl.drawArrays(gl.TRIANGLES, 0, r.mesh.count);
      });

      var seal = checks ? 1 : ease((t - 2.7) / 0.9);
      gl.uniformMatrix4fv(U.m, false, mul(world, mul(shift(0, 0, 0.1 - apart * 0.5), rotate(0, 0, 1, 0.34))));
      gl.uniform1f(U.kind, 1);
      gl.uniform1f(U.seal, seal);
      gl.bindVertexArray(paper.vao);
      gl.drawArrays(gl.TRIANGLES, 0, paper.count);

      if (!seen) {
        seen = true;
        stage.setAttribute("data-live", "");
      }
      var drifting = Math.abs(tx - px) + Math.abs(ty - py) + Math.abs(wantApart - apart) > 0.002;
      if (visible && !quiet && (!checks || settling || drifting)) next();
      else last = 0;
    }

    function next() {
      if (!frame && visible && !document.hidden) frame = requestAnimationFrame(draw);
    }

    new IntersectionObserver(function (e) {
      visible = e[0].isIntersecting;
      if (visible) next();
      else last = 0;
    }).observe(canvas);

    document.addEventListener("visibilitychange", function () {
      last = 0;
      next();
    });
    window.addEventListener("resize", next, { passive: true });

    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
      window.addEventListener("pointermove", function (e) {
        if (!visible || still.matches) return;
        tx = (e.clientX / window.innerWidth) * 2 - 1;
        ty = (e.clientY / window.innerHeight) * 2 - 1;
        next();
      }, { passive: true });
    }

    // Leaving the hero, the rings draw apart along their axis: the seven checks
    // are separate, and this is the moment the page starts to explain them.
    if (!checks) {
      window.addEventListener("scroll", function () {
        if (!visible || still.matches) return;
        wantApart = Math.min(1, Math.max(0, window.scrollY / (window.innerHeight * 0.8)));
        next();
      }, { passive: true });
    }

    stage.addEventListener("rings:select", function (e) {
      chosen = e.detail;
      next();
    });

    canvas.addEventListener("webglcontextlost", function (e) {
      e.preventDefault();
      visible = false;
      stage.removeAttribute("data-live");
      stage.classList.add("no-gl");
    });
  }

  stages.forEach(mount);

  /* The list of questions drives the second object. The list is a set of
     exclusive <details>, so it works, and says everything, without this. */
  var list = document.querySelector("[data-checks]");
  var target = document.querySelector('[data-rings="checks"]');
  if (list && target) {
    Array.prototype.forEach.call(list.querySelectorAll("details"), function (d, i, all) {
      d.addEventListener("toggle", function () {
        if (d.open) {
          // Older browsers ignore <details name>, so exclusivity is kept here too.
          Array.prototype.forEach.call(all, function (o) {
            if (o !== d) o.open = false;
          });
          target.dispatchEvent(new CustomEvent("rings:select", { detail: i }));
        } else if (!list.querySelector("details[open]")) {
          target.dispatchEvent(new CustomEvent("rings:select", { detail: -1 }));
        }
      });
    });
  }
})();
