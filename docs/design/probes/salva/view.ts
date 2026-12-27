import * as T from "three";
import {
  anchor,
  floor,
  halfStage,
  height,
  top,
  wall,
  width,
  tagRadius,
  fill,
  type Tank,
} from "./tank";

const span = 2 * halfStage,
  rise = top - floor,
  strip = 60;
export function view(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
  });
  renderer.autoClear = false;
  const scene = new T.Scene(),
    field = new T.Scene();
  const camera = new T.OrthographicCamera(
    -halfStage,
    halfStage,
    top,
    floor,
    0.1,
    20,
  );
  camera.position.z = 10;
  const ink = new T.WebGLRenderTarget(1, 1, { depthBuffer: false });
  const square = new T.PlaneGeometry(),
    disk = new T.CircleGeometry(1, 64);
  const vessel = new T.Group(),
    tag = new T.Group();
  scene.add(vessel, tag);
  function shape(
    parent: T.Object3D,
    g: T.BufferGeometry,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    color: number,
    opacity = 1,
  ) {
    const mesh = new T.Mesh(
      g,
      new T.MeshBasicMaterial({
        color,
        opacity,
        transparent: true,
        depthWrite: false,
      }),
    );
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, 1);
    mesh.renderOrder = z * 100;
    parent.add(mesh);
    return mesh;
  }
  shape(vessel, square, 0, height / 2, -1, width, height, 0x9cefff, 0.07);
  const block = shape(vessel, square, 0, fill / 2, 0.1, width, fill, 0x7e98ac);
  for (let i = -8; i <= 8; i++)
    shape(block, square, i / 18, 0, 0.01, 0.002, 0.96, 0xc7dae7, 0.4);
  for (const side of [-1, 1]) {
    const x = (side * (width + wall)) / 2;
    shape(vessel, square, x, height / 2, 1, wall, height, 0x82c5dc, 0.38);
    shape(
      vessel,
      square,
      x + side * 0.045,
      height / 2,
      1.1,
      0.009,
      height,
      0xd4f8ff,
    );
    shape(
      vessel,
      square,
      x - side * 0.04,
      height / 2,
      1.1,
      0.012,
      height,
      0x9cdaff,
    );
    shape(vessel, square, x, height, 1.15, 0.125, 0.026, 0xe6faff);
  }
  shape(
    vessel,
    square,
    0,
    -wall / 2,
    1,
    width + 2 * wall,
    wall,
    0x88daff,
    0.45,
  );
  shape(vessel, square, 0, -0.007, 1.2, width, 0.012, 0xe4fdff);
  shape(
    vessel,
    square,
    0,
    -wall + 0.005,
    1.2,
    width + 2 * wall,
    0.01,
    0x9cdaf5,
  );
  for (let i = 1; i < 20; i++) {
    const w = i % 5 === 0 ? 0.098 : 0.048;
    shape(
      vessel,
      square,
      -width / 2 + w / 2 + 0.025,
      i * 0.05,
      1.4,
      w,
      0.007,
      0xd4f5fe,
      0.85,
    );
  }
  shape(vessel, square, width / 2 - 0.085, fill, 1.4, 0.115, 0.014, 0xffdc91);
  shape(
    vessel,
    square,
    -width / 2 + 0.18,
    0.5,
    0.9,
    0.04,
    0.91,
    0xffffff,
    0.09,
  ).rotation.z = -0.18;
  shape(
    vessel,
    square,
    -width / 2 + 0.24,
    0.5,
    0.9,
    0.012,
    0.91,
    0xffffff,
    0.13,
  ).rotation.z = -0.18;
  const thread = shape(scene, square, 0, 0, 0.2, 0.009, 1, 0xffc084);
  const pivot = shape(
    scene,
    disk,
    anchor.x,
    anchor.y,
    0.3,
    0.039,
    0.039,
    0xffcf93,
  );
  shape(pivot, disk, 0, 0, 0.4, 0.45, 0.45, 0x152738);
  const token = shape(tag, disk, 0, 0, 0.45, tagRadius, tagRadius, 0xf97e37);
  shape(tag, disk, 0, 0, 0.5, tagRadius - 0.012, tagRadius - 0.012, 0xffc180);
  const face = shape(
    tag,
    disk,
    0,
    0,
    0.55,
    tagRadius - 0.021,
    tagRadius - 0.021,
    0xf68544,
  );
  shape(tag, disk, 0, 0.055, 0.6, 0.029, 0.029, 0x562e27);
  shape(tag, square, 0, -0.046, 0.6, 0.11, 0.012, 0x713627);
  shape(tag, square, 0, -0.073, 0.6, 0.06, 0.009, 0x713627);

  // Sum compact particle footprints in one texture. Both views sample the
  // same surface, including detached drops, without reading it back to JS.
  const points = new T.Points(
    new T.BufferGeometry(),
    new T.ShaderMaterial({
      uniforms: { size: { value: 1 } },
      blending: T.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      vertexShader: `uniform float size;
      void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_PointSize=size;}`,
      fragmentShader: `void main(){
      vec2 d=2.*gl_PointCoord-1.;
      float w=max(0.,1.-dot(d,d));
      gl_FragColor=vec4(vec3(w*w*.44),1.);
    }`,
    }),
  );
  points.frustumCulled = false;
  field.add(points);
  const water = new T.Mesh(
    square,
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        field: { value: ink.texture },
        pixel: { value: new T.Vector2() },
      },
      vertexShader: `varying vec2 at;
      void main(){at=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `uniform sampler2D field;uniform vec2 pixel;varying vec2 at;
      float sampleAt(vec2 p){return texture2D(field,p).r;}
      void main(){
        float f=sampleAt(at);
        float edge=max(.018,fwidth(f)*.65);
        float a=smoothstep(.2-edge,.2+edge,f);
        float ny=sampleAt(at-vec2(0.,pixel.y))-sampleAt(at+vec2(0.,pixel.y));
        vec3 base=mix(vec3(.015,.33,.63),vec3(.08,.97,.86),smoothstep(.0,.34,at.y));
        vec3 c=mix(base,vec3(.74,1.,.98),clamp(ny*2.+.4*(1.-smoothstep(.2,.36,f)),0.,1.));
        gl_FragColor=vec4(c,a*.91);
      }`,
    }),
  );
  water.position.y = (top + floor) / 2;
  water.scale.set(span, rise, 1);
  water.renderOrder = 80;
  scene.add(water);
  let w = 0,
    h = 0;
  function fit() {
    const next = Math.max(1, canvas.clientWidth);
    if (next === w) return;
    w = next;
    h = Math.round((w * rise) / span);
    const ratio = Math.min(2, window.devicePixelRatio);
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h + strip, false);
    canvas.style.height = h + strip + "px";
    ink.setSize(Math.round(w * ratio), Math.round(h * ratio));
    water.material.uniforms["pixel"]!.value.set(1 / ink.width, 1 / ink.height);
  }
  function draw(t: Tank, xy: Float32Array | undefined, light: boolean) {
    fit();
    const pos = t.vessel.translation(),
      b = t.body.translation();
    vessel.position.set(pos.x, pos.y, 0);
    vessel.rotation.z = t.vessel.rotation();
    tag.position.set(b.x, b.y, 0);
    tag.rotation.z = t.body.rotation();
    token.material.color.setHex(light ? 0xffdc75 : 0xe45c23);
    face.material.color.setHex(light ? 0xffdb79 : 0xff8844);
    pivot.visible = thread.visible = !!t.joint;
    thread.position.set((anchor.x + b.x) / 2, (anchor.y + b.y) / 2, 0.2);
    thread.rotation.z =
      Math.atan2(b.y - anchor.y, b.x - anchor.x) - Math.PI / 2;
    thread.scale.y = Math.hypot(b.x - anchor.x, b.y - anchor.y);
    water.visible = !!xy;
    block.visible = !xy;
    if (xy && t.liquid) {
      let coords = points.geometry.getAttribute("position");
      if (coords?.count !== xy.length / 2) {
        points.geometry.dispose();
        points.geometry = new T.BufferGeometry();
        // A packed xy attribute has no z for Three’s automatic sphere calculation.
        points.geometry.boundingSphere = new T.Sphere(
          new T.Vector3(0, (top + floor) / 2, 0),
          Math.hypot(span, rise) / 2,
        );
        coords = new T.BufferAttribute(xy, 2).setUsage(T.DynamicDrawUsage);
        points.geometry.setAttribute("position", coords);
      } else {
        coords.array.set(xy);
        coords.needsUpdate = true;
      }
      points.material.uniforms["size"]!.value =
        (5 * t.liquid.radius * ink.width) / span;
      renderer.setRenderTarget(ink);
      renderer.clear();
      renderer.render(field, camera);
      renderer.setRenderTarget(null);
    }
    renderer.clear();
    renderer.setViewport(0, strip, w, h);
    renderer.render(scene, camera);
    renderer.setViewport(
      (w - (48 * span) / rise) / 2,
      6,
      (48 * span) / rise,
      48,
    );
    renderer.render(scene, camera);
  }
  function locate(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width - 0.5) * span,
      y: top - ((event.clientY - rect.top) / h) * rise,
    };
  }
  async function prepare(t: Tank) {
    fit();
    renderer.initRenderTarget(ink);
    await Promise.all([
      renderer.compileAsync(field, camera),
      renderer.compileAsync(scene, camera),
    ]);
    draw(t, t.positions(), t.setup.density < 1000);
  }
  function dispose() {
    const resources = new Set<T.Material | T.BufferGeometry>();
    for (const group of [field, scene])
      group.traverse((obj) => {
        if (obj instanceof T.Mesh || obj instanceof T.Points) {
          resources.add(obj.geometry);
          resources.add(obj.material);
        }
      });
    for (const item of resources) item.dispose();
    ink.dispose();
    renderer.dispose();
  }
  return { prepare, draw, locate, dispose };
}
