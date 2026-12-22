import * as T from "three";
import { incandescence } from "../../../src/window-app/motion-ink";
import { floor, type cut, type Pose, type World } from "./matter";
import type { Atlas } from "./art";

// [LAW:effects-at-boundaries] The metal scale is the shipped OKLCH ramp.
// Decode it once. Emission and incident light add in linear RGB.
const spectrum = Array.from({ length: 128 }, (_, i) =>
  new T.Color(incandescence(i / 127).toRgba().hex));

const instance = `
  attribute vec4 patchBox;
  attribute vec4 pose;
  attribute vec4 velocity;
  attribute vec4 metal;
  uniform sampler2D paper;
  uniform vec2 sheet;
  vec2 onSheet(vec2 local) {
    vec2 rest = (patchBox.xy + (local + .5) * patchBox.zw) / sheet;
    return vec2(rest.x, 1. - (pose.w + rest.y) * .5);
  }
`;

// Small finite emitters above the receiving plane. Project the length of
// the exposure along velocity and integrate the light in a shared target.
const radianceVertex = instance + `
  varying vec2 distanceToCore;
  varying vec3 emission;
  varying float trail;
  void main() {
    float speed = length(velocity.xy);
    trail = min(speed * .018, 27.);
    vec2 dir = speed > .01 ? velocity.xy / speed : vec2(1.,0.);
    vec2 local = position.xy * vec2(60. + trail, 60.) - vec2(.5 * trail, 0.);
    vec2 offset = mat2(dir, vec2(-dir.y,dir.x)) * local;
    distanceToCore = local;
    vec3 tint = texture2D(paper, onSheet(vec2(0.))).rgb;
    emission = metal.rgb * velocity.z + (tint + .14) * velocity.w;
    vec2 xy = pose.xy + offset * min(1., (velocity.z + velocity.w) * 500.);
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
    float core = 4.2 * exp(-2.2 * r2) + .42 * exp(-.28 * r2);
    float falloff = max(0., 1. / (18. + r2) - 1. / 918.);
    gl_FragColor = vec4(emission * end * (core + 1.1 * falloff), 1.);
  }
`;

