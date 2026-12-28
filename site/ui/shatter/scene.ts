import * as T from "three";
import { incandescence } from "../../../src/window-app/motion-ink";
import { activeMotion, cold, floor, seated, step } from "../../../src/render/shatter/matter";
import type { Frame } from "./frame";
import { surfaceEffects } from "./surface-effects";
import { rowHeight } from "./fit";
import { inkSheet, type Surface } from "./art";
import { readable, type Layer } from "./sequence";

// [LAW:one-source-of-truth] The metal scale is the shipped OKLCH ramp.
// Decode it once. Emission and incident light add in linear RGB.
const spectrum = Array.from({ length: 128 }, (_, i) =>
  new T.Color(incandescence(i / 127).toRgba().hex));

const instance = `
  attribute vec4 patchBox;
  attribute vec4 pose;
  attribute vec4 motion;
  attribute vec4 metal;
  uniform sampler2D paper;
  uniform vec2 sheet;
  vec2 onSheet(vec2 local) {
    vec2 rest = (patchBox.xy + (local + .5) * patchBox.zw) / sheet;
    return vec2(rest.x, 1. - rest.y);
  }
`;

// Small finite emitters above the receiving plane. Project the length of
// the exposure along motion and integrate the light in a shared target.
const radianceVertex = instance + `
  varying vec2 distanceToCore;
  varying vec3 emission;
  varying float trail;
  void main() {
    float speed = length(motion.xy);
    trail = min(speed * .010, 16.);
    vec2 dir = speed > .01 ? motion.xy / speed : vec2(1.,0.);
    vec2 local = position.xy * vec2(60. + trail, 60.) - vec2(.5 * trail, 0.);
    vec2 offset = mat2(dir, vec2(-dir.y,dir.x)) * local;
    distanceToCore = local;
    vec3 tint = texture2D(paper, onSheet(vec2(0.))).rgb;
    emission = metal.rgb * pow(motion.z, .8) + (tint + .14) * motion.w;
    vec2 xy = pose.xy + offset * min(1., (motion.z + motion.w) * 500.);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(xy, 0., 1.);
  }
`;

const radianceFragment = `
  varying vec2 distanceToCore;
  varying vec3 emission;
  varying float trail;
  void main() {
    vec2 p = distanceToCore;
    float x = max(0., -p.x);
    p.x += min(x, trail);
    float r2 = dot(p,p);
    float end = 1. - .82 * min(1., x / max(trail, .01));
    float core = 4.6 * exp(-3.2 * r2) + .25 * exp(-.48 * r2);
    float falloff = max(0., 1. / (18. + r2) - 1. / 918.);
    gl_FragColor = vec4(emission * end * (core + .78 * falloff), 1.);
  }
`;

const surfaceVertex = instance + `
  varying vec2 sampleAt;
  varying vec4 temperature;
  varying float loose;
  varying float facing;
  void main() {
    sampleAt = onSheet(position.xy);
    temperature = vec4(metal.rgb, motion.z);
    loose = metal.w;
    vec2 local = position.xy * patchBox.zw;
    if (loose > .5) local *= smoothstep(.06, .46, motion.z);
    local.y *= pose.w;
    float turn = pose.z;
    float c = cos(turn), s = sin(turn);
    float tilt = turn * 2. * float(metal.w > 0. || motion.w > 0.);
    facing = abs(cos(tilt));
    vec3 rotated = vec3(mat2(c,s,-s,c) * vec2(local.x, local.y * cos(tilt)), local.y * sin(tilt));
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pose.xy + rotated.xy, rotated.z, 1.);
  }
`;

const light = `
  uniform vec2 resolution;
  uniform sampler2D emission;
  vec3 incident() { return texture2D(emission, gl_FragCoord.xy / resolution).rgb; }
`;

const surfaceFragment = light + `
  uniform sampler2D paper;
  uniform sampler2D ink;
  varying vec2 sampleAt;
  varying vec4 temperature;
  varying float loose;
  varying float facing;
  void main() {
    vec4 base = texture2D(paper, sampleAt);
    if (base.a < .5) discard;
    vec4 text = texture2D(ink, sampleAt);
    vec3 albedo = mix(base.rgb, text.rgb, text.a);
    vec3 diffuse = mix(albedo * (.35 + .65 * facing), vec3(.004, .004, .008), loose);
    vec3 glow = incident();
    // Broad faces hold more heat than the pinpoints. Let the cooler
    // edges expose the tumbling outline as the bright core dies away.
    vec3 rgb = diffuse + temperature.rgb * temperature.w * mix(.84, .65 * facing, loose)
      + (.65 + .35 * albedo) * glow;
    gl_FragColor = vec4(rgb, 1.);
    #include <colorspace_fragment>
  }
`;

