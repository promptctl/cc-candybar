import * as T from "three";
import {
  paddles,
  floor,
  halfStage,
  height,
  top,
  wall,
  width,
  paddleRadius,
  reach,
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
    rotor = new T.Group();
  scene.add(vessel, rotor);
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
  // [LAW:one-source-of-truth] Each lamp sits on one physical paddle.
  const lamps = paddles.map(({ x, y, angle }, index) => {
    const color = index === 0 ? 0xff773d : 0xffce72;
    shape(
      rotor,
      square,
      x / 2,
      y / 2,
      0.25,
      reach,
      0.041,
      0x9e662f,
    ).rotation.z = angle;
    shape(
      rotor,
      square,
      x / 2,
      y / 2,
      0.27,
      reach,
      0.014,
      0xffdb92,
    ).rotation.z = angle;
    for (const [scale, opacity] of [
      [2, 0.04],
      [1.55, 0.09],
      [1.2, 0.2],
    ] as const)
      shape(
        rotor,
        disk,
        x,
        y,
        0.3,
        paddleRadius * scale,
        paddleRadius * scale,
        color,
        opacity,
      );
    shape(rotor, disk, x, y, 0.4, paddleRadius, paddleRadius, color);
    shape(rotor, disk, x, y, 0.42, 0.085, 0.085, 0x382634);
    shape(rotor, disk, x, y, 0.43, 0.063, 0.063, color);
    shape(
      rotor,
      disk,
      x,
      y,
      0.45,
      0.031,
      0.031,
      index === 0 ? 0xffefcd : 0xfff9db,
    );
    return shape(rotor, disk, x, y, 0.46, 0.014, 0.014, 0xffffff);
  });
  shape(rotor, disk, 0, 0, 0.5, 0.085, 0.085, 0xffd792);
  shape(rotor, disk, 0, 0, 0.55, 0.066, 0.066, 0x102334);
  shape(rotor, disk, 0, 0, 0.6, 0.037, 0.037, 0x81ffe0);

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
    rotor.position.set(b.x, b.y, 0);
    rotor.rotation.z = t.body.rotation();
    for (const lamp of lamps)
      lamp.material.color.setHex(light ? 0x1b5e60 : 0xffffff);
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