const surfaceVertex = instance + `
  varying vec2 sampleAt;
  varying vec4 temperature;
  varying float loose;
  varying float facing;
  void main() {
    sampleAt = onSheet(position.xy);
    temperature = vec4(metal.rgb, velocity.z);
    loose = metal.w;
    vec2 local = position.xy * patchBox.zw;
    float turn = pose.z;
    float c = cos(turn), s = sin(turn);
    float tilt = turn * 1.62;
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
    vec3 diffuse = albedo * (.35 + .65 * facing) * mix(1., .012, loose);
    vec3 glow = incident();
    vec3 rgb = diffuse + temperature.rgb * temperature.w * mix(.9,.11,loose) + (.65 + .35 * albedo) * glow;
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
    vec2 rel = (point - sheet * .5) / sheet.x;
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
  const group = new T.Scene();
  const mesh = new T.Mesh(geometry, material);
  mesh.frustumCulled = false;
  group.add(mesh);
  return group;
}

// [LAW:one-source-of-truth] Rest coordinates identify a patch of the live
// atlas. Both passes consume the same transform, even across a new strike.
export function scene(canvas: HTMLCanvasElement, art: Atlas, pieces: ReturnType<typeof cut>) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false });
  const camera = new T.OrthographicCamera();
  camera.position.z = 50;
  const paper = texture(art.paper), ink = texture(art.ink);
  const emission = new T.WebGLRenderTarget(1, 1, {
    depthBuffer: false, type: renderer.extensions.has("EXT_color_buffer_float") ? T.HalfFloatType : T.UnsignedByteType,
  });
  const resolution = new T.Vector2(), bounds = new T.Vector4();
  const uniforms = {
    resolution: { value: resolution }, sheet: { value: new T.Vector2(art.width, art.height) },
    bounds: { value: bounds }, ground: { value: floor },
    paper: { value: paper }, ink: { value: ink }, emission: { value: emission.texture },
  };
  const quad = new T.PlaneGeometry();
  const geometry = new T.InstancedBufferGeometry();
  geometry.setIndex(quad.index);
  geometry.setAttribute("position", quad.attributes.position!);
  geometry.instanceCount = pieces.length;
  geometry.setAttribute("patchBox", new T.InstancedBufferAttribute(
    new Float32Array(pieces.flatMap(({ x, y, w, h }) => [x, y, w, h])), 4));
  const stream = new T.InstancedInterleavedBuffer(new Float32Array(12 * pieces.length), 12);
  stream.setUsage(T.DynamicDrawUsage);
  for (const [offset, key] of ["pose", "velocity", "metal"].entries())
    geometry.setAttribute(key, new T.InterleavedBufferAttribute(stream, 4, offset * 4));

  const sparks = new T.ShaderMaterial({ uniforms, vertexShader: radianceVertex, fragmentShader: radianceFragment,
    side: T.DoubleSide, depthWrite: false, depthTest: false, blending: T.AdditiveBlending, transparent: true });
  sparks.forceSinglePass = true;
  const stage = new T.ShaderMaterial({ uniforms, vertexShader: stageVertex,
    fragmentShader: stageFragment, depthWrite: false });
  const face = new T.ShaderMaterial({ uniforms, vertexShader: surfaceVertex,
    fragmentShader: surfaceFragment, side: T.DoubleSide });
  const lights = batch(geometry, sparks), faces = batch(geometry, face), backdrop = batch(quad, stage);

  function resize() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const scale = Math.min(width / (art.width + 100), height / 330);
    const w = width / scale, h = height / scale;
    const left = (art.width - w) / 2, top = art.height / 2 - h / 2;
    Object.assign(camera, { left, right: left + w, top, bottom: top + h });
    camera.updateProjectionMatrix();
    bounds.set(left, top + h, w, -h);
    const ratio = Math.min(2, window.devicePixelRatio);
    renderer.setSize(Math.round(width * ratio), Math.round(height * ratio), false);
    renderer.getDrawingBufferSize(resolution);
    emission.setSize(Math.round(width), Math.round(height));
    const { x, y, w: bw, h: bh } = art.button;
    return { left: scale * (x - left), top: scale * (y - top), width: scale * bw, height: scale * bh };
  }

  function paint(poses: Pose[], world: World, scramble: boolean) {
    const { wave, time } = world;
    if (art.paint(world, scramble)) ink.needsUpdate = true;
    for (let i = 0; i < poses.length; i++) {
      const p = poses[i]!, e = wave.events[i]!;
      const stress = Math.max(0, 1 - Math.abs(time - e.hit) / .19);
      const preheat = time < e.hit ? stress ** 6 : 0;
      const heat = Math.min(1, p.heat + preheat);
      const color = spectrum[Math.round(heat * (spectrum.length - 1))]!;
      const k = i * 12, data = stream.array;
      data[k] = p.x;
      data[k + 1] = p.y;
      data[k + 2] = p.angle;
      data[k + 3] = p.face;
      data[k + 4] = p.vx;
      data[k + 5] = p.vy;
      data[k + 6] = heat;
      data[k + 7] = p.state === "captured" ? .47 : 0;
      data[k + 8] = color.r;
      data[k + 9] = color.g;
      data[k + 10] = color.b;
      data[k + 11] = p.state === "loose" ? 1 : 0;
    }
    stream.needsUpdate = true;
    renderer.autoClear = false;
    renderer.setRenderTarget(emission);
    renderer.clear();
    renderer.render(lights, camera);
    renderer.setRenderTarget(null);
    renderer.clear();
    renderer.render(backdrop, camera);
    renderer.render(faces, camera);
  }

  return { resize, paint, dispose() {
    for (const resource of [face, stage, sparks, geometry, quad, paper, ink, emission]) resource.dispose();
    renderer.dispose();
  } };
}
