import * as T from "three";
import { draws, seedFraction } from "../utils/seed.js";
import type { VisibleSegment } from "./shatter-motion.js";

type Patch = Extract<VisibleSegment, { kind: "surface" }>;

// Scramble enters as a solid face with changing glyphs. Its exit
// dissolves the face itself and needs the translucent pass.
const letteringOnly = (s: Patch) =>
  s.phase === "entry" && s.effect === "scramble";

export function surfaceLayer(s: Patch) {
  if (s.progress < 0) return s.phase === "exit" ? "solid" : "hidden";
  if (s.progress >= 1) return s.phase === "entry" ? "solid" : "hidden";
  return letteringOnly(s) ? "solid" : "translucent";
}

const modes = {
  burn: 1,
  smoke: 2,
  teleport: 3,
  scan: 4,
  scramble: 5,
} satisfies Record<Patch["effect"], number>;

// [LAW:one-source-of-truth] The same stroke runs in opposite directions
// for complementary effects. Burning in deposits material behind the fire.
function appearance({ effect, phase, seed }: Patch) {
  const draw = draws(seed);
  const arrival = phase === "entry";
  return {
    reverse: arrival
      ? effect === "smoke" || effect === "teleport"
      : effect === "scan",
    mode: effect === "burn" && arrival ? -modes.burn : modes[effect],
    grain: 256 * (effect === "scan" ? seedFraction(seed) : draw("grain")),
    tempo: draw("tempo"),
    wind: 2 * draw("draft") - 1,
    lift: draw("lift"),
    glow: draw("glow"),
  };
}

// The shader works in the fitted face's local coordinates. Only the final
// position goes through the live panel projection, including while it resizes.
const varyings = `
  varying vec2 point;
  flat varying vec2 extent;
  flat varying vec2 origin;
  flat varying vec4 style;
  flat varying vec4 spark;
  flat varying vec4 stroke;
  flat varying float travel;
  flat varying float reach;
`;
const vertex = `
  attribute vec4 faceBox;
  attribute vec4 slot;
  attribute vec4 ignition;
  attribute vec4 variation;
  attribute vec2 timing;
  void main() {
    extent = faceBox.zw;
    origin = slot.xy;
    style = variation;
    spark = ignition;
    stroke = vec4(timing, slot.zw);

    float a = spark.x;
    float b = spark.z > 0. ? spark.z : a;
    float dx = max(max(min(a,b), 1. - max(a,b)), abs(a-b)*.5);
    reach = length(vec2(dx, max(spark.y, 1.-spark.y)*spark.w));

    float mode = slot.z;
    bool fume = mode <= ${modes.smoke}.;
    bool beam = mode == ${modes.teleport}.;
    travel = max(140., faceBox.y - view.y + 50.);
    // Limit fill to the support of this effect. A scan needs a narrow
    // skirt, whereas smoke and beam trails can reach across several rows.
    float above = beam ? travel : fume ? 168. : .5*extent.y + 5.;
    float below = beam ? 64. : fume ? 42. : .5*extent.y + 5.;
    float side = fume ? 64. : beam ? 40. : mode == ${modes.scan}. ? 32. : 0.;
    point = vec2(position.x * (extent.x + 2.*side), mix(-above, below, uv.y));
    gl_Position = projectPoint(faceBox.xy + (extent.x == 0. ? vec2(0.) : point), 0.);
  }
`;