const stageVertex = `
  varying vec2 point;
  uniform vec4 bounds;
  void main() {
    point = bounds.xy + uv * bounds.zw;
    gl_Position = vec4(position.xy * 2., .99, 1.);
  }
`;
const stageFragment = light + `
  varying vec2 point;
  uniform float ground;
  uniform vec2 sheet;
  uniform vec4 bounds;
  void main() {
    vec2 rel = (point - vec2(0., sheet.y * .5)) / sheet.x;
    float level = point.y - ground;
    float edge = exp(-abs(level) * 1.7);
    vec3 night = vec3(.0030,.0034,.0065) + vec3(.004,.004,.009) * exp(-5.*dot(rel,rel));
    vec3 floorLight = texture2D(emission, vec2(gl_FragCoord.x / resolution.x,
      (ground - abs(level) - bounds.y) / bounds.w)).rgb;
    vec3 rgb = night + incident() + edge * vec3(.046,.044,.061);
    if (level > 0.) rgb += (vec3(.002,.002,.003) + .27 * floorLight) * exp(-level / 13.);
    gl_FragColor = vec4(rgb, 1.);
    #include <colorspace_fragment>
  }
`;

function texture(source: HTMLCanvasElement) {
  const map = new T.CanvasTexture(source);
  map.colorSpace = T.SRGBColorSpace;
  map.minFilter = T.LinearFilter;
  map.generateMipmaps = false;
  return map;
}

