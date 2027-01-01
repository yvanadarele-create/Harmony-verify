/* Harmony Verify: the examination.
 *
 * One instrument, from the top of the page to the bottom. An AI's image is held
 * in a frame; a gantry reads it; seven sheets, one for each question, lift off
 * it; a seal reports what held up and what did not; then the same frame, with
 * the same scale, is standing in front of an aircraft, a bridge and a bank.
 *
 *   <div data-exam="hero"></div>   where it stands in each part of the page
 *
 * There is one canvas, fixed over the page's grounds and under its words. The
 * sections only say where the instrument stands and what it is doing (STATE);
 * scrolling moves it from one to the next. The cursor turns it everywhere, and
 * its parts answer at different speeds, so it reads as one heavy object made of
 * several. On a phone it stands inside each section and answers touch.
 *
 * The image is not a picture. subjects.js builds solids, and the THICK pass adds
 * up how much material lies along each line of sight, as an X-ray does. While
 * the brand film is on, the frame turns on its side and shows the film instead.
 *
 * Plain WebGL2, no library: the security policy allows scripts from this origin
 * only. It draws only when there is something to see. With reduced motion
 * it moves all the same, and film.js gives the visitor a button to hold
 * everything still (held()).
 *
 * A browser can take WebGL away: a driver resets, or it blocks 3D for one address.
 * Then turntable() takes over, taking the same one instrument down the same page
 * from drawings of it at many angles (examination-*.webp), and start() is tried again behind it.
 */
