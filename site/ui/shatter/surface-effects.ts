import * as T from "three";
import { draws, seedFraction } from "../../../src/utils/seed";
import { rowHeight } from "./fit";
import { ignition as fireOrigin } from "./ignition";
import type { Support, SurfaceMotion } from "../../../src/render/shatter/matter";

const modes = { burn: 1, smoke: -1, teleport: 2, scan: 3, scramble: 4 } satisfies Record<SurfaceMotion["effect"], number>;

function appearance(s: Support, supports: readonly Support[], motion: SurfaceMotion, width: number) {
  const draw = draws(s.seed);
  const { x, y, second, spread } = fireOrigin(s, supports, motion, width);
  return {
    ignition: new T.Vector4(x, y, second, spread),
    variation: new T.Vector4(draw("tempo"), draw("draft"), draw("lift"), draw("glow")),
    grain: 256 * draw("grain"),
  };
}

// Each instance carries its own clock and fitted patch. The material in the
// center uses the same paper and live text atlas as the individual chips.
const vertex = `
  attribute vec4 frame;
  attribute vec4 timing;
  attribute vec4 ignition;
  attribute vec4 variation;
  uniform vec4 bounds;
  varying vec2 point;
  varying vec2 size;
  varying vec4 clock;
  varying vec4 style;
  varying vec4 spark;
  varying float reach;
  varying float clearAt;
  varying float sky;
  void main() {
    clock = timing;
    style = variation;
    spark = ignition;
    // Bound the distance to the nearer ignition, including the gap
    // between two fires that meet. All material goes by clearAt.
    float left = ignition.x, right = left;
    if (ignition.z > 0.) {
      left = min(left, ignition.z);
      right = max(right, ignition.z);
    }
    reach = length(vec2(max(max(left, 1. - right), .5 * (right - left)),
                        max(ignition.y, 1. - ignition.y) * ignition.w));
    size = vec2(frame.z, ${rowHeight}.);
    clearAt = frame.w;
    bool beam = abs(clock.w) == 2.;
    bool smoke = abs(clock.w) < 1.5;
    sky = max(140., frame.y - bounds.y - bounds.w + 50.);
    float above = beam ? sky : smoke ? 168. : 38.;
    float below = beam ? 64. : 42.;
    float pad = smoke ? 64. : 40.;
    point = vec2(position.x * (size.x + 2. * pad), mix(-above, below, position.y + .5));
    gl_Position = projectionMatrix * modelViewMatrix * vec4(frame.xy + point, 0., 1.);
  }
`;