const fragment = `
  vec2 sheetUV(vec2 local) {
    vec2 at = (origin + local) / page;
    return vec2(at.x, 1.-at.y);
  }
  vec4 faceAt(vec2 p) {
    vec2 local = p + .5*extent;
    if (any(lessThan(local,vec2(0.))) || any(greaterThanEqual(local,extent))) return vec4(0.);
    return readFace(sheetUV(local));
  }

  // The pattern is fixed on the paper. Only the plume's coordinates
  // rise, so flicker cannot bring an erased patch of text back.
  float hash(vec2 p) {
    vec3 v = fract(p.xyx * vec3(.1031,.11369,.13787));
    v += dot(v,v.yzx + 19.19);
    return fract((v.x + v.y) * v.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = smoothstep(vec2(0.),vec2(1.),fract(p));
    return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),
               mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x), f.y);
  }
  float turbulence(vec2 p) {
    mat2 turn = mat2(1.6,1.2,-1.2,1.6);
    float value = .53 * noise(p);
    p = turn*p + 17.;
    value += .27 * noise(p);
    p = turn*p + 13.;
    return value + .14*noise(p) + .06*noise(turn*p);
  }
  float falloff(float x) { return exp(-x*x); }
  float outside(vec2 p, vec2 halfExtent) {
    return length(max(abs(p) - halfExtent, 0.));
  }
  // Accumulate linear, premultiplied colors until display conversion.
  void coat(inout vec4 layer, vec3 color, float amount) {
    layer = mix(layer, vec4(color,1.), clamp(amount,0.,1.));
  }

  float ignitionTime(vec2 edge, float seed) {
    vec2 uv = edge/extent;
    vec2 scale = vec2(1., spark.w);
    float d = length((uv - spark.xy)*scale);
    if (spark.z > 0.) {
      vec2 second = vec2(spark.z,1.-spark.y);
      d = min(d,length((uv-second)*scale)+.075*reach*(style.y+1.));
    }
    float r = min(1., d/reach);
    float grain = turbulence(edge*mix(.068,.15,style.w)+seed);
    return mix(r,grain,mix(.21,.43,style.z)*smoothstep(0.,.36,r));
  }

  vec4 combustion(vec2 p, float age, float seed) {
    bool cool = stroke.z == ${modes.smoke}.;
    bool deposit = stroke.z < 0.;
    vec3 flame = cool ? vec3(.18,.68,1.) : vec3(1.,mix(.10,.29,style.w),.018);
    vec3 core = cool ? vec3(.85,1.,1.) : vec3(1.,.88,.43);
    float t = min(1., age/stroke.y);
    float front = t + (1.7*style.x-.85)*t*(1.-t);
    float wind = style.y;
    float distanceOut = outside(p,.5*extent);
    vec4 layer = vec4(0.);
    if (distanceOut < 32. && (t < 1. || deposit)) {
      float height = max(0., -p.y - .5*extent.y);
      float flicker = noise(p*vec2(.16,.055) + vec2(seed,6.*t));
      vec2 foot = p-vec2(height*(.28*wind+.42*(flicker-.5)),0.);
      vec2 edge = clamp(foot+.5*extent, vec2(.25), extent-.25);
      float d = ignitionTime(edge,seed) - (1.11*front-.055);
      if (deposit) d = -d;
      vec4 ink = faceAt(p);
      float heat = smoothstep(0.,.12,t)*(1.-smoothstep(.86,1.,t));
      vec3 charcoal = mix(ink.rgb,vec3(.016,.006,.012),heat*(1.-smoothstep(.015,.145,d)));
      coat(layer,charcoal,ink.a*smoothstep(-.01,.01,d));

      // Diagonal joins leave transparent corners inside a face's bounds.
      float fuel = texture2D(paint,sheetUV(edge)).a;
      float tongue = fuel*smoothstep(-3.,1.,-p.y-.5*extent.y)*(1.-smoothstep(16.,31.,height))
                   * smoothstep(.22,.75,flicker-height*mix(.013,.029,style.z))
                   * exp(-.3*max(0.,abs(foot.x)-.5*extent.x));
      float halo = falloff(d*6.)*(.75+.24*flicker)*exp(-.19*distanceOut)*(.25+.75*fuel);
      coat(layer,flame,heat*(halo+tongue*falloff((d+.11)*5.)));
      coat(layer,core,fuel*heat*falloff(d*29.)*exp(-.52*distanceOut));
    }

    float fade = smoothstep(0.,.34,front)*smoothstep(.015,.26,age)
               * (1.-smoothstep(.24+.32*style.x,1.,age));
    if (fade == 0.) return layer;
    float rise = age*mix(62.,111.,style.z)*(cool ? .68 : 1.);
    float drift = age*(30.*wind+10.*sin(seed+age*6.));
    vec2 q = p-vec2(drift,-rise);
    q.x += .24*wind*q.y + age*7.*sin(seed+.08*q.y);
    float spread = smoothstep(0.,1.,front);
    vec2 radius = vec2(extent.x*mix(.12,.31+.17*style.w,spread)+29.*age,
                       10.+mix(33.,51.,style.w)*age);
    vec2 offset = extent*(1.-spread);
    vec2 puff = (q-(spark.xy-.5)*offset)/radius;
    float r2 = dot(puff,puff);
    if (spark.z > 0.) {
      vec2 other = (q-vec2(spark.z-.5,.5-spark.y)*offset)/radius;
      r2 = min(r2,dot(other,other));
    }
    if (r2 >= 2.6) return layer;
    vec2 v = q/(mix(12.,24.,style.w)+age*13.) + vec2(seed,seed*.15+age*1.8);
    vec2 warp = vec2(noise(v+age), noise(v.yx-age))-.5;
    float n = turbulence(v + 1.65*warp);
    float density = smoothstep(.16,.84,n+.36-.54*r2);
    vec3 smoke = mix(vec3(.035,.034,.055),vec3(.44,.45,.55),smoothstep(.26,.8,n));
    if (cool) smoke *= vec3(.56,.92,1.38);
    smoke += flame*falloff((p.y+5.)/23.)*(1.-smoothstep(.15,.45,age))*(.6+n);
    coat(layer,smoke,density*fade*mix(.54,.87,style.w));

    vec2 grid = (p+vec2(-drift,rise*1.18))/vec2(8.,11.);
    vec2 cell = floor(grid);
    float h = hash(cell+seed);
    vec2 delta = (fract(grid)-.18-.64*vec2(h,hash(cell.yx-seed)))*vec2(8.,11.);
    float glow = falloff(length(delta*vec2(1.55,.76)))*step(mix(.6,.86,style.x),h);
    glow *= fade*(1.-smoothstep(.35,1.85,r2))*(.72+.28*sin(57.*age+31.*h));
    coat(layer,mix(flame,core,h),glow);
    return layer;
  }
  vec4 beam(vec2 p, float t, float seed) {
    float pinchAt = mix(.58,.65,style.x);
    float charge = smoothstep(.015,mix(.27,.38,style.z),t);
    float pinch = smoothstep(pinchAt-.34,pinchAt,t);
    float launch = pinchAt+.055;
    float lift = max(0.,(t-launch)/(1.-launch));
    vec2 size = vec2(mix(extent.x,mix(1.6,2.8,style.w),pinch),
                     extent.y*(1.+mix(.21,.41,style.z)*pinch)+lift*52.);
    float draft = .5*(style.y+1.);
    float stripe = hash(vec2(floor(p.y/mix(1.2,3.,draft)),floor(25.*t+fract(seed))+seed));
    float glitch = step(.8,stripe)*(stripe-.89)*mix(32.,82.,draft)*charge*(1.-pinch);
    vec2 q = p+vec2(glitch,travel*lift*(1.8-.8*lift));
    float d = outside(q,.5*size);
    vec3 cyan = mix(vec3(.16,.53,1.),vec3(.08,.8,1.),style.w);
    vec3 white = vec3(.87,.99,1.);
    vec4 layer = vec4(0.);
    // Only the strip between the lifted beam and its origin has a trail.
    if (lift > 0. && q.y > 0. && p.y < 17.) {
      float tail = smoothstep(0.,.1,lift)*(1.-smoothstep(.46,1.,lift));
      float path = tail*smoothstep(0.,12.,q.y)*(1.-smoothstep(-5.,17.,p.y));
      coat(layer,cyan,path*(.58*falloff(p.x/3.)+.20*falloff(p.x/12.)));
      float side = hash(vec2(sign(p.x),seed));
      float trace = falloff((abs(p.x)-4.-5.*side)/.7);
      float gaps = noise(vec2(seed+side,q.y*.065));
      coat(layer,cyan,path*trace*smoothstep(.33,.7,gaps)*.68);
    }
    coat(layer,cyan,charge*(.54*falloff(d/8.)+.23*falloff(d/21.)));
    vec4 ink = faceAt(q*extent/size);
    vec3 lit = mix(ink.rgb,white,pow(charge,.85)) + .15*charge*vec3(.25,.8,1.)*stripe;
    coat(layer,lit,ink.a);
    coat(layer,white,pinch*falloff(d/1.3));
    float flash = falloff((t-pinchAt)*mix(13.,21.,style.z));
    coat(layer,white,flash*falloff(q.y/1.1)*falloff(q.x/(extent.x*mix(.28,.57,draft))));
    return layer;
  }

  vec4 scan(vec2 p, float t, float seed) {
    vec4 ink = faceAt(p);
    float d = p.x-(smoothstep(0.,1.,t)-.5)*(extent.x+32.);
    float tile = hash(floor(p/3.)+seed);
    float fade = smoothstep(0.,.13,t)*(1.-smoothstep(.86,1.,t));
    float mask = 1.-smoothstep(-.6,.6,d-18.*(tile-.5));
    float lit = falloff(d/9.)*fade;
    float lines = mod(floor(p.y),3.);
    vec3 mint = vec3(.14,1.,.73);
    vec4 layer = vec4(0.);
    coat(layer,mix(ink.rgb,mint,lit*(.5+.22*lines)),ink.a*mask);
    float bar = 1.-smoothstep(extent.y*.5,extent.y*.5+5.,abs(p.y));
    coat(layer,mint,.48*lit*bar);
    coat(layer,vec3(.89,1.,1.),falloff(d/1.2)*bar*fade);
    coat(layer,mint,step(.82,tile)*falloff((d-7.)/10.)*bar*fade);
    return layer;
  }

  vec4 dissolve(vec2 p, float t, float seed) {
    vec4 ink = faceAt(p);
    float start = .7+.18*hash(floor(p/2.)+seed);
    float a = ink.a*(1.-smoothstep(start,start+.12,t));
    return vec4(ink.rgb*a,a);
  }

  void main() {
    float mode = stroke.z, t = stroke.x, seed = stroke.w;
    vec4 color;
    if (mode <= ${modes.smoke}.) color = combustion(point,t,seed);
    else if (mode == ${modes.teleport}.) color = beam(point,t,seed);
    else if (mode == ${modes.scan}.) color = scan(point,t,seed);
    else color = dissolve(point,t,seed);
    if (color.a < .001) discard;
    gl_FragColor = vec4(color.rgb / color.a,color.a);
    #include <colorspace_fragment>
  }
`;