(function () {
  "use strict";

  var spots = Array.prototype.slice.call(document.querySelectorAll("[data-exam]"));
  if (!spots.length || !window.HarmonySubjects) return;

  var narrow = window.matchMedia("(max-width: 900px)");
  var root = document.documentElement;
  function held() { return root.classList.contains("motion-off"); }
  var DIST = 10, TALL = [1.0, 1.25], PAD = 0.062, WIDE = [1.62, 0.93];
  var OPEN = 5;    // the segment of the seal that did not close

  /* What the instrument does in each part of the page.
     yaw, tilt, roll: how it stands. size: how much of its place it fills.
     bar: where the gantry is; auto: how far it runs by itself instead.
     read: how much of the reading stays on the image. spread: sheets lifted off.
     near: how far we lean in on the finding. seal, film, day: how much of each.
     inner: the film of the mark, glowing inside the body. */
  var STATE = {
    hero:    { yaw: -0.42, tilt: 0.10, roll: 0.035, size: 1.00, bar: 0, auto: 1, read: 0.35, spread: 0, near: 0, mark: 0, seal: 0, film: 0, day: 0 },
    problem: { yaw: 0.34, tilt: 0.04, roll: -0.02, size: 0.98, bar: 0, auto: 0, read: 0, spread: 0, near: 1, mark: 1, seal: 0, film: 0, day: 1, park: 1 },
    film:    { yaw: 0, tilt: 0.05, roll: 0, size: 1, bar: 0, auto: 0, read: 0, spread: 0, near: 0, mark: 0, seal: 0, film: 1, day: 0, park: 1 },
    inner:   { yaw: -0.24, tilt: 0.06, roll: 0.01, size: 1.00, bar: 0, auto: 0, read: 0, spread: 0, near: 0, mark: 0, seal: 0, film: 0, day: 0, park: 1, inner: 1 },
    checks:  { yaw: -0.44, tilt: 0.13, roll: 0.03, size: 0.90, bar: 0, auto: 0, read: 0, spread: 1, near: 0, mark: 0, seal: 0, film: 0, day: 1, park: 1 },
    how:     { yaw: 0.40, tilt: 0.08, roll: -0.02, size: 0.96, bar: 1, auto: 0, read: 1, spread: 0, near: 0, mark: 0.6, seal: 0, film: 0, day: 1 },
    report:  { yaw: -0.30, tilt: 0.05, roll: 0.015, size: 0.94, bar: 0, auto: 0, read: 0.25, spread: 0, near: 0, mark: 1, seal: 1, film: 0, day: 1, park: 1 },
    trust:   { yaw: 1.02, tilt: 0.16, roll: -0.03, size: 0.84, bar: 0, auto: 0.5, read: 0.2, spread: 0.8, near: 0, mark: 0, seal: 0, film: 0, day: 1, park: 0.5 },
    more:    { yaw: -0.36, tilt: 0.10, roll: 0.02, size: 0.86, bar: 0, auto: 1, read: 0.35, spread: 0, near: 0, mark: 0, seal: 0, film: 0, day: 1 },
    vision:  { yaw: 0, tilt: 0.05, roll: 0, size: 1, bar: 0, auto: 1, read: 0.35, spread: 0, near: 0, mark: 0, seal: 0, film: 0, day: 0, many: 1 },
    cta:     { yaw: -0.32, tilt: 0.06, roll: 0.02, size: 0.96, bar: 0, auto: 0, read: 0.2, spread: 0, near: 0, mark: 0.7, seal: 1, film: 0, day: 0, park: 1 }
  };
  var KEYS = ["yaw", "tilt", "roll", "size", "bar", "auto", "read", "spread", "near", "mark", "seal", "film", "day", "park", "many", "inner"];

  /* --- Small maths ---------------------------------------------------------- */

  function clamp(t, a, b) { a = a || 0; b = b === undefined ? 1 : b; return t < a ? a : t > b ? b : t; }
  function mix(a, b, t) { return a + (b - a) * t; }
  function smooth(t) { t = clamp(t); return t * t * (3 - 2 * t); }
  function soft(t) { t = clamp(t); return t * t * t * (t * (t * 6 - 15) + 10); }
  function out(t) { return 1 - Math.pow(1 - clamp(t), 4); }
  function mul(a, b) {                                   // 3x3, column-major
    var o = new Float32Array(9);
    for (var c = 0; c < 3; c++) for (var r = 0; r < 3; r++)
      o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
    return o;
  }
  function app(m, v) { return [0, 1, 2].map(function (r) { return m[r] * v[0] + m[3 + r] * v[1] + m[6 + r] * v[2]; }); }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function pose(yaw, tilt, roll) {
    var a = Math.cos(yaw), b = Math.sin(yaw), c = Math.cos(tilt), d = Math.sin(tilt), e = Math.cos(roll), f = Math.sin(roll);
    return mul(new Float32Array([e, f, 0, -f, e, 0, 0, 0, 1]), mul(new Float32Array([1, 0, 0, 0, c, d, 0, -d, c]), new Float32Array([a, 0, -b, 0, 1, 0, b, 0, a])));
  }

  /* --- The parts --------------------------------------------------------------
     8 floats a vertex: position, normal, and which way it moves when the frame
     changes shape, so a portrait frame can become a landscape one unbent. */

  function parts() {
    var v = [], ix = [], list = {};
    function part(name, f) { var a = ix.length; f(); list[name] = [ix.length - a, a * 4]; }
    /* A profile run round a rectangle with round corners, or round a circle. */
    function sweep(R, prof) {
      var n = 10, ring = [];
      for (var k = 0; k < 4; k++) for (var i = 0; i <= n; i++) {
        var a = (k + i / n) * Math.PI / 2;
        ring.push([Math.cos(a), Math.sin(a), k === 0 || k === 3 ? 1 : -1, k < 2 ? 1 : -1]);
      }
      for (var s = 0; s < prof.length - 1; s++) {
        var A = prof[s], B = prof[s + 1], l = Math.hypot(B[0] - A[0], B[1] - A[1]), no = (B[1] - A[1]) / l, nz = -(B[0] - A[0]) / l, base = v.length / 8;
        ring.forEach(function (r) { [A, B].forEach(function (p) { v.push((R + p[0]) * r[0], (R + p[0]) * r[1], p[1], no * r[0], no * r[1], nz, r[2], r[3]); }); });
        for (i = 0; i < ring.length; i++) {
          var q = base + i * 2, w = base + ((i + 1) % ring.length) * 2;
          ix.push(q, w, q + 1, q + 1, w, w + 1);
        }
      }
    }
    /* A block with softened edges; gx, gy say which sides move with the frame. */
    function block(h, r, gx, gy) {
      function cuts(H) { return [-H, -H + r * 0.3, -H + r, H - r, H - r * 0.3, H]; }
      for (var ax = 0; ax < 3; ax++) [-1, 1].forEach(function (d) {
        var u = (ax + 1) % 3, w = (ax + 2) % 3, U = cuts(h[u]), W = cuts(h[w]), base = v.length / 8;
        U.forEach(function (a) { W.forEach(function (b) {
          var p = [0, 0, 0]; p[ax] = d * h[ax]; p[u] = a; p[w] = b;
          var c = p.map(function (x, i) { return clamp(x, -h[i] + r, h[i] - r); }), n = p.map(function (x, i) { return x - c[i]; }), l = Math.hypot(n[0], n[1], n[2]) || 1;
          n = n.map(function (x) { return x / l; });
          v.push(c[0] + n[0] * r, c[1] + n[1] * r, c[2] + n[2] * r, n[0], n[1], n[2], gx * Math.sign(p[0]), gy * Math.sign(p[1]));
        }); });
        for (var i = 0; i < 5; i++) for (var j = 0; j < 5; j++) {
          var a = base + i * 6 + j, t = d > 0 ? [a, a + 6, a + 1, a + 1, a + 6, a + 7] : [a, a + 1, a + 6, a + 6, a + 1, a + 7];
          t.forEach(function (x) { ix.push(x); });
        }
      });
    }
    /* Clockwise from inside to outside, front being +z. */
    part("frame", function () { sweep(0.09, [[0.135, -0.13], [0.145, -0.12], [0.145, 0.085], [0.125, 0.105], [0.018, 0.105], [0.0, 0.09], [0.0, 0.03]]); });
    part("lip", function () { sweep(0.09, [[0.006, 0.02], [0.006, 0.112], [-0.004, 0.118], [-0.022, 0.118], [-0.030, 0.108], [-0.030, 0.02]]); });
    part("back", function () { block([0.20, 0.20, 0.05], 0.02, 1, 1); });
    part("edge", function () { sweep(0.09, [[0.020, -0.008], [0.020, 0.008], [0.0, 0.008], [0.0, -0.008]]); });
    part("rail", function () { block([0.020, 0.16, 0.020], 0.012, 0, 1); });
    part("foot", function () { block([0.050, 0.035, 0.115], 0.012, 0, 0); });
    part("bar", function () { block([0.30, 0.050, 0.048], 0.044, 1, 0); });
    part("shoe", function () { block([0.062, 0.115, 0.066], 0.016, 0, 0); });
    part("rim", function () { sweep(0.40, [[0.02, -0.03], [0.035, -0.015], [0.035, 0.03], [0.02, 0.045], [-0.010, 0.045], [-0.022, 0.030]]); });
    part("face", function () {
      var b = v.length / 8;
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(function (c) { v.push(0, 0, 0, 0, 0, 1, c[0], c[1]); });
      ix.push(b, b + 1, b + 2, b, b + 2, b + 3);
    });
    return { v: new Float32Array(v), ix: new Uint32Array(ix), list: list };
  }

  /* --- Shaders ------------------------------------------------------------------- */

  var HEAD = "#version 300 es\nprecision highp float;";
  var VERT = HEAD +
    "layout(location=0) in vec3 p;layout(location=1) in vec3 n;layout(location=2) in vec2 s;" +
    "uniform mat3 m;uniform vec3 org,at;uniform vec2 ext;uniform mat4 vp;out vec3 w,nn,lp;" +
    "void main(){lp=p+vec3(s*ext,0.);w=org+m*(lp+at);nn=m*n;gl_Position=vp*vec4(w,1.);}";

  /* Material along the line of sight. The window is a real one: the object
     stands behind it, and turning the frame looks in from another side. */
  var TVERT = HEAD +
    "layout(location=0) in vec4 p;uniform mat3 r;uniform vec2 shear,ext;uniform vec4 fit;out float d;" +
    "void main(){vec3 q=r*(p.xyz*fit.w)+fit.xyz;gl_Position=vec4((q.xy-q.z*shear)/ext,0.,1.);d=p.w*q.z*sqrt(1.+dot(shear,shear));}";
  var TFRAG = HEAD + "in float d;out vec4 c;void main(){c=vec4(gl_FrontFacing?d:-d);}";

  /* Metal is what it reflects, so the room is a photographer's: a long softbox
     overhead, a tall strip each side, a dark floor. */
  var ROOM = HEAD +
    "in vec3 w,nn,lp;out vec4 c;uniform vec3 eye,key;uniform float day;uniform vec2 ext;" +
    "float slab(vec2 q,vec2 h,float b){vec2 d=smoothstep(-b,b,h-abs(q));return d.x*d.y;}" +
    "float panel(vec3 o,vec3 r,int ax,float at,vec2 mid,vec2 half_,float b){" +
    " float dr=ax==0?r.x:(ax==1?r.y:r.z),da=at-(ax==0?o.x:(ax==1?o.y:o.z));float s=da/dr;" +
    " if(s<=0.||abs(dr)<1e-3)return 0.;vec3 h=o+r*s;vec2 q=ax==0?h.zy:(ax==1?h.xz:h.xy);" +
    " return slab(q-mid,half_,b*(1.+s*.12));}" +
    "vec3 room(vec3 o,vec3 r,float b){" +
    " vec3 k=mix(vec3(.008,.013,.026),vec3(.070,.095,.150),smoothstep(-.7,1.,r.y));" +
    " k=mix(k,vec3(.55,.60,.68)*(.65+.35*r.y),day*.55);" +
    " k+=vec3(1.,.97,.92)*2.4*panel(o,r,1,7.,vec2(-1.,2.4),vec2(5.4,1.6),b);" +
    " k+=vec3(1.,.95,.88)*1.9*panel(o,r,0,-7.5,vec2(2.6,.8),vec2(1.1,4.8),b);" +
    " k+=vec3(.62,.77,1.)*1.2*panel(o,r,0,8.,vec2(1.,0.),vec2(.8,5.),b);" +
    " k+=vec3(.9,.94,1.)*.45*panel(o,r,2,12.,vec2(3.6,3.),vec2(2.6,2.6),b*2.);" +
    " return k;}" +
    "const vec3 GOLD=vec3(.93,.645,.300);" +
    "vec3 tone(vec3 k){k*=1.05;k=(k*(2.51*k+.03))/(k*(2.43*k+.59)+.14);return pow(clamp(k,0.,1.),vec3(1./2.2));}" +
    "float line(float d,float h){float f=fwidth(d);return 1.-smoothstep(h,h+f*1.3+1e-5,abs(d));}";

  var METAL = ROOM +
    "uniform float gold,ticks,seal,glow,barY;uniform sampler2D mark;uniform vec2 grain;" +
    "void main(){" +
    " vec3 M=normalize(nn),V=normalize(eye-w);float cut=0.,g=gold,lamp=0.;" +
    // the scale: a division every twentieth, longer at the tens
    " if(ticks>0.&&dot(M,normalize(cross(dFdx(w),dFdy(w))))>.0){" +
    "  vec2 e=ext+vec2(.09);vec2 a=abs(lp.xy)-e;bool side=a.x>a.y;float along=side?lp.y:lp.x,across=(side?a.x:a.y);" +
    "  if(across>.02&&across<.125&&abs(along)<(side?ext.y:ext.x)){float t=along*20.,q=abs(fract(t+.5)-.5),n=floor(t+.5),fw=fwidth(t);" +
    "   float len=mod(abs(n),10.)<.5?.075:(mod(abs(n),5.)<.5?.052:.030);" +
    "   cut=(1.-smoothstep(.06,.06+fw*1.4,q))*(1.-smoothstep(.45,.9,fw))*step(across-.022,len);}}" +
    // the seal: seven segments round the mark, one for each question
    " if(seal>0.){float r=length(lp.xy)/.40;if(r>.99)discard;" +
    "  float a=atan(lp.x,lp.y)/6.2831853+.5/7.;a=fract(a)*7.;float id=floor(a),f=abs(fract(a)-.5);" +
    "  float ph=fwidth(r)*1.2;float gap=smoothstep(.465,.465-.012-ph,f*1.0);" +
    "  float band=smoothstep(.70,.70+ph,r)*(1.-smoothstep(.90,.90+ph,r));" +
    "  float seg=band*gap;float open=step(abs(id-" + OPEN + ".),.1);" +
    "  float inr=smoothstep(.725,.725+ph,r)*(1.-smoothstep(.875,.875+ph,r))*smoothstep(.445,.445-.012-ph,f);" +
    "  float on=step(id+.5,seal*7.5);" +
    "  g=mix(.0,1.,seg*on*(1.-open*inr));cut=(1.-seg)*.30*band+(band*(1.-gap))*.6+seg*open*inr*.70;" +
    "  vec2 uv=lp.xy/.40/1.06+.5;float h=texture(mark,uv).a;vec2 z=vec2(.006,0.),d=vec2(texture(mark,uv+z.xy).a-texture(mark,uv-z.xy).a,texture(mark,uv+z.yx).a-texture(mark,uv-z.yx).a);" +
    "  if(r<.66){g=max(g,h);M=normalize(M+vec3(-d*.45,0.));cut=max(cut,(1.-h)*.28);}" +
    "  float tk=abs(fract(atan(lp.x,lp.y)/6.2831853*140.+.5)-.5);if(r>.925)cut=max(cut,(1.-smoothstep(.12,.3,tk))*.5);}" +
    " vec3 f0=mix(mix(vec3(.20,.245,.32),vec3(.27,.33,.43),day),GOLD,g);" +
    " float nv=max(dot(M,V),.001);vec3 F=f0+(1.-f0)*pow(1.-nv,5.)*.6;" +
    " vec3 R=reflect(-V,M),S=vec3(grain,0.);" +
    " float gr=fract(sin(floor(dot(lp.xy,grain.yx)*420.)*12.9898)*43758.5453)-.5;S=S*(1.+gr*.7);f0*=1.+gr*.10;" +
    " vec3 k=room(w,R,.5)*.5+room(w,normalize(R+S*.16),.9)*.25+room(w,normalize(R-S*.16),.9)*.25;" +
    " vec3 H=normalize(key+V);float nh=max(dot(M,H),0.),nl=max(dot(M,key),0.);" +
    " vec3 col=F*k+F*pow(nh,90.)*2.4*nl+f0*(nl*.24+.03+day*.09);" +
    " col*=1.-cut*.78;" +
    " col+=glow*vec3(1.,.84,.56)*exp(-abs(lp.y+.030)*70.)*step(abs(lp.x),ext.x+.05)*step(lp.z,.03);" +
    " c=vec4(tone(col),1.);}";

  /* What the seven readings look like, all taken from the same image. */
  var READ =
    "uniform sampler2D thick;uniform vec2 win;" +
    "float T(vec2 q){return texture(thick,q/win*.5+.5).r;}" +
    "vec2 G(vec2 q,float e){return vec2(T(q+vec2(e,0.))-T(q-vec2(e,0.)),T(q+vec2(0.,e))-T(q-vec2(0.,e)))/(2.*e);}" +
    "float B(vec2 q){return (T(q)*2.+T(q+vec2(.024,.0))+T(q-vec2(.024,.0))+T(q+vec2(.0,.024))+T(q-vec2(.0,.024))+T(q+vec2(.017))+T(q-vec2(.017))+T(q+vec2(.017,-.017))+T(q-vec2(.017,-.017)))/10.;}" +
    "float iso(float t,float n){if(t<.04)return 0.;float a=t*n,f=fwidth(a);return (1.-smoothstep(.0,f*1.4,abs(fract(a+.5)-.5)))*(1.-smoothstep(.35,.9,f));}" +
    "float ring(vec2 q,float r){return line(length(q)-r,.0035);}" +
    "float corner(vec2 q,vec2 h,float l){vec2 a=abs(q);return line(max(a.x-h.x,a.y-h.y),.004)*step(h.x-l,a.x)*step(h.y-l,a.y);}";

  var FILM = ROOM + READ +
    "uniform sampler2D reel;uniform vec4 look;uniform vec2 spot;uniform float bar,trail,mark,film,seed,lit,near,inner;uniform sampler2D light;uniform vec2 deep;" +
    "float hash(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233))+seed)*43758.5453);}" +
    "void main(){vec2 q=lp.xy;" +
    // leaning in on the finding
    " vec2 z=mix(q,spot+(q-spot)*.62,near);" +
    " float t=T(z);float v=1.-exp(-max(t,0.)*look.x);v=clamp((v-look.y)/(look.z-look.y),0.,1.);v=pow(v,look.w);" +
    " vec3 col=mix(vec3(.0035,.0075,.018),vec3(.055,.105,.190),smoothstep(0.,.38,v));" +
    " col=mix(col,vec3(.36,.50,.66),smoothstep(.28,.72,v));col=mix(col,vec3(.92,.96,1.),smoothstep(.66,1.,v));" +
    " col*=.93+.14*hash(floor(gl_FragCoord.xy));" +
    // the gantry's light, and the reading it leaves behind
    " float d=q.y-bar;col*=1.+lit*(1.5*exp(-abs(d)*7.)+.25*exp(-abs(d)*1.4));" +
    " col+=lit*vec3(1.,.80,.50)*(.9*exp(-abs(d)*130.)+.05*exp(-abs(d)*11.));" +
    " float back=trail>.98?step(0.,d):exp(-max(d,0.)*2.1)*step(0.,d);" +
    " float ink=iso(B(z),6.)*.60+line(fract(q.y*2.+.5)-.5,.004)*.18+line(fract(q.x*2.+.5)-.5,.004)*.18;" +
    " col=mix(col,vec3(.95,.66,.30)*(.55+v),clamp(ink*back*trail,0.,1.)*.85);" +
    " vec2 s=(z-spot);float b=corner(s,vec2(.150,.135),.05);" +
    " col=mix(col,vec3(1.,.74,.36),clamp(b*mark,0.,1.));" +
    // the second film stands inside the chest. Its ground is navy, so red alone says
    // where the gold is; the bones in front of it still show through
    " if(inner>.001){vec2 g=(q-deep)/vec2(1.72,.9675);vec3 m=pow(texture(light,g*.5+.5).rgb,vec3(2.2));" +
    "  float edge=(1.-smoothstep(.80,1.,abs(g.x)))*(1.-smoothstep(.80,1.,abs(g.y)))*inner;" +
    "  float k=smoothstep(.035,.20,m.r)*edge;" +
    "  col=mix(col*(1.-.38*inner),m*vec3(.92,.90,.95)*(1.+.5*v),k*.94)+m*vec3(1.,.9,.75)*edge*(1.-k)*1.3;}" +
    " vec2 fu=q/ext*.5+.5;vec3 mv=pow(texture(reel,vec2(fu.x,fu.y)).rgb,vec3(2.2));col=mix(col,mv*1.05,film);" +
    // the shade of the frame on the glass, then the room in it
    " vec2 e=ext-abs(q);float in_=min(e.x,e.y);col*=mix(.35,1.,smoothstep(0.,.10,in_))*(e.y<.16&&q.y>0.?mix(.72,1.,smoothstep(.0,.16,e.y)):1.);" +
    " vec3 M=normalize(nn),V=normalize(eye-w);float fr=.035+.6*pow(1.-max(dot(M,V),0.),5.);" +
    " col+=room(w,reflect(-V,M),.5)*fr*mix(1.,.6,film)*mix(1.,.18,inner);" +
    " c=vec4(tone(col*1.12),1.);}";

  /* One sheet: clear glass, a fine edge, and its own reading in gold. */
  var SHEET = ROOM + READ +
    "uniform float on,which,alpha;uniform vec2 spot;uniform vec4 look;" +
    "void main(){vec2 q=lp.xy;float t=T(q);int k=int(which+.5);float a=0.;" +
    " if(k==0){a=iso((B(q)*2.+B(q+vec2(.04,.0))+B(q-vec2(.04,.0))+B(q+vec2(.0,.04))+B(q-vec2(.0,.04)))/6.,5.);}" +
    " else if(k==1){vec2 s=q-spot;a=corner(s,vec2(.17,.155),.06)+ring(s,.11)+ring(s,.30)*.45+line(s.x,.0025)*step(.17,abs(s.y))*.35+line(s.y,.0025)*step(.17,abs(s.x))*.35;}" +
    " else if(k==2){a=corner(q-vec2(0.,.12),vec2(.90,.92),.22)+corner(q-vec2(0.,.12),vec2(.12,.12),.03)+line(q.x,.002)*.45*step(.12,abs(q.y-.12))+line(q.y-.12,.002)*.45*step(.12,abs(q.x));}" +
    " else if(k==3){vec2 s=q-spot;float x=s.x,e=.52;a=line(s.y,.0025)*step(0.,x)*step(x,e);" +
    "  a+=(line(x,.0035)+line(x-e,.0035))*step(abs(s.y),.11);float n=x*20.;a+=(1.-smoothstep(.06,.06+fwidth(n)*1.3,abs(fract(n+.5)-.5)))*step(abs(s.y+.022),.022)*step(0.,x)*step(x,e);" +
    "  a+=ring(s,.095)+line(q.x-spot.x-e,.0015)*.4;}" +
    " else if(k==4){float d=abs(t-T(vec2(-q.x,q.y)));vec2 h=fract(q*26.)-.5;a=(1.-smoothstep(d*.34,d*.34+.12,length(h)))*smoothstep(.10,.35,d)+line(q.x,.003);}" +
    " else if(k==5){float u=length(G(q,.05))*.16;vec2 h=fract(mat2(.707,.707,-.707,.707)*q*30.)-.5;a=(1.-smoothstep(u*.40,u*.40+.10,length(h)))*smoothstep(.06,.25,u);}" +
    " else{for(int i=0;i<3;i++){float f=float(i);float g=length(G(q*(1.+.05*f)+vec2(.035,.02)*f,.012));a=max(a,smoothstep(2.6,5.2,g)*(.75-.24*f));}}" +
    " vec2 cr=max(abs(q)-ext+.085,0.);if(length(cr)>.085)discard;a=clamp(a,0.,1.);vec3 M=normalize(nn),V=normalize(eye-w);if(dot(M,V)<0.)M=-M;" +
    " float fr=.045+.7*pow(1.-max(dot(M,V),0.),4.);vec3 gl=room(w,reflect(-V,M),.6)*mix(1.,.22,day);" +
    " vec3 ink=mix(vec3(.50,.60,.74),vec3(1.,.72,.33),on);float ia=a*mix(.20,.95,on);" +
    " float v=clamp((1.-exp(-max(t,0.)*look.x)-look.y)/(look.z-look.y),0.,1.);v=pow(v,look.w);" +
    " vec3 xr=mix(vec3(.002,.006,.016),vec3(.055,.105,.19),smoothstep(0.,.5,v));xr=mix(xr,vec3(.36,.47,.62),smoothstep(.4,1.,v));" +
    " vec3 body=mix(vec3(.13,.20,.33),xr,on);float ba=mix(mix(.05,.11,day),.93,on);" +
    " float A=1.-(1.-ia)*(1.-ba);vec3 col=(ink*ia+body*ba*(1.-ia));col+=gl*fr*.8;A=clamp(A+fr*.35*dot(gl,vec3(.33)),0.,1.);" +
    " c=vec4(pow(clamp(col,0.,1.),vec3(1./2.2))*alpha,A*alpha);}";

  /* What it stands on: nothing, but a soft shade behind it. */
  var SHADE = ROOM +
    "uniform float alpha;uniform vec2 body;void main(){vec2 q=lp.xy;vec2 d=abs(q)-body;float o=length(max(d,0.))+min(max(d.x,d.y),0.);" +
    "float a=(1.-smoothstep(-.35,.62,o));c=vec4(vec3(.012,.026,.062)*a*alpha,a*alpha);}";

  /* --- Where everything is ------------------------------------------------------------ */

  var sim = { at: 0, clock: 0, to: [0, 0], moved: -1e9, touch: false, s: [2.2, 3.0, 3.8, 4.8, 6.2].map(function (r) { return { r: r, v: [0, 0, 0, 0] }; }) };
  function step(now) {
    // A slow device shows fewer frames, not slower movement.
    var left = Math.min(0.3, Math.max(0, (now - sim.at) / 1000));
    sim.at = now;
    for (; left > 0.0001; left -= 0.02) move(Math.min(left, 0.02), now);
  }
  function move(dt, now) {
    sim.clock += dt;
    // A lifted finger points nowhere; a resting mouse still does.
    if (sim.touch && now - sim.moved > 1200) { var f = Math.exp(-dt * 1.2); sim.to[0] *= f; sim.to[1] *= f; }
    sim.s.forEach(function (s) {
      for (var a = 0; a < 2; a++) {
        s.v[a + 2] += ((sim.to[a] - s.v[a]) * s.r * s.r - s.v[a + 2] * 1.8 * s.r) * dt;
        s.v[a] += s.v[a + 2] * dt;
      }
    });
  }
  function onPoint(x, y, touch) {
    sim.to[0] = clamp(x / window.innerWidth * 2 - 1, -1, 1);
    sim.to[1] = clamp(y / window.innerHeight * 2 - 1, -1, 1);
    sim.moved = performance.now();
    sim.touch = touch;
  }

  var track = document.querySelector("[data-exam-track]"), vision = track && track.querySelector("[data-exam-stage]");
  var names = Array.prototype.slice.call(document.querySelectorAll("[data-exam-name]"));
  var inside = false, pan = 0;

  /* How one section places the instrument now: middle, scale, and its STATE. */
  function place(el) {
    var b = el.getBoundingClientRect(), note = el.querySelector("p"), vh = window.innerHeight, nav = 72, st = STATE[el.dataset.exam], o = { key: el.dataset.exam, part: {} };
    o.part[o.key] = 1;
    KEYS.forEach(function (k) { o[k] = st[k] || 0; });
    // A caption under it keeps its own room.
    if (note) b = { left: b.left, width: b.width, top: b.top, height: b.height - note.offsetHeight - 16, bottom: b.bottom - note.offsetHeight - 16 };
    var wide = o.film ? 2 * WIDE[0] + 0.75 : 2 * TALL[0] + 0.90, high = o.film ? 2 * WIDE[1] + 0.52 : 2 * TALL[1] + (inside ? 0.8 : 0.52);
    wide += o.spread * (inside ? 0.7 : 0.25);
    var room = Math.min(b.height, vh - nav - 40);
    o.unit = Math.min(b.width / wide, room / high) * o.size;
    var half = Math.min(b.height, high * o.unit) / 2;
    o.x = b.left + b.width / 2;
    o.y = inside ? b.top + b.height / 2 : clamp((vh + nav) / 2, b.top + half, Math.max(b.top + half, b.bottom - half));
    o.box = b;
    o.run = clamp((vh * 0.72 - b.top) / Math.max(1, b.height * 0.9));
    if (o.bar) o.sweep = mix(1.12, -1.22, inside ? clamp((vh * 0.75 - b.top) / (vh * 0.55)) : o.run);
    return o;
  }

  /* Where it stands at this moment: one instrument between two sections, or on a
     phone one in each. V is how far the last act has run. */
  function journey(dt, snap) {
    var i;
    inside = narrow.matches;
    var vh = window.innerHeight, all = spots.map(place), views = [];
    if (inside) {
      // One in each section on screen, going by with the page.
      views = all.filter(function (o) { return o.box.bottom > -120 && o.box.top < vh + 120; });
    } else {
      // One, on its way between the section behind and the section ahead.
      var o = all[0];
      for (i = 1; i < all.length; i++) {
        var top = spots[i].closest("section").getBoundingClientRect().top, t = soft((vh * 0.92 - top) / (vh * 0.74));
        if (t <= 0) break;
        var n = all[i], r = {};
        KEYS.concat(["x", "y", "unit"]).forEach(function (k) { r[k] = mix(o[k], n[k], t); });
        r.sweep = n.bar ? n.sweep : o.sweep;
        r.key = t > 0.5 ? n.key : o.key;
        r.part = {};
        for (var k in o.part) r.part[k] = o.part[k] * (1 - t);
        r.part[n.key] = t;
        o = r;
      }
      // Gone with the last section, not left hanging over the footer.
      if (o.y > -vh) views = [o];
    }

    var V = 0;
    if (track) {
      var tb = track.getBoundingClientRect();
      var want = clamp(-tb.top / Math.max(1, tb.height - vh));
      pan = snap ? want : mix(pan, want, 1 - Math.exp(-dt * 7));
      V = pan;
      if (vision) {
        vision.style.setProperty("--say", (smooth((V - 0.26) / 0.10) * (1 - smooth((V - 0.60) / 0.07))).toFixed(3));
        vision.style.setProperty("--name", soft((V - 0.68) / 0.16).toFixed(3));
      }
    }
    return { views: views, V: V };
  }

  function gantryAt(o, ext, age, quiet) {
    // The gantry: by itself, or by the scroll, or parked at the top.
    var cycle = (sim.clock * 0.115 + 0.12) % 1, self = quiet ? 0.12 : mix(1.02, -1.02, 0.5 - 0.5 * Math.cos(cycle * Math.PI * 2)) * TALL[1];
    var rest = ext[1] + 0.09, bar = mix(self, rest, o.park), lit = 1 - o.park * 0.92;
    if (o.bar > 0.01) { bar = mix(bar, o.sweep * TALL[1], o.bar); lit = Math.max(lit, o.bar); }
    bar = clamp(bar, -ext[1] - 0.02, ext[1] + 0.09);
    if (o.key === "hero") lit *= smooth((age - 1.2) / 1.2);
    return { bar: bar, lit: lit };
  }

  function lineUp(o, c) {
    // Four abreast, or two by two where the screen is narrow.
    var stand = spots.filter(function (e) { return e.dataset.exam === "vision"; })[0].getBoundingClientRect(), two = stand.width < stand.height * 1.9, gap = 3.2;
    var many = [0, 1, 2, 3].map(function (i) { return two ? [(i % 2 - 0.5) * gap, (0.5 - (i >> 1)) * 3.75 + 0.18, 0] : [(i - 1.5) * gap, 0.2, 0]; });
    var unit = o.unit;
    if (c > 0) {
      unit = mix(o.unit, Math.min(stand.width / (two ? 6.4 : 12.9), stand.height / (two ? 7.5 : 3.9)), c);
    }
    return { two: two, many: many, unit: unit };
  }

  // Its name, under it.
  function label(i, o, org, m, unit, k, c) {
    if (!names[i]) return;
    var p = add(org, app(m, [0, -1.62, 0])), n = DIST / (DIST - p[2]), stage = vision.getBoundingClientRect();
    names[i].style.transform = "translate(-50%,0) translate(" + (o.x + p[0] * n * unit - stage.left).toFixed(1) + "px," + (o.y - p[1] * n * unit - stage.top).toFixed(1) + "px)";
    names[i].style.opacity = smooth(k * 3 - 2) * smooth(c * 3 - 2);
  }

  /* The same journey without WebGL. The one instrument is laid together from drawings
     of itself at many angles: the two nearest angles and, on its way between sections,
     what it was and what it becomes. cw is how wide a drawing is, in the instrument's
     own units; from and span are its first angle and how far it turns. The gantry and
     the films are drawn live, in the drawing's own perspective. */
  var SHEETS = {
    turn: { n: 32, cols: 8, w: 560, h: 680, cw: 2.95, from: -0.86, span: 0.88 },
    day: { n: 48, cols: 8, w: 560, h: 680, cw: 2.95, from: -0.50, span: 1.55 },
    problem: { n: 24, cols: 6, w: 560, h: 680, cw: 2.95, from: -0.04, span: 0.76 },
    film: { n: 16, cols: 4, w: 760, h: 494, cw: 4.0, from: -0.42, span: 0.84 },
    checks: { n: 24, cols: 6, w: 600, h: 640, cw: 3.9, from: -0.82, span: 0.76 },
    seal: { n: 24, cols: 6, w: 560, h: 680, cw: 2.95, from: -0.70, span: 0.78 },
    trust: { n: 24, cols: 6, w: 600, h: 640, cw: 3.9, from: 0.62, span: 0.76 },
    four: { n: 16, cols: 2, w: 1280, h: 400, cw: 12.9, from: -0.42, span: 0.84 }
  };
  var DRAWN = { hero: "turn", problem: "problem", film: "film", inner: "turn", checks: "checks", how: "day", report: "seal", trust: "trust", more: "day", vision: "four", cta: "seal" };
  var turn = { on: false, raf: 0 };
  function turntable() {
    if (turn.on) return;
    turn.on = true;
    root.classList.add("no-exam");
    if (turn.wake) { turn.show(); return; }
    var folder = document.querySelector(".nav .brand img").src.replace(/[^\/]*$/, "");
    var K = 190, S = 840, prev = 0, born = 0, high = 0;
    var c = document.createElement("canvas"), g = c.getContext("2d"), desk = document.createElement("canvas"), d = desk.getContext("2d");
    var film = document.querySelector("#film [data-film-video]"), mark = document.querySelector('[data-film-video="inner"]');
    desk.width = desk.height = S;
    c.className = "exam-canvas";
    c.setAttribute("aria-hidden", "true");
    document.body.insertBefore(c, document.body.firstChild);

    function sheet(name) {
      var t = SHEETS[name];
      if (!t.im) {
        t.im = new Image();
        t.im.onload = function () {
          function ready() { t.ok = true; turn.show(); }
          // Unpacked away from the page, so arriving does not interrupt the movement.
          if (t.im.decode) t.im.decode().then(ready, ready); else ready();
        };
        t.im.src = folder + "examination-" + name + ".webp";
      }
      return t;
    }
    // The two angles nearest to yaw, adding up to exactly one drawing.
    function angles(t, yaw, each) {
      var f = clamp((yaw - t.from) / t.span) * (t.n - 1), a = Math.min(t.n - 2, Math.floor(f));
      [[a, 1 - f + a], [a + 1, f - a]].forEach(function (q) { if (q[1] > 0.002) each(q[0] % t.cols * t.w, Math.floor(q[0] / t.cols) * t.h, q[1]); });
    }
    function lay(name, yaw, much, sx, sy) {
      var t = sheet(name), w = t.cw * K * sx, h = t.cw * K * t.h / t.w * sy;
      d.globalCompositeOperation = "lighter";
      angles(t, yaw, function (x, y, a) { d.globalAlpha = a * much; d.drawImage(t.im, x, y, t.w, t.h, (S - w) / 2, (S - h) / 2, w, h); });
      d.globalAlpha = 1;
      d.globalCompositeOperation = "source-over";
    }

    /* The gantry, where the drawing's own lens would put it. */
    function gantry(g, cx, cy, k, m, at, lit, much) {
      function dot(x, y, z) { var v = app(m, [x, y, z]), n = DIST / (DIST - v[2]); return [cx + v[0] * n * k, cy - v[1] * n * k, n]; }
      g.save();
      g.globalAlpha = much;
      if (lit > 0.01) {
        var mid = dot(0, at, 0.05)[1], reach = 0.47 * k;
        g.save();
        g.beginPath();
        [[-1, 1], [1, 1], [1, -1], [-1, -1]].forEach(function (e, i) { var q = dot(e[0] * TALL[0], e[1] * TALL[1], 0.05); g[i ? "lineTo" : "moveTo"](q[0], q[1]); });
        g.clip();
        g.globalCompositeOperation = "screen";
        var l = g.createLinearGradient(0, mid - reach, 0, mid + reach);
        [[0, "120,160,210", 0], [0.44, "150,185,230", 0.2], [0.5, "255,214,150", 0.55], [0.56, "150,185,230", 0.2], [1, "120,160,210", 0]].forEach(function (e) { l.addColorStop(e[0], "rgba(" + e[1] + "," + e[2] * lit + ")"); });
        g.fillStyle = l;
        g.fillRect(cx - 2 * k, mid - reach, 4 * k, 2 * reach);
        g.restore();
      }
      var a = dot(-TALL[0] - 0.28, at, 0.245), b = dot(TALL[0] + 0.28, at, 0.245), dx = b[0] - a[0], dy = b[1] - a[1], len = Math.sqrt(dx * dx + dy * dy) || 1;
      g.transform(dx / len, dy / len, -dy / len, dx / len, a[0], a[1]);
      [0, len].forEach(function (x, i) {
        var z = (i ? b : a)[2] * k, steel = g.createLinearGradient(x - 0.055 * z, 0, x + 0.055 * z, 0);
        steel.addColorStop(0, "#5B6B86"); steel.addColorStop(0.5, "#3A4862"); steel.addColorStop(1, "#1F2A40");
        g.fillStyle = steel;
        g.fillRect(x - 0.055 * z, -0.095 * z, 0.11 * z, 0.19 * z);
      });
      var gold = g.createLinearGradient(0, -0.036 * k, 0, 0.036 * k);
      gold.addColorStop(0, "#8A6A2E"); gold.addColorStop(0.28, "#F3DFA6"); gold.addColorStop(0.55, "#C79E50"); gold.addColorStop(1, "#5E4519");
      g.fillStyle = gold;
      g.fillRect(0, -0.036 * k, len, 0.072 * k);
      g.restore();
    }

    // The second film with its ground faded out towards the edges.
    var pane = null;
    function glow() {
      var p;
      if (!pane) { pane = document.createElement("canvas"); pane.width = pane.height = 512; }
      p = pane.getContext("2d");
      p.globalCompositeOperation = "copy";
      p.drawImage(mark, 200, 60, 880, 600, 0, 0, 512, 512);
      p.globalCompositeOperation = "destination-in";
      var l = p.createRadialGradient(256, 256, 150, 256, 256, 254);
      l.addColorStop(0, "#000"); l.addColorStop(1, "rgba(0,0,0,0)");
      p.fillStyle = l;
      p.fillRect(0, 0, 512, 512);
      return pane;
    }

    // The first film, on the glass of the frame turned on its side.
    function reel(m, ext, much) {
      if (!film || film.readyState < 2) return;
      var n = 48, vw = film.videoWidth, vh = film.videoHeight, X = ext[0] - 0.03, Y = ext[1] - 0.03;
      var cw = Math.min(vw, vh * X / Y), ch = cw * Y / X, left = (vw - cw) / 2, top = (vh - ch) / 2;
      function dot(x, y) { var v = app(m, [x, y, 0.03]), p = DIST / (DIST - v[2]); return [S / 2 + v[0] * p * K, S / 2 - v[1] * p * K]; }
      d.save();
      d.globalAlpha = much;
      for (var i = 0; i < n; i++) {
        var a = mix(-X, X, i / n), p = dot(a, Y), q = dot(a, -Y), x = Math.round(p[0]), w = Math.round(dot(mix(-X, X, (i + 1) / n), Y)[0]) - x;
        if (w > 0) d.drawImage(film, left + cw * i / n, top, cw / n, ch, x, p[1], w, q[1] - p[1]);
      }
      d.restore();
    }

    function paint(o, age, V, quiet) {
      var s = sim.s, clock = sim.clock, come = out(age / 1.6), c = o.many * soft(V / 0.34), calm = o.many * soft((V - 0.60) / 0.24), breath = 1 - calm * 0.7;
      var yaw = o.yaw + s[1].v[0] * 0.34 * mix(1, 0.55, c) + Math.sin(clock * 0.42) * 0.075 * breath;
      var tilt = s[1].v[1] * 0.24 * mix(1, 0.6, c) + Math.sin(clock * 0.33 + 1) * 0.03 * breath;
      if (o.key === "hero") { yaw = mix(-0.84, yaw, come); o.y += (1 - come) * 40; }
      var ext = [mix(TALL[0], WIDE[0], o.film), mix(TALL[1], WIDE[1], o.film)], G = gantryAt(o, ext, age, quiet), L = lineUp(o, c), unit = L.unit;
      var x = o.x + L.many[0][0] * c * unit, y = o.y - L.many[0][1] * c * unit, line = c > 0 && sheet("four").ok, gone = line ? smooth(c * 2 - 1) : 0;

      if (gone < 1) {
        d.clearRect(0, 0, S, S);
        // What it is here, over what it always is underneath.
        var base = 1, over = [];
        for (var key in o.part) {
          var name = DRAWN[key], a = smooth((o.part[key] - 0.55) / 0.45);
          if (a > 0 && !/^(turn|day|four)$/.test(name) && sheet(name).ok) { over.push([name, a]); base -= a; }
        }
        if (base > 0.002) {
          var day = sheet("day").ok ? smooth((o.day - 0.1) / 0.35) : 0, sx = ext[0] / TALL[0], sy = ext[1] / TALL[1];
          if (day < 1) lay("turn", yaw, base * (1 - day), sx, sy);
          if (day > 0) lay("day", yaw, base * day, sx, sy);
          // The second film, inside the chest: light only, so its dark ground adds nothing.
          if (mark && mark.readyState > 1 && mark.currentTime > 0 && o.inner > 0.01) {
            var w = 760 * Math.cos(yaw), lens = pose(clamp(yaw, -0.86, 0.02), 0.10, 0.035);
            d.save();
            d.beginPath();
            [[-1, 1], [1, 1], [1, -1], [-1, -1]].forEach(function (e, i) { var v = app(lens, [e[0] * 0.95 * TALL[0], e[1] * 0.96 * TALL[1], 0.03]), n = DIST / (DIST - v[2]); d[i ? "lineTo" : "moveTo"](S / 2 + v[0] * n * K, S / 2 - v[1] * n * K); });
            d.clip();
            d.globalCompositeOperation = "screen";
            d.globalAlpha = o.inner;
            d.drawImage(glow(), S / 2 - w * 0.344 + yaw * -50, S / 2 - 234, w * 0.688, 357);
            d.restore();
          }
          gantry(d, S / 2, S / 2, K, pose(clamp(yaw, day > 0.5 ? -0.5 : -0.86, day > 0.5 ? 1.05 : 0.02), 0.10, mix(0.035, 0.02, day)), G.bar, G.lit, base * (1 - o.film));
        }
        over.forEach(function (q) {
          var wide = q[0] === "film";
          lay(q[0], yaw, q[1], wide ? ext[0] / WIDE[0] : 1, wide ? ext[1] / WIDE[1] : 1);
          if (wide) reel(pose(clamp(yaw, -0.42, 0.42), 0.05, 0), ext, q[1]);
        });

        // Leaned towards the cursor: each row a little nearer or further than the last.
        var size = S / K * unit, end = Math.min(high, Math.round(y + size * 0.53)), sn = Math.sin(tilt) / 5, cs = Math.cos(tilt);
        g.globalAlpha = (1 - gone) * (o.key === "hero" ? smooth(age / 0.5) : 1);
        for (var row = Math.max(0, Math.round(y - size * 0.53)); row < end; row += 4) {
          var u0 = (y - row) / unit, u1 = (y - row - 4) / unit, y0 = u0 / (cs + u0 * sn), y1 = u1 / (cs + u1 * sn), across = size / (1 - (y0 + y1) / 2 * sn);
          var a0 = S / 2 - y0 * K, a1 = S / 2 - y1 * K;
          if (a0 >= 0 && a1 <= S) g.drawImage(desk, 0, a0, S, a1 - a0, x - across / 2, row, across, 4);
        }
        g.globalAlpha = 1;
      }
      if (!line) return;
      var t = SHEETS.four, px = t.w / t.cw;
      L.many.forEach(function (q, i) {
        var k = i ? soft(V / 0.34 * 1.5 - 0.18 * i) * o.many : 1, much = i ? k : gone, home = L.two ? 0 : i - 1.5;
        var ty = clamp(yaw - home * 0.20 * c * (1 - calm), t.from, t.from + t.span), m = pose(ty, 0.05, 0);
        var org = i ? [q[0] * mix(2.2, 1, k), q[1] * mix(1.6, 1, k), 0] : [q[0] * c, q[1] * c, 0], z = unit * (i ? mix(0.6, 1, k) : 1);
        if (much > 0.002) {
          var X = o.x + org[0] * unit, Y = o.y - org[1] * unit, w = 3.2 * z, h = t.h / px * z;
          g.globalCompositeOperation = "lighter";
          angles(t, ty, function (sx, sy, a) { g.globalAlpha = a * much; g.drawImage(t.im, sx + t.w / 2 + ((i - 1.5) * 3.2 - 1.6) * px, sy, 3.2 * px, t.h, X - w / 2, Y - h / 2 + 0.2 * z, w, h); });
          g.globalCompositeOperation = "source-over";
          g.globalAlpha = 1;
          gantry(g, X, Y, z, m, mix(G.bar, Math.sin(clock * 0.72 + i * 0.9 * (1 - calm)) * TALL[1] * 0.98, c), 1, much);
        }
        label(i, o, org, m, unit, k, c);
      });
    }

    function spin(now) {
      turn.raf = 0;
      if (!turn.on || document.hidden || !SHEETS.turn.ok) return;
      var quiet = held(), dt = prev ? Math.min(0.05, (now - prev) / 1000) : 0.016, dpr = clamp(window.devicePixelRatio || 1, 1, 1.5);
      prev = now;
      if (!born) born = now;
      if (!quiet) step(now);
      var wide = c.clientWidth, W = Math.round(wide * dpr), H;
      high = c.clientHeight; H = Math.round(high * dpr);
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, wide, high);
      spots.forEach(function (e) { var b = e.getBoundingClientRect(); if (b.top < high * 2.5 && b.bottom > -high) sheet(DRAWN[e.dataset.exam]); });
      var at = journey(dt, quiet);
      at.views.forEach(function (o) { paint(o, (now - born) / 1000, at.V, quiet); });
      if (!quiet) turn.wake();
    }
    turn.wake = function () { if (turn.on && !turn.raf) turn.raf = requestAnimationFrame(spin); };
    turn.show = function () {
      if (turn.on && SHEETS.turn.ok) { c.setAttribute("data-on", ""); root.classList.remove("no-exam"); root.classList.add("exam-on"); }
      turn.wake();
    };
    turn.hide = function () { turn.on = false; c.removeAttribute("data-on"); };
    sheet("turn");
    ["scroll", "resize", "pageshow", "harmony:motion"].forEach(function (n) { window.addEventListener(n, function () { turn.wake(); }, { passive: true }); });
    document.addEventListener("visibilitychange", function () { turn.wake(); });
  }

  var tries = 0;
  function again() {
    if (tries > 4) return;
    setTimeout(function () { if (document.hidden) { document.addEventListener("visibilitychange", again, { once: true }); return; } start(); }, 1500 * Math.pow(2, tries++));
  }

  function start() {
    var canvas = document.createElement("canvas");
    canvas.className = "exam-canvas";
    canvas.setAttribute("aria-hidden", "true");
    var gl = canvas.getContext("webgl2", { alpha: true, antialias: tries < 3, premultipliedAlpha: true, powerPreference: tries ? "default" : "high-performance" });
    if (!gl) { turntable(); again(); return; }
    if (!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"))) return turntable();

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
      for (var i = 0; i < n; i++) { var name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
      return { p: p, u: u };
    }
    var metal = program(VERT, METAL), film = program(VERT, FILM), sheet = program(VERT, SHEET), shade = program(VERT, SHADE), thick = program(TVERT, TFRAG);
    if (!metal || !film || !sheet || !shade || !thick) { turntable(); if (gl.isContextLost()) again(); return; }

    function mesh(m, sizes) {
      var a = gl.createVertexArray(), off = 0, stride = sizes.reduce(function (x, y) { return x + y; }, 0) * 4;
      gl.bindVertexArray(a);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, m.v, gl.STATIC_DRAW);
      sizes.forEach(function (n, i) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, off); off += n * 4; });
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.ix, gl.STATIC_DRAW);
      return { a: a, n: m.ix.length };
    }
    var P = parts(), body = mesh(P, [3, 3, 2]);

    /* The four things under examination. Only the chest is built at once; the
       others wait until the vision is near. look: exposure, black, white, curve. */
    var SUB = {
      chest:    { fit: [0, 0.02, -0.42, 0.90], look: [1.15, 0.13, 0.95, 1.25] },
      airliner: { fit: [0, 0.03, -0.30, 0.94], look: [2.3, 0.0, 0.92, 0.95] },
      bridge:   { fit: [0, 0.10, -0.42, 0.84], look: [2.6, 0.0, 0.95, 0.95] },
      bank:     { fit: [0, 0.06, -0.42, 0.90], look: [1.25, 0.0, 0.92, 1.05] }
    };
    function subject(name) {
      var s = SUB[name];
      if (s.mesh) return s;
      s.mesh = mesh(window.HarmonySubjects[name](), [4]);
      s.tex = gl.createTexture();
      s.fbo = gl.createFramebuffer();
      return s;
    }
    /* Expose the image: every surface adds its depth going in, takes it off coming out. */
    function expose(s, m, extra, W, H) {
      if (s.W !== W || s.H !== H) {
        gl.bindTexture(gl.TEXTURE_2D, s.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, W, H, 0, gl.RGBA, gl.HALF_FLOAT, null);
        [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]].forEach(function (k) { gl.texParameteri(gl.TEXTURE_2D, k[0], k[1]); });
        gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.tex, 0);
        s.W = W; s.H = H;
      }
      // Where the viewer is, as seen from the frame.
      var v = [m[2], m[5], Math.max(0.35, Math.abs(m[8]))];
      gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
      gl.viewport(0, 0, W, H);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(thick.p);
      gl.uniformMatrix3fv(thick.u.r, false, extra);
      gl.uniform2f(thick.u.shear, clamp(v[0] / v[2], -0.9, 0.9), clamp(v[1] / v[2], -0.9, 0.9));
      gl.uniform2f(thick.u.ext, TALL[0] + PAD, TALL[1] + PAD);
      gl.uniform4fv(thick.u.fit, s.fit);
      gl.bindVertexArray(s.mesh.a);
      gl.drawElements(gl.TRIANGLES, s.mesh.n, gl.UNSIGNED_INT, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      // The finding, on the glass.
      var f = add(app(extra, [-0.515 * s.fit[3], -0.215 * s.fit[3], 0.06 * s.fit[3]]), s.fit);
      s.deep = [0.38 * clamp(v[0] / v[2], -0.9, 0.9), 0.05 + 0.38 * clamp(v[1] / v[2], -0.9, 0.9)];
      s.spot = [f[0] - f[2] * clamp(v[0] / v[2], -0.9, 0.9), f[1] - f[2] * clamp(v[1] / v[2], -0.9, 0.9)];
    }

    function flat(unit, src) {
      var t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      if (src) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
      [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]].forEach(function (k) { gl.texParameteri(gl.TEXTURE_2D, k[0], k[1]); });
      gl.activeTexture(gl.TEXTURE0);
      return t;
    }
    var reel = flat(1), logo = flat(2), light = flat(3), video = document.querySelector("[data-film-video]"), inner = document.querySelector("[data-film-video=\"inner\"]");
    function put(unit, tex, src) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src); } catch (e) { /* not ready yet */ }
      gl.activeTexture(gl.TEXTURE0);
    }
    // The mark for the seal, and the film's first picture until it plays.
    var im = new Image();
    im.onload = function () {
      var c = document.createElement("canvas"), g = c.getContext("2d");
      c.width = c.height = 512;
      var k = 250 / Math.max(im.width, im.height);
      g.drawImage(im, 256 - im.width * k / 2, 256 - im.height * k / 2, im.width * k, im.height * k);
      put(2, logo, c);
      wake();
    };
    im.src = document.querySelector(".nav .brand img").src;
    var shown = -1, lit = -1;
    // The mark is not given away before its film runs, unless nothing will move.
    if (inner && held()) {
      var last = new Image();
      last.onload = function () { if (lit < 0) { put(3, light, last); wake(); } };
      last.src = inner.poster;
    }
    if (video && video.poster) {
      var poster = new Image();
      poster.onload = function () { if (shown < 0) { put(1, reel, poster); wake(); } };
      poster.src = video.poster;
    }

    gl.clearColor(0, 0, 0, 0);
    document.body.insertBefore(canvas, document.body.firstChild);

    /* --- Drawing -------------------------------------------------------------------- */

    function common(g, V, org, m, ext) {
      gl.useProgram(g.p);
      gl.uniformMatrix4fv(g.u.vp, false, V.vp);
      gl.uniform3f(g.u.eye, 0, 0, DIST);
      gl.uniform3f(g.u.key, -0.42, 0.66, 0.62);
      gl.uniform1f(g.u.day, V.day);
      gl.uniformMatrix3fv(g.u.m, false, m);
      gl.uniform3fv(g.u.org, org);
      gl.uniform3f(g.u.at, 0, 0, 0);
      gl.uniform2fv(g.u.ext, ext);
    }
    function piece(name) { gl.drawElements(gl.TRIANGLES, P.list[name][0], gl.UNSIGNED_INT, P.list[name][1]); }
    function bolt(name, x, y, z, ext, gold, o) {
      o = o || {};
      gl.uniform3f(metal.u.at, x, y, z);
      gl.uniform2fv(metal.u.ext, ext);
      gl.uniform1f(metal.u.gold, gold);
      gl.uniform1f(metal.u.ticks, o.ticks || 0);
      gl.uniform1f(metal.u.seal, o.seal || 0);
      gl.uniform1f(metal.u.glow, o.glow || 0);
      gl.uniform2f(metal.u.grain, o.grain ? 0 : 1, o.grain ? 1 : 0);
      piece(name);
    }

    /* One examination frame. e: { m, org, sub, ext, bar, lit, trail, near, mark, film, spread, seal, which } */
    function frame(V, e) {
      var s = SUB[e.sub], x = e.ext[0] + 0.30, y = e.ext[1];
      gl.bindVertexArray(body.a);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, s.tex);

      if (V.day > 0.01 || e.shade) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        common(shade, V, add(e.org, [0.10, -0.26, -0.75]), e.m, [x + 1, y + 1]);
        gl.uniform1f(shade.u.alpha, 0.34 * Math.max(V.day, e.shade || 0));
        gl.uniform2f(shade.u.body, x - 0.1, y + 0.05);
        piece("face");
        gl.depthMask(true);
      }
      gl.disable(gl.BLEND);

      common(metal, V, e.org, e.m, e.ext);
      gl.uniform1i(metal.u.mark, 2);
      bolt("frame", 0, 0, 0, e.ext, 0, { ticks: 1 });
      bolt("lip", 0, 0, 0, e.ext, 1);
      bolt("back", 0, 0, -0.09, e.ext, 0);
      // The gantry: two rails, and the bar that rides them.
      [-1, 1].forEach(function (d) {
        bolt("rail", d * x, 0, 0.20, [0, y], 0, { grain: 1 });
        [-1, 1].forEach(function (u) { bolt("foot", d * x, u * (y + 0.10), 0.11, [0, 0], 0); });
        bolt("shoe", d * x, e.bar, 0.215, [0, 0], 0);
      });
      bolt("bar", 0, e.bar, 0.245, [e.ext[0], 0], 1, { glow: e.lit * 1.6 });

      common(film, V, e.org, e.m, [e.ext[0] + PAD, e.ext[1] + PAD]);
      gl.uniform3f(film.u.at, 0, 0, 0.045);
      gl.uniform1i(film.u.thick, 0);
      gl.uniform1i(film.u.reel, 1);
      gl.uniform2fv(film.u.win, [TALL[0] + PAD, TALL[1] + PAD]);
      gl.uniform4fv(film.u.look, s.look);
      gl.uniform2fv(film.u.spot, s.spot);
      gl.uniform1f(film.u.bar, e.bar);
      gl.uniform1f(film.u.lit, e.lit * (1 - e.film));
      gl.uniform1f(film.u.trail, e.trail);
      gl.uniform1f(film.u.near, e.near);
      gl.uniform1f(film.u.mark, e.mark);
      gl.uniform1f(film.u.film, e.film);
      gl.uniform1f(film.u.inner, e.inner || 0);
      gl.uniform1i(film.u.light, 3);
      gl.uniform2fv(film.u.deep, s.deep);
      gl.uniform1f(film.u.seed, held() ? 0 : Math.floor(sim.clock * 9) % 7);
      piece("face");

      // Seven sheets, furthest first.
      if (e.spread > 0.005) {
        var order = [0, 1, 2, 3, 4, 5, 6].sort(function (a, b) { return place7[a] - place7[b]; });
        if (e.m[8] < 0) order.reverse();
        order.forEach(function (i) {
          var on = picked[i], z = 0.36 + place7[i] * 0.19 * e.spread, off = [e.lag[0] * place7[i] * 0.014, e.lag[1] * place7[i] * -0.014, z];
          common(metal, V, e.org, e.m, e.ext);
          bolt("edge", off[0], off[1], off[2], e.ext, on);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.depthMask(false);
          common(sheet, V, e.org, e.m, [e.ext[0] + 0.09, e.ext[1] + 0.09]);
          gl.uniform3fv(sheet.u.at, off);
          gl.uniform1i(sheet.u.thick, 0);
          gl.uniform2fv(sheet.u.win, [TALL[0] + PAD, TALL[1] + PAD]);
          gl.uniform2fv(sheet.u.spot, s.spot);
          gl.uniform4fv(sheet.u.look, s.look);
          gl.uniform1f(sheet.u.on, on);
          gl.uniform1f(sheet.u.which, i);
          gl.uniform1f(sheet.u.alpha, smooth(e.spread * 2));
          piece("face");
          gl.depthMask(true);
          gl.disable(gl.BLEND);
        });
      }

      // The seal, struck a segment at a time.
      if (e.seal > 0.01) {
        var k = out(e.seal * 1.4), m = mul(e.m, pose((1 - k) * 2.2 + e.lag[0] * 0.10, e.lag[1] * 0.08, 0));
        var at = add(e.org, app(e.m, [-e.ext[0] * 0.80, -y * 0.80 - (1 - k) * 0.5, 0.46 + (1 - k) * 1.2]));
        common(metal, V, at, m, [0, 0]);
        gl.uniform1i(metal.u.mark, 2);
        bolt("rim", 0, 0, 0, [0, 0], 1);
        bolt("face", 0, 0, 0.034, [0.40, 0.40], 1, { seal: clamp(e.seal * 1.6 - 0.5, 0.02, 1) });
      }
    }

    var picked = [1, 0, 0, 0, 0, 0, 0], place7 = [6, 5, 4, 3, 2, 1, 0], chosen = 0;
    function asked() {
      var i = Array.prototype.slice.call(document.querySelectorAll("[data-checks] details")).findIndex(function (d) { return d.open; });
      if (i >= 0) chosen = i;
    }
    asked();
    document.querySelectorAll("[data-checks] details").forEach(function (d, i, all) {
      d.addEventListener("toggle", function () {
        // Older browsers ignore <details name>, so exclusivity is kept here too.
        if (d.open) all.forEach(function (o) { if (o !== d) o.open = false; });
        asked();
        wake();
      });
    });

    var prev = 0, slow = 0, count = 0, quality = Math.pow(0.75, tries), raf = 0, born = 0, first = true;


    function draw(now) {
      raf = 0;
      var w = canvas.clientWidth, h = canvas.clientHeight, quiet = held();
      if (!w || !h || document.hidden) return;
      var dt = prev ? Math.min(0.05, (now - prev) / 1000) : 0.016;
      // If this device cannot keep up, draw fewer pixels rather than fewer frames.
      if (prev && !quiet && now - prev < 2000) {
        slow = mix(slow, (now - prev) / 1000, 0.08);
        if (++count > (slow > 0.06 ? 10 : 40) && slow > 0.026) {
          if (quality > 0.5) { quality *= slow > 0.06 ? 0.7 : 0.82; count = 0; }
          // Under about eight a second even so: the drawn angles are smoother.
          else if (slow > 0.125 && count > 24) { drop(); return; }
        }
      }
      prev = now;
      if (!born) born = now;
      var age = (now - born) / 1000;
      var dpr = clamp((window.devicePixelRatio || 1) * quality, 0.75, w > 900 ? 1.75 : 2), W = Math.round(w * dpr), H = Math.round(h * dpr);
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      if (!quiet) step(now);
      for (var i = 0; i < 7; i++) {
        var go = quiet || first ? 1 : 1 - Math.exp(-dt * 6);
        picked[i] = mix(picked[i], +(i === chosen), go);
        // The question being asked stands in front, the rest in turn behind it.
        place7[i] = mix(place7[i], 6 - (i - chosen + 7) % 7, go);
      }

      var at = journey(dt, quiet || first), V = at.V;
      gl.viewport(0, 0, W, H);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      if (video && video.readyState > 1 && video.currentTime !== shown) { shown = video.currentTime; put(1, reel, video); }
      if (inner && inner.readyState > 1 && inner.currentTime > 0 && inner.currentTime !== lit) { lit = inner.currentTime; put(3, light, inner); }

      at.views.forEach(function (o) { scene(o, w, h, dpr, age, V, quiet); });
      first = false;
      if (!canvas.hasAttribute("data-on")) { canvas.setAttribute("data-on", ""); if (turn.hide) turn.hide(); root.classList.remove("no-exam"); root.classList.add("exam-on"); }
      if (!quiet) wake();
    }

    function scene(o, w, h, dpr, age, V, quiet) {
      var s = sim.s, clock = sim.clock, come = out(age / 2.6), c = o.many * soft(V / 0.34), calm = o.many * soft((V - 0.60) / 0.24);
      var hero = o.key === "hero" ? 1 : 0;
      var breath = 1 - calm * 0.7;
      var yaw = o.yaw + s[1].v[0] * 0.34 * mix(1, 0.55, c) + Math.sin(clock * 0.31) * 0.045 * breath;
      var tilt = o.tilt + s[1].v[1] * 0.24 * mix(1, 0.6, c) + Math.sin(clock * 0.23 + 1) * 0.022 * breath;
      if (hero) { yaw = mix(-1.5, yaw, come); o.y += (1 - come) * 40; }
      var ext = [mix(TALL[0], WIDE[0], o.film), mix(TALL[1], WIDE[1], o.film)];

      var G = gantryAt(o, ext, age, quiet), bar = G.bar, lit = G.lit, trail = o.read;

      var L = lineUp(o, c), two = L.two, many = L.many, unit = L.unit;

      // The same lens everywhere, aimed at where it stands.
      var sx = 2 * DIST * unit / w, sy = 2 * DIST * unit / h, ox = (o.x - w / 2) * 2 / w, oy = -(o.y - h / 2) * 2 / h;
      var near = 2, far = 60, D = 1 / (near - far), z = -DIST;
      var view = {
        day: o.day,
        vp: new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, -ox, -oy, (far + near) * D, -1, -ox * z, -oy * z, (far + near) * D * z + 2 * far * near * D, -z])
      };
      var px = Math.min(1100, Math.max(280, Math.round(unit * dpr * 2.5 * 1.25 / 64) * 64));

      var set = c > 0.001 ? ["chest", "airliner", "bridge", "bank"] : ["chest"];
      gl.enable(gl.DEPTH_TEST);
      set.forEach(function (name, i) {
        var q = many[i], k = i ? soft(V / 0.34 * 1.5 - 0.18 * i) * o.many : 1, home = two ? 0 : (i - 1.5);
        // They stand in a shallow arc, then fall into line.
        var turn = yaw - home * 0.20 * c * (1 - calm), m = pose(turn + (1 - k) * 1.2, tilt, o.roll);
        var org = [q[0] * c + o.spread * 0.42 * Math.sign(-yaw), q[1] * c, -Math.abs(home) * 0.12 * c * (1 - calm)];
        if (i) { org = [q[0] * mix(3.2, 1, k), q[1] * mix(1.6, 1, k), org[2] - (1 - k) * 6]; if (k < 0.002) return; }
        var sub = subject(name), free = pose(s[3].v[0] * 0.20 + Math.sin(clock * 0.27 + i) * 0.07, s[3].v[1] * 0.12, 0);
        expose(sub, m, free, Math.round(px * 0.8 / 16) * 16, px);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.enable(gl.DEPTH_TEST);
        frame(view, {
          m: m, org: org, sub: name, ext: ext, bar: mix(bar, Math.sin(clock * 0.72 + i * 0.9 * (1 - calm)) * TALL[1] * 0.98, c), lit: lit, trail: trail, near: o.near, mark: i ? 0 : o.mark,
          film: o.film, inner: i ? 0 : o.inner, spread: o.spread, seal: o.seal, lag: [s[4].v[0] - s[0].v[0] + s[4].v[0] * 0.6, s[4].v[1] - s[0].v[1] + s[4].v[1] * 0.6]
        });
        if (c > 0) label(i, o, org, m, unit, k, c);
      });
    }

    function wake() { if (!raf) raf = requestAnimationFrame(draw); }

    window.addEventListener("scroll", wake, { passive: true });
    window.addEventListener("resize", wake);
    document.addEventListener("visibilitychange", function () { prev = 0; wake(); });
    window.addEventListener("harmony:motion", function () { prev = 0; sim.at = performance.now(); wake(); });
    window.addEventListener("pageshow", function () { prev = 0; wake(); });
    function drop() {
      canvas.remove();
      root.classList.remove("exam-on");
      wake = draw = function () {};
      turntable();
    }
    canvas.addEventListener("webglcontextlost", function () { if (canvas.parentNode) { drop(); again(); } });
    subject("chest");
    wake();
  }

  window.addEventListener("pointermove", function (e) { onPoint(e.clientX, e.clientY, e.pointerType !== "mouse"); }, { passive: true });
  // A finger that scrolls has its pointer taken away; the touch still says where.
  window.addEventListener("touchmove", function (e) { if (e.touches[0]) onPoint(e.touches[0].clientX, e.touches[0].clientY, true); }, { passive: true });
  root.addEventListener("pointerleave", function () { sim.to[0] = sim.to[1] = 0; });
  start();
})();
