/* Harmony Verify: the signature.
 *
 * A crystal held at the centre of seven gold rings, built like the instruments
 * astronomers used to check the sky. The rings are true gimbals: each one hangs
 * on two pins inside the ring around it, so every movement is one the object
 * could really make, and laying every ring flat is all it takes to bring the
 * whole thing to rest.
 *
 *   <div data-sig="hero">     light draws the rings, then they never stop
 *   <div data-sig="checks">   the ring of the open question is gold, the rest steel
 *   <div data-sig="finale">   from inside the rings out to the name
 *
 * Each stage holds a <canvas>, an <img> that stands in when there is no WebGL2,
 * and optionally a [data-sig-spot] saying where in the canvas it sits. All three
 * show one object: its clock, its rings and its balance are shared, so what the
 * reader left turning at the top is still turning when they meet it again.
 *
 * Written straight against WebGL2 with no library: the security policy allows
 * scripts from this origin only, and one sculpture does not need an engine. It
 * draws only while on screen. With reduced motion it draws one composed frame.
 */
(function () {
  "use strict";

  var stages = document.querySelectorAll("[data-sig]");
  if (!stages.length) return;

  var still = window.matchMedia("(prefers-reduced-motion: reduce)");
  var N = 7;             // rings, one for each question we ask
  var DIST = 9.5;        // camera distance; the outer ring is 2.6 across its radius
  var SEG = 288;         // steps round a ring
  var RIM = 16;          // steps round its cross-section
  var LIGHT = norm([-0.42, 0.66, 0.62]);

  /* Outermost first. r: radius. a, b: half-width across the ring and through it.
     pin: where on the ring outside it hangs. ticks: engraved divisions.
     rest: where it starts. w: how fast it turns. feel: how much it answers the
     cursor, and how promptly. */
  var RING = [
    { r: 2.60, a: 0.060, b: 0.020, pin: 0.00, ticks: 360, rest: 0.00, w: 0.000, feel: 0.16, rate: 2.0 },
    { r: 2.42, a: 0.017, b: 0.017, pin: 0.35, ticks: 0, rest: 0.95, w: 0.110, feel: 0.24, rate: 2.5 },
    { r: 2.24, a: 0.022, b: 0.062, pin: 1.92, ticks: 0, rest: -0.30, w: -0.083, feel: 0.32, rate: 3.0 },
    { r: 2.05, a: 0.015, b: 0.015, pin: 0.62, ticks: 0, rest: 1.20, w: 0.135, feel: 0.42, rate: 3.5 },
    { r: 1.88, a: 0.046, b: 0.017, pin: 2.20, ticks: 180, rest: 0.70, w: -0.104, feel: 0.52, rate: 4.1 },
    { r: 1.70, a: 0.014, b: 0.014, pin: 0.90, ticks: 0, rest: -1.05, w: 0.150, feel: 0.64, rate: 4.8 },
    { r: 1.53, a: 0.017, b: 0.046, pin: 2.50, ticks: 0, rest: 1.30, w: -0.126, feel: 0.78, rate: 5.6 }
  ];

  /* --- Small maths --------------------------------------------------------- */

  function norm(v) { var l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function clamp(t) { return t < 0 ? 0 : t > 1 ? 1 : t; }
  function mix(a, b, t) { return a + (b - a) * t; }
  function smooth(t) { t = clamp(t); return t * t * (3 - 2 * t); }
  function soft(t) { t = clamp(t); return t * t * t * (t * (t * 6 - 15) + 10); }
  function out(t) { return 1 - Math.pow(1 - clamp(t), 4); }

  // 3x3, column-major, as WebGL reads them.
  function mul3(a, b) {
    var o = new Float32Array(9);
    for (var c = 0; c < 3; c++)
      for (var r = 0; r < 3; r++)
        o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
    return o;
  }
  function turn(x, y, z, a) {
    var c = Math.cos(a), s = Math.sin(a), k = 1 - c;
    return new Float32Array([
      c + x * x * k, y * x * k + z * s, z * x * k - y * s,
      x * y * k - z * s, c + y * y * k, z * y * k + x * s,
      x * z * k + y * s, y * z * k - x * s, c + z * z * k
    ]);
  }

  /* --- The crystal ----------------------------------------------------------
     A convex solid, described by the planes that cut it. The same planes make
     the mesh and let the shader follow light around the inside. */
  var CUT = (function () {
    var g = (1 + Math.sqrt(5)) / 2, dirs = [];
    [-1, 1].forEach(function (s) {
      [-1, 1].forEach(function (t) {
        [-1, 1].forEach(function (u) { dirs.push([s, t, u, 0.9]); });
        dirs.push([0, s / g, t * g, 0.9], [s / g, t * g, 0, 0.9], [s * g, 0, t / g, 0.9]);
      });
    });
    // The twelve corners of the solid, taken off just enough to catch light.
    [-1, 1].forEach(function (s) {
      [-1, 1].forEach(function (t) {
        dirs.push([0, s, t * g, 1.0], [s, t * g, 0, 1.0], [s * g, 0, t, 1.0]);
      });
    });
    var stretch = [1, 1.16, 1];
    return dirs.map(function (d) {
      var n = norm(d), m = [n[0] / stretch[0], n[1] / stretch[1], n[2] / stretch[2]];
      var l = Math.hypot(m[0], m[1], m[2]);
      return [m[0] / l, m[1] / l, m[2] / l, d[3] / l];
    });
  })();

  function gem() {
    var pos = [];
    CUT.forEach(function (P, i) {
      var pts = [];
      for (var j = 0; j < CUT.length; j++) for (var k = j + 1; k < CUT.length; k++) {
        if (j === i || k === i) continue;
        var A = CUT[j], B = CUT[k], c = cross(A, B), det = dot(P, c);
        if (Math.abs(det) < 1e-6) continue;
        var bp = cross(B, P), pa = cross(P, A);
        var v = [0, 1, 2].map(function (x) { return (P[3] * c[x] + A[3] * bp[x] + B[3] * pa[x]) / det; });
        if (CUT.every(function (q) { return dot(q, v) <= q[3] + 1e-5; }) &&
            pts.every(function (p) { return Math.hypot(p[0] - v[0], p[1] - v[1], p[2] - v[2]) > 1e-4; })) pts.push(v);
      }
      if (pts.length < 3) return;
      var u = norm(cross(P, Math.abs(P[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), w = cross(P, u);
      var mid = [0, 1, 2].map(function (x) { return pts.reduce(function (s, p) { return s + p[x]; }, 0) / pts.length; });
      function ang(p) { var d = [p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]]; return Math.atan2(dot(d, w), dot(d, u)); }
      pts.sort(function (a, b) { return ang(a) - ang(b); });
      for (var m = 1; m < pts.length - 1; m++) [pts[0], pts[m], pts[m + 1]].forEach(function (p) { pos.push(p[0], p[1], p[2], P[0], P[1], P[2], i, 0); });
    });
    return new Float32Array(pos);
  }

  /* --- The rings -------------------------------------------------------------
     8 floats a vertex: position, normal, (place round the ring, place across). */
  function ringMesh(R, parent) {
    var v = [], ix = [], i, j;
    for (i = 0; i <= SEG; i++) {
      var A = i / SEG * Math.PI * 2, ca = Math.cos(A), sa = Math.sin(A);
      for (j = 0; j < RIM; j++) {
        // A softened bar: nearly flat faces, rounded shoulders.
        var q = j / RIM * Math.PI * 2 + Math.PI / RIM, c = Math.cos(q), s = Math.sin(q), e = 0.55;
        var x = Math.sign(c) * Math.pow(Math.abs(c), e) * R.a, z = Math.sign(s) * Math.pow(Math.abs(s), e) * R.b;
        var nx = Math.sign(c) * Math.pow(Math.abs(c), 2 - e) / R.a, nz = Math.sign(s) * Math.pow(Math.abs(s), 2 - e) / R.b;
        var l = Math.hypot(nx, nz);
        v.push((R.r + x) * ca, (R.r + x) * sa, z, nx / l * ca, nx / l * sa, nz / l, i / SEG, x / R.a);
      }
    }
    for (i = 0; i < SEG; i++) for (j = 0; j < RIM; j++) {
      var a = i * RIM + j, b = i * RIM + (j + 1) % RIM;
      ix.push(a, a + RIM, b, b, a + RIM, b + RIM);
    }
    // The two pins it hangs on.
    if (parent) [0, Math.PI].forEach(function (o) {
      var c = Math.cos(R.pin + o), s = Math.sin(R.pin + o), base = v.length / 8;
      var prof = [[R.r - R.a - 0.012, 0], [R.r - R.a - 0.012, 0.026], [R.r + R.a + 0.03, 0.026], [R.r + R.a + 0.034, 0.012], [parent.r, 0.012]];
      prof.forEach(function (p) {
        for (var k = 0; k <= 10; k++) {
          var t = k / 10 * Math.PI * 2, y = Math.cos(t), z = Math.sin(t);
          v.push(c * p[0] - s * y * p[1], s * p[0] + c * y * p[1], z * p[1], -s * y, c * y, z, ((R.pin + o) / (Math.PI * 2)) % 1, 9);
        }
      });
      for (var p = 0; p < prof.length - 1; p++) for (var k = 0; k < 10; k++) {
        var a = base + p * 11 + k;
        ix.push(a, a + 11, a + 1, a + 1, a + 11, a + 12);
      }
    });
    return { v: v, ix: ix };
  }

  var SHAPE = null;
  function shape() {
    if (SHAPE) return SHAPE;
    var v = [], ix = [], part = [];
    RING.forEach(function (R, i) {
      var m = ringMesh(R, RING[i - 1]), base = v.length / 8;
      part.push([ix.length, m.ix.length]);
      m.v.forEach(function (x) { v.push(x); });
      m.ix.forEach(function (x) { ix.push(x + base); });
    });
    return (SHAPE = { v: new Float32Array(v), ix: new Uint32Array(ix), part: part, gem: gem() });
  }

  /* --- Shaders ----------------------------------------------------------------- */

  var VERT =
    "#version 300 es\n" +
    "layout(location=0) in vec3 p;layout(location=1) in vec3 n;layout(location=2) in vec2 k;" +
    "uniform mat3 m;uniform mat4 vp;uniform float size;out vec3 w,nn,lp;out vec2 kk;" +
    "void main(){lp=p*size;w=m*lp;nn=m*n;kk=k;gl_Position=vp*vec4(w,1.);}";

  /* Metal and glass are what they reflect, so the room matters more than either.
     It is a photographer's: a long softbox overhead, a tall strip each side, a
     card behind the camera, a dark floor. Rays are traced to where those panels
     stand, and through the other rings on the way, so light travels across the
     object as it turns and the rings appear in each other and in the crystal. */
  var ROOM =
    "#version 300 es\n" +
    "precision highp float;" +
    "in vec3 w,nn,lp;in vec2 kk;out vec4 c;" +
    "uniform vec3 eye,key,bg;uniform float day,only;" +
    "uniform vec3 axis[7];uniform vec4 ring[7];" +   // ring: radius, half-width, gold, drawn
    "float slab(vec2 q,vec2 h,float b){vec2 d=smoothstep(-b,b,h-abs(q));return d.x*d.y;}" +
    "float panel(vec3 o,vec3 r,int ax,float at,vec2 mid,vec2 half_,float b){" +
    " float dr=ax==0?r.x:(ax==1?r.y:r.z),da=at-(ax==0?o.x:(ax==1?o.y:o.z));float s=da/dr;" +
    " if(s<=0.||abs(dr)<1e-3)return 0.;vec3 h=o+r*s;vec2 q=ax==0?h.zy:(ax==1?h.xz:h.xy);" +
    " return slab(q-mid,half_,b*(1.+s*.12));}" +
    "vec3 room(vec3 o,vec3 r,float b){" +
    " vec3 k=mix(vec3(.006,.010,.022),vec3(.060,.082,.135),smoothstep(-.7,1.,r.y));" +
    " k=mix(k,vec3(.60,.65,.73)*(.6+.4*r.y),day*.5);" +
    " k+=vec3(1.,.97,.92)*2.5*panel(o,r,1,7.,vec2(-1.,2.4),vec2(5.4,1.5),b);" +
    " k+=vec3(1.,.95,.88)*2.0*panel(o,r,0,-7.5,vec2(2.6,.8),vec2(1.0,4.8),b);" +
    " k+=vec3(.60,.76,1.)*1.2*panel(o,r,0,8.,vec2(1.,0.),vec2(.7,5.),b);" +
    " k+=vec3(.9,.94,1.)*.42*panel(o,r,2,12.,vec2(3.6,2.6),vec2(2.6,3.2),b*2.);" +
    " k+=vec3(.42,.55,.80)*.55*panel(o,r,2,-10.,vec2(-4.5,2.),vec2(1.3,5.),b*1.6);" +
    " k+=vec3(.35,.45,.62)*.30*panel(o,r,1,-6.,vec2(0.,1.),vec2(7.,1.6),b*2.);" +
    " return k;}" +
    "const vec3 GOLD=vec3(.96,.655,.285);" +
    "vec3 metal(float g){return mix(mix(vec3(.30,.38,.50),vec3(.34,.42,.54),day),GOLD,g);}" +
    // the nearest ring along a ray, seen as a flat band: colour, and how solid
    "vec4 rings(vec3 o,vec3 r,int skip){" +
    " float best=1e9;vec4 hit=vec4(0.);" +
    " for(int i=0;i<7;i++){if(i==skip||ring[i].w<.5)continue;" +
    "  float d=dot(r,axis[i]);if(abs(d)<1e-3)continue;" +
    "  float s=-dot(o,axis[i])/d;if(s<.02||s>best)continue;" +
    "  vec3 h=o+r*s;float x=(length(h)-ring[i].x)/ring[i].y;if(abs(x)>1.2)continue;" +
    "  vec3 n=normalize(axis[i]*-sign(d)+normalize(h)*x*.55);" +
    "  best=s;hit=vec4(metal(ring[i].z)*(room(h,reflect(r,n),.7)+.05),1.-smoothstep(.85,1.2,abs(x)));}" +
    " return hit;}" +
    "vec3 tone(vec3 k){k*=1.08;k=(k*(2.51*k+.03))/(k*(2.43*k+.59)+.14);return pow(clamp(k,0.,1.),vec3(1./2.2));}";

  var METAL = ROOM +
    "uniform float ticks,gold,sweep,head,glow;uniform int self;" +
    "void main(){" +
    " if(kk.x>sweep)discard;" +
    " vec3 M=normalize(nn),V=normalize(eye-w),A=axis[self];" +
    " vec3 f0=metal(gold);float cut=0.;" +
    // engraved divisions on the faces of the two graduated rings
    " if(ticks>0.&&abs(kk.y)<1.){" +
    "  float face=smoothstep(.5,.9,abs(dot(M,A)));float t=kk.x*ticks,q=abs(fract(t+.5)-.5),fw=fwidth(t);" +
    "  float n=floor(t+.5),lng=mod(n,10.)<.5?1.:(mod(n,5.)<.5?.55:.25);" +
    "  float ln=1.-smoothstep(.10,.10+max(fw,.05),q);ln*=1.-smoothstep(.35,.9,fw);" +
    "  cut=ln*face*step(1.-lng*1.5,kk.y*.5+.5+.12)*step(kk.y,.72);" +
    "  float rim=1.-smoothstep(.03,.03+fwidth(kk.y)*1.2,abs(kk.y-.72));cut=max(cut,rim*face*.8);}" +
    " float nv=max(dot(M,V),.001);" +
    " vec3 F=f0+(vec3(1.)-f0)*pow(1.-nv,5.)*.6;" +
    " vec3 R=reflect(-V,M),around=normalize(cross(A,normalize(w)));" +
    // drawn metal: reflections stretch across the grain, which runs round the ring
    " vec3 S=normalize(cross(around,M));" +
    " vec3 k=room(w,R,.45)*.6+room(w,normalize(R+S*.13),.8)*.2+room(w,normalize(R-S*.13),.8)*.2;" +
    " vec4 h=rings(w+M*.02,R,self);k=mix(k,h.rgb,h.a*.85);" +
    " float sun=1.-rings(w+M*.02,key,self).a*.8;" +
    " float b=dot(w,key),d2=dot(w,w)-b*b;if(b<0.)sun*=mix(1.,smoothstep(.75,1.15,d2),.75);" +
    " vec3 H=normalize(key+V);float nh=max(dot(M,H),0.),nl=max(dot(M,key),0.);" +
    " vec3 col=F*k+F*pow(nh,120.)*3.*nl*sun+f0*(nl*sun*.22+.035+day*.08);" +
    " col*=1.-cut*.72;" +
    // light travelling along the ring, brightest at its head, warm behind it
    " float back=fract(head-kk.x+1.);" +
    " col+=vec3(1.,.80,.46)*glow*(exp(-back*26.)*.55+exp(-min(back,1.-back)*420.)*3.);" +
    " c=vec4(tone(col),1.);}";

  var GLASS = ROOM +
    "uniform mat3 m;uniform vec4 cut[" + CUT.length + "];uniform float size;" +
    "const int K=" + CUT.length + ";" +
    // leaving: the first plane the ray reaches from inside
    "float leave(vec3 o,vec3 d,out vec3 n){float t=1e9;for(int i=0;i<K;i++){float q=dot(d,cut[i].xyz);" +
    " if(q>1e-4){float s=(cut[i].w*size-dot(o,cut[i].xyz))/q;if(s<t){t=s;n=cut[i].xyz;}}}return max(t,0.);}" +
    // the small gold sphere held inside
    "float core(vec3 o,vec3 d,out vec3 n){float R=.33*size,b=dot(o,d),q=b*b-dot(o,o)+R*R;n=vec3(0.);" +
    " if(q<0.)return -1.;float t=-b-sqrt(q);n=(o+d*t)/R;return t;}" +
    "vec3 seen(vec3 o,vec3 d,float b){vec3 k=mix(room(o,d,b),bg,day*.55);vec4 h=rings(o,d,-1);return mix(k,h.rgb,h.a);}" +
    "void main(){" +
    " vec3 M=normalize(nn),V=normalize(w-eye),o=lp,L=M*m;" +
    // how near this point is to an edge of its own facet, for the polished arris
    " float e1=1e9;int own=int(kk.x+.5);for(int i=0;i<K;i++){if(i!=own){float g=clamp(dot(L,cut[i].xyz),-.999,.999);float s=(cut[i].w*size-dot(o,cut[i].xyz))/sqrt(1.-g*g);" +
    "  e1=min(e1,s);}}" +
    " float px=fwidth(e1)+1e-4;float arris=1.-smoothstep(.008,.008+px*1.5+.006,e1);" +
    " float nv=max(dot(M,-V),0.);float fr=.04+.96*pow(1.-nv,5.);" +
    " vec3 R=reflect(V,M);vec3 top=room(w,R,.35);vec4 tr=rings(w,R,-1);top=mix(top,tr.rgb,tr.a);" +
    " vec3 d=normalize(refract(V,M,1./1.30))*m;" +
    " vec3 sum=vec3(0.),thru=vec3(1.);" +
    " for(int b=0;b<4;b++){vec3 n,g;float t=leave(o,d,n),q=core(o,d,g);" +
    "  if(q>0.&&q<t){vec3 P=m*(o+d*q),G=m*g,D=m*d;vec3 rr=reflect(D,G);" +
    "   vec4 h=rings(P,rr,-1);vec3 q=mix(room(P,rr,.5),h.rgb,h.a);float e=pow(1.-max(dot(-D,G),0.),4.);" +
    "   sum+=thru*mix(GOLD,vec3(1.,.9,.72),e*.6)*(q*1.25+.05+.22*max(dot(G,key),0.));thru=vec3(0.);break;}" +
    "  o+=d*t;thru*=exp(-t*mix(vec3(.30,.16,.07),vec3(.34,.20,.10),day));" +
    "  vec3 D=m*d,W=m*n,P=m*o;" +
    "  vec3 a=refract(D,-W,1.293),e=refract(D,-W,1.30),u=refract(D,-W,1.308);" +
    "  if(dot(e,e)>.01){float f=.04+.96*pow(1.-max(dot(D,W),0.),5.);" +
    "   vec3 s;s.g=seen(P,e,.4).g;s.r=seen(P,dot(a,a)>.01?a:e,.4).r;s.b=seen(P,dot(u,u)>.01?u:e,.4).b;" +
    "   sum+=thru*s*(1.-f);thru*=f;if(b>1&&f<.2)break;}" +
    "  d=normalize(reflect(d,n));o-=n*1e-4;}" +
    " sum+=thru*mix(vec3(.02,.03,.055),bg*.8,day);" +
    // a facet that catches a lamp should gleam, not blank out what is behind it
    " sum/=1.+mix(1.5,.35,day)*max(0.,dot(sum,vec3(.33))-.12);" +
    " vec3 H=normalize(key-V);" +
    " vec3 col=mix(sum,top,fr)+vec3(1.,.97,.9)*pow(max(dot(M,H),0.),400.)*3.;" +
    " col=mix(col,col*.6+mix(vec3(.50,.58,.72),vec3(.22,.30,.42),day)*(.35+.65*top),arris*.62);" +
    " c=vec4(tone(col),1.);}";

  /* Dust in the light, and the glint that leads each travelling light. */
  var PVERT =
    "#version 300 es\n" +
    "layout(location=0) in vec4 p;layout(location=1) in float a;uniform mat4 vp;uniform float px;out float k;" +
    "void main(){gl_Position=vp*vec4(p.xyz,1.);gl_PointSize=max(1.5,p.w*px/gl_Position.w);k=a;}";
  var PFRAG =
    "#version 300 es\nprecision highp float;in float k;out vec4 c;" +
    "void main(){float d=length(gl_PointCoord-.5)*2.;float g=max(0.,1.-d);g=g*g*(.35+.65*g*g);" +
    "vec3 q=vec3(1.,.83,.55)*g*k;c=vec4(q,g*k*.0);}";
  var DUST = 34, MOTES = DUST + 3;

  /* --- One object, shared by every stage ----------------------------------------- */

  var sim = {
    at: 0, clock: 0, yaw: 0.0, angle: RING.map(function (R) { return R.rest; }),
    spring: RING.map(function () { return [0, 0, 0, 0]; }), base: [0, 0, 0, 0], to: [0, 0], moved: -1e9
  };

  /* Moves the object on. calm: 0 turning freely, 1 brought to rest. */
  function step(now, calm) {
    var dt = Math.min(0.05, Math.max(0, (now - sim.at) / 1000));
    if (!sim.at) dt = 0.016;
    sim.at = now;
    var pace = mix(1, 0.10, calm);
    sim.clock += dt;
    sim.yaw += dt * 0.085 * pace;
    for (var i = 1; i < N; i++) sim.angle[i] += dt * RING[i].w * pace;
    // The cursor stops, and the object finds its balance again.
    if (now - sim.moved > 1400) { var f = Math.exp(-dt * 1.1); sim.to[0] *= f; sim.to[1] *= f; }
    function pull(s, rate) {
      for (var a = 0; a < 2; a++) {
        s[a + 2] += ((sim.to[a] - s[a]) * rate * rate - s[a + 2] * 1.7 * rate) * dt;
        s[a] += s[a + 2] * dt;
      }
    }
    pull(sim.base, 2.6);
    for (i = 0; i < N; i++) pull(sim.spring[i], RING[i].rate);
  }

  function onPoint(e) {
    if (still.matches) return;
    sim.to[0] = (e.clientX / window.innerWidth) * 2 - 1;
    sim.to[1] = (e.clientY / window.innerHeight) * 2 - 1;
    sim.moved = performance.now();
  }
  window.addEventListener("pointermove", onPoint, { passive: true });
  // A finger that scrolls has its pointer taken away; the touch still says where.
  window.addEventListener("touchmove", function (e) { if (e.touches[0]) onPoint(e.touches[0]); }, { passive: true });
  document.documentElement.addEventListener("pointerleave", function () { sim.to[0] = sim.to[1] = 0; });

  /* Which question is open now, for a scene built after one was picked. */
  function asked() {
    var all = Array.prototype.slice.call(document.querySelectorAll("[data-checks] details"));
    return all.findIndex(function (d) { return d.open; });
  }

  function mount(stage) {
    var canvas = stage.querySelector("canvas"), kind = stage.dataset.sig;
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
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
      var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (var i = 0; i < n; i++) { var name = gl.getActiveUniform(p, i).name.replace("[0]", ""); u[name] = gl.getUniformLocation(p, name); }
      return { p: p, u: u };
    }
    var metal = program(VERT, METAL), glass = program(VERT, GLASS), dust = program(PVERT, PFRAG);
    if (!metal || !glass || !dust) return fail();

    var S = shape();
    function vao(data, stride, sizes, use) {
      var a = gl.createVertexArray();
      gl.bindVertexArray(a);
      var b = gl.createBuffer(), off = 0;
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, use);
      sizes.forEach(function (n, i) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride * 4, off * 4); off += n; });
      return [a, b];
    }
    var rings = vao(S.v, 8, [3, 3, 2], gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, S.ix, gl.STATIC_DRAW);
    var stone = vao(S.gem, 8, [3, 3, 2], gl.STATIC_DRAW);
    var specks = new Float32Array(MOTES * 5), motes = vao(specks, 5, [4, 1], gl.DYNAMIC_DRAW);
    var planes = new Float32Array(CUT.length * 4);
    CUT.forEach(function (q, i) { planes.set(q, i * 4); });
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);

    var spot = stage.querySelector("[data-sig-spot]") || stage;
    var t0 = 0, last = 0, frame = 0, visible = false, scroll = 0, want = 0, first = true;
    var chosen = asked(), gold = RING.map(function (_, i) { return kind !== "checks" || i === chosen ? 1 : 0; });
    var face = 0, quality = 1, slow = 0, count = 0;
    var bg = (getComputedStyle(kind === "checks" ? stage.closest("section") : stage).backgroundColor.match(/[\d.]+/g) || [10, 19, 37]).slice(0, 3).map(function (v) { return Math.pow(v / 255, 2.2); });

    function measure() {
      if (kind === "finale") {
        var k = stage.closest("[data-sig-track]").getBoundingClientRect();
        want = clamp(-k.top / Math.max(1, k.height - window.innerHeight));
      } else {
        var r = stage.getBoundingClientRect();
        want = kind === "hero" ? clamp(-r.top / Math.max(1, r.height)) : clamp((window.innerHeight - r.top) / (window.innerHeight + r.height));
      }
    }

    function draw(now) {
      frame = 0;
      var w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      var quiet = still.matches, dt = last ? (now - last) / 1000 : 0;
      // If this device cannot keep up, draw fewer pixels rather than fewer frames.
      if (dt && !quiet) {
        slow = mix(slow, dt, 0.08);
        if (++count > 40 && slow > 0.026 && quality > 0.5) { quality *= 0.82; count = 0; }
      }
      last = now;
      var dpr = Math.max(1, Math.min(w > 900 ? 1.75 : 2, Math.max(1.5, window.devicePixelRatio || 1)) * quality);
      var W = Math.round(w * dpr), H = Math.round(h * dpr);
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      if (!t0) t0 = now;
      var t = quiet ? 99 : (now - t0) / 1000;
      dt = Math.min(0.05, dt || 0.016);
      function follow(v, to, rate) { return quiet || first ? to : v + (to - v) * (1 - Math.exp(-dt * rate)); }

      measure();
      scroll = follow(scroll, quiet ? (kind === "finale" ? 1 : kind === "hero" ? 0 : 0.5) : want, 7);

      var zoom = 1, tilt = 0.30, lean = -0.20, yaw = 0, calm = 0, fx = 0, fy = 0, size = 1, swell = 0, dim = 1;
      if (kind === "hero") {
        var come = out(t / 3.4);
        zoom = mix(0.82, 1, come) * (1 + 0.55 * smooth(scroll));
        tilt = mix(1.15, 0.34, come) - scroll * 0.75;
        yaw = mix(-1.3, 0, come) + scroll * 0.7;
        lean = -0.24 + scroll * 0.35;
        size = soft((t - 0.5) / 1.9);
      } else if (kind === "checks") {
        tilt = 0.30 + (0.5 - scroll) * 0.7;
        yaw = (scroll - 0.5) * 0.9;
        lean = -0.12;
        dim = 0.55;
      } else {
        var back = soft(scroll / 0.40);
        zoom = Math.exp(mix(Math.log(3.6), 0, back));
        calm = soft((scroll - 0.52) / 0.32);
        tilt = mix(mix(-0.55, 0.22, back), 1.17, calm);
        yaw = mix(-1.0, 0, back);
        lean = mix(mix(0.5, -0.16, back), 0, calm);
        fx = mix(0.75, 0, back); fy = mix(0.35, 0, back);
        dim = mix(1, 0.5, calm);
        // Laid flat it is wide and low, so it can grow into the room it has.
        var grow = Math.min(1.62, w * 0.90 / (Math.min(spot.clientWidth, spot.clientHeight * 1.06) * 0.95));
        zoom *= mix(1, Math.max(0.9, grow), calm);
        stage.style.setProperty("--say", (smooth((scroll - 0.30) / 0.10) * (1 - smooth((scroll - 0.53) / 0.07))).toFixed(3));
        stage.style.setProperty("--name", soft((scroll - 0.64) / 0.18).toFixed(3));
      }
      if (!quiet) step(now, calm);

      var q = sim.base, gain = mix(1, 0.45, calm);
      var root = mul3(turn(0, 0, 1, lean), turn(1, 0, 0, tilt + q[1] * 0.30 * gain + Math.sin(sim.clock * 0.37) * 0.05));
      // The outer ring turns in its own plane as well as with the whole.
      var spin = turn(0, 1, 0, yaw + q[0] * 0.42 * gain + Math.sin(sim.clock * 0.23) * 0.22 * (1 - calm));
      var M = [], up = mul3(root, spin);
      for (var i = 0; i < N; i++) {
        var R = RING[i], s = sim.spring[i], a = sim.angle[i];
        // At rest every ring lies in one plane; half a turn is the same ring.
        a = mix(a, Math.round(a / Math.PI) * Math.PI, calm);
        if (kind === "hero") a = mix(Math.round(a / Math.PI) * Math.PI, a, soft((t - 0.7 - i * 0.12) / 2.6));
        a += (s[0] * Math.cos(R.pin) * 0.9 + s[1] * Math.sin(R.pin)) * R.feel * mix(1, 0.10, calm);
        if (i) up = mul3(up, turn(Math.cos(R.pin), Math.sin(R.pin), 0, a));
        M.push(up);
        gold[i] = follow(gold[i], kind !== "checks" || i === chosen ? 1 : 0, 5);
      }

      // Fit it to its spot: the same lens everywhere, aimed off-centre.
      var c = canvas.getBoundingClientRect(), b = spot.getBoundingClientRect();
      var unit = Math.min(b.width, b.height * 1.06) / 5.5 * zoom;
      var sx = 2 * DIST * unit / w, sy = 2 * DIST * unit / h;
      var ox = (b.left + b.width / 2 - c.left - w / 2) * 2 / w, oy = -(b.top + b.height / 2 - c.top - h / 2) * 2 / h;
      var near = 2, far = 40, D = 1 / (near - far), z = -DIST;
      // projection times a move back by DIST, and sideways by the focus
      var vp = new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, -ox, -oy, (far + near) * D, -1,
        -fx * sx - ox * z, -fy * sy - oy * z, (far + near) * D * z + 2 * far * near * D, -z]);

      var axis = new Float32Array(21), info = new Float32Array(28), heads = [];
      for (i = 0; i < N; i++) {
        var drawn = kind === "hero" ? soft((t - 0.1 - (N - 1 - i) * 0.13) / 1.9) : 1;
        axis.set([M[i][6], M[i][7], M[i][8]], i * 3);
        info.set([RING[i].r, Math.max(RING[i].a, 0.022), gold[i], drawn > 0.98 ? 1 : 0], i * 4);
        var lit = i === 1 || i === 3 || i === 5, head = (sim.clock * (0.055 + i * 0.012) * (i === 3 ? 1 : 0.8) + i * 0.29) % 1;
        var glow = kind === "checks" ? (i === chosen ? 0.35 * gold[i] : 0) : lit ? dim * smooth((t - 2.4) / 1.5) : 0;
        if (drawn < 1) { head = drawn; glow = 1.1 * smooth(drawn * 8) * (1 - smooth((drawn - 0.85) / 0.15)); }
        heads.push([head, glow, drawn]);
      }

      gl.viewport(0, 0, W, H);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      [metal, glass].forEach(function (g) {
        gl.useProgram(g.p);
        gl.uniformMatrix4fv(g.u.vp, false, vp);
        gl.uniform3f(g.u.eye, fx, fy, DIST);
        gl.uniform3fv(g.u.key, LIGHT);
        gl.uniform1f(g.u.day, kind === "checks" ? 1 : 0);
        gl.uniform3fv(g.u.axis, axis);
        gl.uniform4fv(g.u.ring, info);
      });

      gl.useProgram(metal.p);
      gl.bindVertexArray(rings[0]);
      gl.uniform1f(metal.u.size, 1);
      for (i = 0; i < N; i++) {
        if (heads[i][2] <= 0) continue;
        gl.uniformMatrix3fv(metal.u.m, false, M[i]);
        gl.uniform1i(metal.u.self, i);
        gl.uniform1f(metal.u.ticks, RING[i].ticks);
        gl.uniform1f(metal.u.gold, gold[i]);
        gl.uniform1f(metal.u.sweep, heads[i][2] >= 1 ? 2 : heads[i][2]);
        gl.uniform1f(metal.u.head, heads[i][0]);
        gl.uniform1f(metal.u.glow, heads[i][1]);
        gl.drawElements(gl.TRIANGLES, S.part[i][1], gl.UNSIGNED_INT, S.part[i][0] * 4);
      }

      if (size > 0.01) {
        gl.useProgram(glass.p);
        gl.bindVertexArray(stone[0]);
        var g = mul3(mul3(turn(0, 0, 1, lean * 0.5), turn(1, 0, 0, mix(tilt * 0.45, 0.16, calm) + q[1] * 0.42 * gain)), turn(0, 1, 0, sim.yaw * 2 + yaw + q[0] * 0.75 * gain));
        gl.uniformMatrix3fv(glass.u.m, false, g);
        gl.uniform4fv(glass.u.cut, planes);
        gl.uniform1f(glass.u.size, size);
        gl.uniform3fv(glass.u.bg, bg);
        gl.drawArrays(gl.TRIANGLES, 0, S.gem.length / 8);
      }

      if (kind !== "checks") {
        var here = smooth((t - 1.6) / 2) * (1 - calm * 0.5);
        for (i = 0; i < DUST; i++) {
          var o = i * 5, u = i * 2.39996, rr = 1.3 + 2.1 * ((i * 0.618) % 1), th = u + sim.clock * (0.03 + 0.02 * (i % 3));
          specks[o] = Math.cos(th) * rr;
          specks[o + 1] = Math.sin(u * 1.7 + sim.clock * 0.07) * 1.7;
          specks[o + 2] = Math.sin(th) * rr;
          specks[o + 3] = 0.03 + 0.035 * ((i * 0.37) % 1);
          specks[o + 4] = here * (0.20 + 0.30 * Math.pow(Math.sin(sim.clock * 0.5 + i * 1.9), 2));
        }
        var j = 0;
        for (i = 0; i < N; i++) if (i === 1 || i === 3 || i === 5) {
          var ang = heads[i][0] * Math.PI * 2, X = Math.cos(ang) * RING[i].r, Y = Math.sin(ang) * RING[i].r, m = M[i];
          specks.set([m[0] * X + m[3] * Y, m[1] * X + m[4] * Y, m[2] * X + m[5] * Y, 0.30, heads[i][1] * 0.62], (DUST + j++) * 5);
        }
        gl.useProgram(dust.p);
        gl.bindVertexArray(motes[0]);
        gl.bindBuffer(gl.ARRAY_BUFFER, motes[1]);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, specks);
        gl.uniformMatrix4fv(dust.u.vp, false, vp);
        gl.uniform1f(dust.u.px, sy * H / 2);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.depthMask(false);
        gl.drawArrays(gl.POINTS, 0, MOTES);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }

      first = false;
      if (!stage.hasAttribute("data-live")) stage.setAttribute("data-live", "");
      if (!quiet) next(); else last = 0;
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
    still.addEventListener("change", next);
    stage.addEventListener("sig:select", function (e) { chosen = e.detail; if (still.matches) next(); });
    canvas.addEventListener("webglcontextlost", function () { visible = false; fail(); });
  }

  /* The opening is needed at once. The others are built as the reader nears them,
     so a phone never pays for three scenes to show one. */
  stages.forEach(function (stage) {
    stage.setAttribute("data-on", "");
    if (stage.dataset.sig === "hero" || !window.IntersectionObserver) return mount(stage);
    var io = new IntersectionObserver(function (e) {
      if (!e[e.length - 1].isIntersecting) return;
      io.disconnect();
      mount(stage);
    }, { rootMargin: "80% 0px" });
    io.observe(stage);
  });

  /* The list of questions drives the second scene. The list is a set of
     exclusive <details>, so it works, and says everything, without this. */
  var list = document.querySelector("[data-checks]");
  var target = document.querySelector('[data-sig="checks"]');
  if (list && target) {
    Array.prototype.forEach.call(list.querySelectorAll("details"), function (d, i, all) {
      d.addEventListener("toggle", function () {
        if (d.open) {
          // Older browsers ignore <details name>, so exclusivity is kept here too.
          Array.prototype.forEach.call(all, function (o) { if (o !== d) o.open = false; });
          target.dispatchEvent(new CustomEvent("sig:select", { detail: i }));
        } else if (!list.querySelector("details[open]")) {
          target.dispatchEvent(new CustomEvent("sig:select", { detail: -1 }));
        }
      });
    });
  }
})();