function batch(geometry: T.BufferGeometry, material: T.ShaderMaterial) {
  const mesh = new T.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

// [LAW:locality-or-seam] One incident-light target serves every drawing,
// including the last cooling chip after its control has been removed.
export function scene(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.autoClear = false;
  const camera = new T.OrthographicCamera();
  camera.position.z = 50;
  const emission = new T.WebGLRenderTarget(1, 1, {
    depthBuffer: false, type: renderer.extensions.has("EXT_color_buffer_float") ? T.HalfFloatType : T.UnsignedByteType,
  });
  const resolution = new T.Vector2(), bounds = new T.Vector4();
  const common = {
    resolution: { value: resolution }, emission: { value: emission.texture },
    bounds: { value: bounds }, ground: { value: floor },
  };
  const quad = new T.PlaneGeometry();
  const sheetSize = new T.Vector2(0, 2 * rowHeight);
  const stage = new T.ShaderMaterial({
    uniforms: { ...common, sheet: { value: sheetSize } },
    vertexShader: stageVertex, fragmentShader: stageFragment, depthWrite: false,
  });
  const backdrop = batch(quad, stage);

  function drawing(layer: Layer<Surface>) {
    const art = layer.item, sheet = inkSheet(layer);
    const paper = texture(art.paper), ink = texture(sheet.canvas);
    const uniforms = {
      ...common, sheet: { value: new T.Vector2(art.width, art.height) },
      paper: { value: paper }, ink: { value: ink },
    };
    const capacity = layer.supports.reduce((sum, s) => sum + s.chips.length, 0);
    const geometry = new T.InstancedBufferGeometry();
    // [LAW:locality-or-seam] Three removes attribute buffers with their
    // geometry. The backdrop and the next layer must outlive this one.
    geometry.setIndex(quad.index!.clone());
    geometry.setAttribute("position", quad.attributes.position!.clone());
    function channel(name: string) {
      const values = new T.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
      values.setUsage(T.DynamicDrawUsage);
      geometry.setAttribute(name, values);
      return values;
    }
    const patch = channel("patchBox"), pose = channel("pose");
    const motion = channel("motion"), metal = channel("metal");
    const sparks = new T.ShaderMaterial({ uniforms, vertexShader: radianceVertex, fragmentShader: radianceFragment,
      side: T.DoubleSide, depthWrite: false, depthTest: false, blending: T.AdditiveBlending, transparent: true });
    sparks.forceSinglePass = true;
    const face = new T.ShaderMaterial({ uniforms, vertexShader: surfaceVertex,
      fragmentShader: surfaceFragment, side: T.DoubleSide });
    let effects: ReturnType<typeof surfaceEffects> | undefined;

    function update(time: number, reading: number) {
      if (sheet.paint(time, reading)) ink.needsUpdate = true;
      const tick = time / step;
      let i = 0, pieces = 0;
      for (const [index, s] of layer.supports.entries()) {
        const box = art.bounds[index]!;
        const effect = activeMotion(s);
        if (effect && time >= effect.start * step) {
          if (time < effect.end * step) {
            effects ??= surfaceEffects(uniforms, layer.supports);
            effects.add(index, box.w, effect, tick);
            pieces++;
          }
          continue;
        }
        // [LAW:one-source-of-truth] At rest the same fitted face ends
        // assembly and starts shatter. Drawing its internal cuts would
        // change texture interpolation at the loop boundary.
        if (cold(s) && seated(s)) {
          patch.setXYZW(i, 0, index * rowHeight, box.w, box.h);
          pose.setXYZW(i, s.site.center.x, s.site.center.y, 0, 1);
          motion.setXYZW(i, 0, 0, 0, 0);
          metal.setXYZW(i, 0, 0, 0, 0);
          pieces += s.chips.length;
          i++;
          continue;
        }
        const strain = s.press && time >= s.press.at ? Math.max(0, s.y / s.failure) : 0;
        for (const p of s.chips) {
          if (p.state === "waiting" || p.state === "gone") continue;
          const { x, y, w, h } = p.piece;
          const press = p.state === "bonded" ? Math.min(1, strain) : 0;
          const radius = Math.abs(p.piece.cx - s.site.center.x) / box.w;
          const heat = Math.min(1, p.heat + press ** 3 * Math.exp(-radius * 7));
          const color = spectrum[Math.round(Math.pow(heat, .78) * (spectrum.length - 1))]!;
          // Compress about this support's own center. Text and the two
          // contours of the join use the same coordinates as the fragments.
          const dy = (p.piece.cy - s.site.center.y) * press * .12;
          patch.setXYZW(i, x - box.x, y - box.y + index * rowHeight, w, h);
          pose.setXYZW(i, p.x, p.y - dy, p.angle, 1 - press * .12);
          motion.setXYZW(i, p.vx, p.vy, heat, p.state === "arriving" ? .32 : 0);
          metal.setXYZW(i, color.r, color.g, color.b, p.state === "debris" ? 1 : 0);
          pieces++;
          i++;
        }
      }
      geometry.instanceCount = i;
      patch.needsUpdate = pose.needsUpdate = motion.needsUpdate = metal.needsUpdate = true;
      return pieces;
    }
    return { update, lights: batch(geometry, sparks), faces: batch(geometry, face),
      paintEffects() { effects?.paint(renderer, camera); },
      dispose() {
        effects?.dispose();
        for (const resource of [face, sparks, geometry, paper, ink]) resource.dispose();
      } };
  }
  const drawings = new Map<Layer<Surface>, ReturnType<typeof drawing>>();
  let scale = 0;

  function resize(extent: number) {
    sheetSize.x = extent;
    const { width, height } = canvas.getBoundingClientRect();
    scale = Math.min(width / (extent + 100), height / 330);
    if (!scale) return;
    const w = width / scale, h = height / scale;
    const left = -w / 2, top = rowHeight - h / 2;
    Object.assign(camera, { left, right: left + w, top, bottom: top + h });
    camera.updateProjectionMatrix();
    bounds.set(left, top + h, w, -h);
    const ratio = Math.min(2, window.devicePixelRatio);
    renderer.setSize(Math.round(width * ratio), Math.round(height * ratio), false);
    renderer.getDrawingBufferSize(resolution);
    emission.setSize(Math.round(width), Math.round(height));
  }

  function paint(world: Frame<Surface>, reading: number) {
    for (const [layer, drawn] of drawings) {
      if (!world.layers.includes(layer)) {
        drawn.dispose();
        drawings.delete(layer);
      }
    }
    let count = 0;
    for (const layer of world.layers) {
      if (!drawings.has(layer)) drawings.set(layer, drawing(layer));
      count += drawings.get(layer)!.update(world.time, reading);
    }
    renderer.setRenderTarget(emission);
    renderer.clear();
    for (const drawn of drawings.values()) renderer.render(drawn.lights, camera);
    renderer.setRenderTarget(null);
    renderer.clear();
    renderer.render(backdrop, camera);
    for (const drawn of drawings.values()) renderer.render(drawn.faces, camera);
    for (const drawn of drawings.values()) drawn.paintEffects();

    const layer = world.current;
    if (!scale || !layer) return { count };
    const s = layer.supports[layer.item.meter]!;
    if (!readable(layer, s, world.time)) return { count };
    const { x, y, w, h } = layer.item.button;
    return { count, button: { left: scale * (x - camera.left), top: scale * (y + s.y - camera.top),
      width: scale * w, height: scale * h } };
  }
  return { resize, paint, dispose() {
    for (const drawn of drawings.values()) drawn.dispose();
    for (const resource of [quad, stage, emission]) resource.dispose();
    renderer.dispose();
  } };
}