const fragment = `
  uniform sampler2D paper;
  uniform sampler2D ink;
  uniform vec2 sheet;
  varying vec2 point;
  varying vec2 size;
  varying vec4 clock;
  varying vec4 style;
  varying vec4 spark;
  varying float reach;
  varying float clearAt;
  varying float sky;

  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * vec3(.1031, .11369, .13787));
    q += dot(q, q.yzx + 19.19);
    return fract((q.x + q.y) * q.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1.,0.)), f.x),
               mix(hash(i + vec2(0.,1.)), hash(i + 1.), f.x), f.y);
  }
  float turbulence(vec2 p) {
    mat2 turn = mat2(1.6, 1.2, -1.2, 1.6);
    float n = .53 * noise(p);
    p = turn * p + 17.;
    n += .27 * noise(p);
    p = turn * p + 13.;
    n += .14 * noise(p);
    return n + .06 * noise(turn * p);
  }
  float bell(float d) { return exp(-d*d); }
  float boxDistance(vec2 p, vec2 halfSize) {
    vec2 d = abs(p) - halfSize;
    return length(max(d, 0.)) + min(max(d.x, d.y), 0.);
  }
  vec2 atlas(vec2 texel) {
    vec2 uv = (texel + vec2(0., clock.y)) / sheet;
    return vec2(uv.x, 1. - uv.y);
  }
  vec4 materialAt(vec2 p) {
    vec2 texel = p + size * .5;
    if (any(lessThan(texel, vec2(0.))) || any(greaterThanEqual(texel, size))) return vec4(0.);
    vec2 uv = atlas(texel);
    vec4 base = texture2D(paper, uv);
    vec4 text = texture2D(ink, uv);
    return vec4(mix(base.rgb, text.rgb, text.a), step(.5, base.a));
  }
  // Premultiplied until the final conversion into the display color space.
  void over(inout vec4 dst, vec3 rgb, float a) {
    dst = mix(dst, vec4(rgb, 1.), clamp(a, 0., 1.));
  }

  // Arrival time is fixed on the paper. Flickering flame and moving
  // smoke can never reveal a letter that has already burned through.
  float burnTime(vec2 uv, float seed) {
    vec2 scale = vec2(1., spark.w);
    float distance = length((uv - spark.xy) * scale);
    if (spark.z > 0.) {
      vec2 other = vec2(spark.z, 1. - spark.y);
      distance = min(distance, length((uv - other) * scale) + .15 * reach * style.y);
    }
    float grain = turbulence(uv * size * mix(.068,.15,style.w) + seed);
    // Start at the spark itself. Let the front get ragged as it travels
    // so a low patch of noise cannot light the center before the edge.
    float radius = min(distance / reach, 1.);
    return mix(radius, grain, mix(.21,.43,style.z) * smoothstep(0.,.36,radius));
  }

  vec4 fire(vec2 p, float age, float seed, float mode) {
    bool cool = mode < 0.;
    bool reveal = mode == 0.;
    vec4 outColor = vec4(0.);
    vec3 flame = cool ? vec3(.18,.68,1.) : vec3(1.,mix(.10,.29,style.w),.018);
    vec3 hot = cool ? vec3(.85,1.,1.) : vec3(1.,.88,.43);
    float wind = 2. * style.y - 1.;
    float t = min(1.,age / clearAt);
    // Bend the local burn rate without moving either end of the stroke.
    float progress = t + (1.7 * style.x - .85) * t * (1. - t);
    float outside = max(boxDistance(p, .5 * size), 0.);
    if (outside < 32. && (t < 1. || reveal)) {
      // Sample the top edge along the updraft, so tongues of flame
      // bend in the same direction as the smoke above them.
      float above = max(-p.y - size.y * .5, 0.);
      float flicker = noise(p * vec2(.16,.055) + vec2(seed, t * 6.));
      vec2 base = p - vec2((.28 * wind + .42 * (flicker - .5)) * above, 0.);
      vec2 edge = clamp(base + .5 * size, vec2(.25), size - .25);
      float d = burnTime(edge / size, seed) - (1.11 * progress - .055);
      // Burn in deposits the face behind the advancing front. Smoke and
      // embers continue to rise while the revealed lettering cools.
      if (reveal) d = -d;
      float heat = smoothstep(0.,.12,t) * (1. - smoothstep(.86,1.,t));
      vec4 face = materialAt(p);
      float rim = heat * (1. - smoothstep(.015,.145,d));
      vec3 charred = mix(face.rgb, vec3(.016,.006,.012), rim);
      over(outColor, charred, face.a * smoothstep(-.01,.01,d));
      // The fitted arrow has transparent corners inside its bounding box.
      float fuel = texture2D(paper, atlas(edge)).a;
      float tongue = fuel * smoothstep(-3.,1.,-p.y - .5 * size.y) * (1. - smoothstep(16.,31.,above))
                   * smoothstep(.22,.75,flicker - above * mix(.013,.029,style.z))
                   * exp(-.3 * max(0.,abs(base.x) - .5 * size.x));
      float glow = bell(d * 6.) * (.75 + .24 * flicker) * exp(-outside * .19) * (.25 + .75 * fuel);
      over(outColor, flame, heat * (glow + tongue * bell((d + .11) * 5.)));
      over(outColor, hot, fuel * heat * bell(d * 29.) * exp(-outside * .52));
    }

    // A rising puff expands and rolls back into itself. The lower edge
    // follows the hot paper while the leading edge cools to blue-grey.
    float plume = smoothstep(0.,1.,progress);
    float fade = smoothstep(0.,.34,progress) * smoothstep(.015,.26,age)
               * (1. - smoothstep(.24 + .32 * style.x,1.,age));
    float rise = age * mix(62.,111.,style.z) * (cool ? .68 : 1.);
    float drift = age * (30. * wind + 10. * sin(seed + age * 6.));
    vec2 q = p - vec2(drift, -rise);
    q.x += wind * .24 * q.y + age * 7. * sin(seed + .08 * q.y);
    vec2 spread = vec2(size.x * mix(.12,.31 + .17 * style.w,plume) + 29. * age,
                       10. + mix(33.,51.,style.w) * age);
    // Two small columns grow together as their fronts meet.
    vec2 offset = size * (1. - plume);
    vec2 puff = (q - (spark.xy - .5) * offset) / spread;
    float radial = dot(puff, puff);
    if (spark.z > 0.) {
      vec2 other = (q - vec2(spark.z - .5,.5 - spark.y) * offset) / spread;
      radial = min(radial, dot(other, other));
    }
    if (fade > 0. && radial < 2.6) {
      vec2 v = q / (mix(12.,24.,style.w) + age * 13.) + vec2(seed, seed * .15 + age * 1.8);
      vec2 warp = vec2(noise(v + age), noise(v.yx - age)) - .5;
      float n = turbulence(v + warp * 1.65);
      float density = smoothstep(.16,.84,n + .36 - .54 * radial);
      float lit = bell((p.y + 5.) / 23.) * (1. - smoothstep(.15,.45,age));
      vec3 shade = mix(vec3(.035,.034,.055), vec3(.44,.45,.55), smoothstep(.26,.8,n));
      if (cool) shade *= vec3(.56,.92,1.38);
      shade += flame * lit * (.6 + n);
      over(outColor, shade, density * fade * mix(.54,.87,style.w));
    }
    // Rising pinpricks trace the updraft and briefly outlive the flame.
    vec2 grid = (p + vec2(-drift, rise * 1.18)) / vec2(8.,11.);
    vec2 cell = floor(grid);
    float h = hash(cell + seed);
    vec2 delta = (fract(grid) - .18 - .64 * vec2(h, hash(cell.yx - seed))) * vec2(8.,11.);
    float ember = bell(length(delta * vec2(1.55,.76)));
    float strength = ember * step(mix(.6,.86,style.x), h) * fade * (1. - smoothstep(.35,1.85,radial));
    strength *= .72 + .28 * sin(57. * age + 31. * h);
    over(outColor, mix(flame, hot, h), strength);
    return outColor;
  }

  vec4 teleport(vec2 p, float t, float seed) {
    vec4 outColor = vec4(0.);
    float collapse = mix(.58,.65,style.x);
    float charge = smoothstep(.015,mix(.27,.38,style.z),t);
    float pinch = smoothstep(collapse - .34,collapse,t);
    float launch = collapse + .055;
    float lift = max(0., (t - launch) / (1. - launch));
    float flight = lift * (1.8 - .8 * lift);
    float width = mix(size.x, mix(1.6,2.8,style.w), pinch);
    float height = size.y * (1. + mix(.21,.41,style.z) * pinch) + lift * 52.;
    float stripe = hash(vec2(floor(p.y / mix(1.2,3.,style.y)), floor(t * 25. + fract(seed)) + seed));
    float glitch = step(.80, stripe) * (stripe - .89) * mix(32.,82.,style.y) * charge * (1. - pinch);
    vec2 q = p + vec2(glitch, flight * sky);
    vec2 halfBox = .5 * vec2(width, height);
    float dist = max(0., boxDistance(q, halfBox));
    vec3 cyan = mix(vec3(.16,.53,1.), vec3(.08,.8,1.), style.w);
    vec3 white = vec3(.87,.99,1.);
    // A slim afterimage stays attached to the moving tip of the beam.
    float tail = smoothstep(0.,.1,lift) * (1. - smoothstep(.46,1.,lift));
    float path = tail * smoothstep(0.,12.,q.y) * (1. - smoothstep(-5.,17.,p.y));
    over(outColor, cyan, path * (.58 * bell(p.x / 3.) + .20 * bell(p.x / 12.)));
    // Thin, interrupted traces peel off the column as it accelerates.
    float side = hash(vec2(sign(p.x), seed));
    float trace = bell((abs(p.x) - 4. - 5. * side) / .7);
    float gaps = noise(vec2(seed + side, q.y * .065));
    over(outColor, cyan, path * trace * smoothstep(.33,.7,gaps) * .68);
    over(outColor, cyan, charge * (.54 * bell(dist / 8.) + .23 * bell(dist / 21.)));
    vec4 face = materialAt(q * size / vec2(width, height));
    vec3 lit = mix(face.rgb, white, pow(charge,.85));
    lit += .15 * charge * vec3(.25,.8,1.) * stripe;
    over(outColor, lit, face.a);
    over(outColor, white, pinch * bell(dist / 1.3));
    // Short mirrored streaks flare where the compressed edges meet.
    float flash = bell((t - collapse) * mix(13.,21.,style.z));
    over(outColor, white, flash * bell(q.y / 1.1) * bell(q.x / (size.x * mix(.28,.57,style.y))));
    return outColor;
  }

  vec4 scan(vec2 p, float t, float seed) {
    vec4 outColor = vec4(0.);
    vec4 face = materialAt(p);
    float edge = (smoothstep(0.,1.,t) - .5) * (size.x + 32.);
    float d = p.x - edge;
    float cell = hash(floor(p / 3.) + seed);
    float fade = smoothstep(.0,.13,t) * (1. - smoothstep(.86,1.,t));
    float gate = 1. - smoothstep(-.6,.6,d - 18. * (cell - .5));
    float lit = bell(d / 9.) * fade;
    float row = mod(floor(p.y), 3.);
    vec3 mint = vec3(.14,1.,.73);
    over(outColor, mix(face.rgb, mint, lit * (.5 + .22 * row)), face.a * gate);
    float bar = 1. - smoothstep(size.y * .5, size.y * .5 + 5., abs(p.y));
    over(outColor, mint, .48 * lit * bar);
    over(outColor, vec3(.89,1.,1.), bell(d / 1.2) * bar * fade);
    float bits = step(.82,cell) * bell((d - 7.) / 10.) * bar * fade;
    over(outColor, mint, bits);
    return outColor;
  }

  // The ink atlas animates the letters. Each cell of the fitted face
  // dissolves only once, even while the letters keep changing.
  vec4 scramble(vec2 p, float t, float seed) {
    vec4 face = materialAt(p);
    float start = .7 + .18 * hash(floor(p / 2.) + seed);
    float alpha = face.a * (1. - smoothstep(start, start + .12, t));
    return vec4(face.rgb * alpha, alpha);
  }

  void main() {
    float mode = clock.w, t = clock.x, seed = clock.z;
    vec4 color;
    if (abs(mode) < 1.5) {
      color = fire(point, t, seed, mode);
    } else if (abs(mode) < 2.5) {
      color = teleport(point, t, seed);
    } else if (abs(mode) < 3.5) {
      color = scan(point, t, seed);
    } else {
      color = scramble(point, t, seed);
    }
    if (color.a < .001) discard;
    gl_FragColor = vec4(color.rgb / color.a, color.a);
    #include <colorspace_fragment>
  }
`;