export function surfaceShader(
  uniforms: Record<string, T.IUniform>,
  projection: string,
  face: string,
) {
  return new T.ShaderMaterial({
    uniforms,
    vertexShader: projection + varyings + vertex,
    fragmentShader: face + varyings + fragment,
    transparent: true,
    side: T.BackSide,
    depthTest: false,
    depthWrite: false,
  });
}

// [LAW:single-enforcer] A zero-instance draw can leave WebKit's pipeline
// uncompiled until the first movement. Only on a fresh geometry (Three's
// initial Infinity) the unused, zero-filled slot is a zero-area quad.
// Later empty frames must never submit a previously populated slot.
export function setInstanceCount(
  geometry: T.InstancedBufferGeometry,
  count: number,
) {
  geometry.instanceCount =
    count === 0 && geometry.instanceCount === Infinity ? 1 : count;
}

// [LAW:locality-or-seam] The pass owns its instance buffers, while each
// layer retains the shader across transitions. Compact active patches in
// drawing order so stationary labels never run the turbulence shader.
export function surfaceBatch(
  quad: T.PlaneGeometry,
  material: T.ShaderMaterial,
  initial: readonly VisibleSegment[],
) {
  if (!initial.some((s) => s.kind === "surface" && !letteringOnly(s))) return;
  const geometry = new T.InstancedBufferGeometry();
  geometry.setIndex(quad.index!.clone());
  for (const name of ["position", "uv"])
    geometry.setAttribute(name, quad.getAttribute(name).clone());
  const mesh = new T.Mesh(geometry, material);
  mesh.frustumCulled = false;
  const styles = initial.map((s) =>
    s.kind === "surface" ? appearance(s) : undefined,
  );
  function attribute(name: string, width = 4) {
    const data = new T.InstancedBufferAttribute(
      new Float32Array(initial.length * width),
      width,
    );
    geometry.setAttribute(name, data.setUsage(T.DynamicDrawUsage));
    return data;
  }
  const box = attribute("faceBox");
  const slot = attribute("slot");
  const ignition = attribute("ignition");
  const variation = attribute("variation");
  const timing = attribute("timing", 2);
  let count = 0;
  return {
    add(
      index: number,
      state: Patch,
      { x, y, w, h }: { x: number; y: number; w: number; h: number },
      offset: { x: number; y: number },
    ) {
      const style = styles[index]!;
      box.setXYZW(count, x + w * 0.5, y + h * 0.5, w, h);
      slot.setXYZW(count, offset.x, offset.y, style.mode, style.grain);
      ignition.array.set(state.ignition, count * 4);
      variation.setXYZW(count, style.tempo, style.wind, style.lift, style.glow);
      timing.setXY(
        count,
        style.reverse ? 1 - state.progress : state.progress,
        state.clearAt,
      );
      count++;
    },
    paint(gpu: T.WebGLRenderer, camera: T.Camera) {
      setInstanceCount(geometry, count);
      if (!geometry.instanceCount) return;
      box.needsUpdate =
        slot.needsUpdate =
        ignition.needsUpdate =
        variation.needsUpdate =
        timing.needsUpdate =
          true;
      gpu.render(mesh, camera);
      count = 0;
    },
    dispose: () => geometry.dispose(),
  };
}