export function surfaceEffects(uniforms: Record<string, T.IUniform>, supports: readonly Support[]) {
  // Entry times become known on pickup, including waits for a previous
  // segment. Evaluate once on first use when all earlier fires are known.
  const appearances = new Map<SurfaceMotion, ReturnType<typeof appearance>>();
  const mesh = new T.InstancedBufferGeometry();
  const plane = new T.PlaneGeometry();
  mesh.setIndex(plane.index);
  mesh.setAttribute("position", plane.attributes.position!);
  function channel(name: string) {
    const values = new T.InstancedBufferAttribute(new Float32Array(supports.length * 4), 4);
    mesh.setAttribute(name, values.setUsage(T.DynamicDrawUsage));
    return values;
  }
  const frame = channel("frame"), timing = channel("timing");
  const ignition = channel("ignition"), variation = channel("variation");
  const material = new T.ShaderMaterial({
    uniforms, vertexShader: vertex, fragmentShader: fragment, transparent: true,
    side: T.DoubleSide, depthWrite: false, depthTest: false,
  });
  material.forceSinglePass = true;
  const faces = new T.Mesh(mesh, material);
  faces.frustumCulled = false;
  let written = 0;
  return {
    add(index: number, width: number, motion: SurfaceMotion, tick: number) {
      const s = supports[index]!;
      const { x, y } = s.site.center;
      const duration = motion.end - motion.start;
      const progress = (tick - motion.start) / duration;
      // Condense spends its first 35% gathering smoke before the face
      // appears. Burn releases the footprint on the stage's clearance tick.
      const burnIn = motion.phase === "entry" && motion.effect === "burn";
      const clearAt = motion.phase === "exit" ? (motion.clear - motion.start) / duration : burnIn ? .8 : .65;
      // [LAW:one-source-of-truth] Each reversible effect uses one shader
      // clock. Smoke and teleport remove a face, while scan reveals it.
      const reverse = motion.phase === "entry"
        ? motion.effect === "smoke" || motion.effect === "teleport"
        : motion.effect === "scan";
      const t = reverse ? 1 - progress : progress;
      frame.setXYZW(written, x, y, width, clearAt);
      let look = appearances.get(motion);
      if (!look) {
        look = appearance(s, supports, motion, width);
        appearances.set(motion, look);
      }
      const seed = motion.effect === "scan" ? 256 * seedFraction(s.seed) : look.grain;
      timing.setXYZW(written, t, rowHeight * index, seed, burnIn ? 0 : modes[motion.effect]);
      look.ignition.toArray(ignition.array, written * 4);
      look.variation.toArray(variation.array, written * 4);
      written++;
    },
    paint(renderer: T.WebGLRenderer, camera: T.Camera) {
      if (!written) return;
      mesh.instanceCount = written;
      frame.needsUpdate = timing.needsUpdate = ignition.needsUpdate = variation.needsUpdate = true;
      renderer.render(faces, camera);
      written = 0;
    },
    dispose() {
      mesh.dispose();
      material.dispose();
    },
  };
}
