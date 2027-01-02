import * as T from "three";
import { incandescence } from "./motion-ink.js";
import { ground, rowHeight } from "./shatter-layout.js";
import { coolingTime, glow } from "./shatter-motion.js";
import type { PaintedFrame, PaintedSegment } from "./shatter-menu.js";
import {
  atlas as buildAtlas,
  atlasScratch,
  sameInk,
  type Surface,
} from "./shatter-art.js";
import {
  setInstanceCount,
  surfaceBatch,
  surfaceLayer,
  surfaceShader,
} from "./shatter-surface.js";

export interface Viewport {
  background: string;
  width: number;
  height: number;
  scale: number;
  top: number;
  left: number;
}

const heated = Array.from(
  { length: 128 },
  (_, i) => new T.Color(incandescence(i / 127).toRgba().hex),
);

// One quad per cut face. The GPU applies the apparent out-of-plane
// turn about the centre of each fragment to the same material coordinates.
const projection = `
  uniform vec4 view;
  uniform vec2 resolution;
  vec4 projectPoint(vec2 p,float z) {
    vec2 screen=(p-view.xy)/view.zw;
    return vec4(screen.x*2.-1.,1.-2.*screen.y,z,1.);
  }
`;
const lettering = `
  uniform sampler2D palette;
  uniform vec2 page;
  vec2 cellAt(vec2 uv) {
    return vec2(uv.x,1.-uv.y)*page;
  }
  ivec2 colorAt(vec2 p) {
    return ivec2(int(p.x),int(p.y/${rowHeight}.)*2);
  }
`;
const attributes =
  projection +
  lettering +
  `
  attribute vec4 tile;
  attribute vec4 pose;
  attribute vec4 intensity;
  attribute vec4 velocity;
  varying vec2 ink;
  varying vec4 tint;
  // Attached faces carry their compression. Free faces carry the scale
  // of their projected flight, shared by the material and its light.
  float sizeOnScreen() { return velocity.z > 0. ? pose.w : 1.; }
  vec2 uvOf(vec2 point) {
    vec2 pixel=(tile.xy+point*tile.zw)/page;
    return vec2(pixel.x,1.-pixel.y);
  }
`;
const solidVertex =
  attributes +
  `
  varying float turn;
  varying float freeFace;
  void main() {
    float angle=pose.z;
    vec2 delta=position.xy*tile.zw;
    float tilt=velocity.z>0. ? 2.*angle : 0.;
    float cosTilt=cos(tilt);
    freeFace=velocity.z;
    float shrink=freeFace>1.5 ? smoothstep(.06,.46,intensity.a) : 1.;
    delta*=shrink*sizeOnScreen();
    if(freeFace==0.)delta.y*=pose.w;
    vec2 folded=vec2(delta.x,delta.y*cosTilt);
    vec2 tangent=vec2(cos(angle),sin(angle));
    vec2 offset=folded.x*tangent+folded.y*vec2(-tangent.y,tangent.x);
    gl_Position=projectPoint(pose.xy+offset,-delta.y*sin(tilt)*.015);
    ink=uvOf(uv);
    tint=intensity;
    turn=abs(cosTilt);
  }
`;
// [LAW:single-enforcer] Every moving patch and flying fragment samples
// the same mask, fitted foreground and per-cell scramble selection.
const face =
  lettering +
  `
  uniform sampler2D letters;
  uniform sampler2D choices;
  uniform sampler2D paint;
  vec4 readFace(vec2 ink) {
    vec4 material=texture2D(paint,ink);
    if(material.a<.48)return vec4(0.);
    vec2 p = cellAt(ink);
    ivec2 cell = colorAt(p);
    vec3 glyph = texelFetch(choices,ivec2(cell.x,cell.y/2),0).xyz;
    if(glyph.z>0.){
      vec2 uv = vec2(glyph.x+p.x*glyph.z,glyph.y+mod(p.y,${rowHeight}.));
      float alpha = texture2D(letters,uv*2./vec2(textureSize(letters,0))).a;
      material.rgb=mix(texelFetch(palette,cell,0).rgb,
                       texelFetch(palette,cell+ivec2(0,1),0).rgb,alpha);
    }
    return vec4(material.rgb,1.);
  }
`;
const solidFragment =
  face +
  `
  uniform sampler2D lightMap;
  uniform vec2 resolution;
  varying vec2 ink;
  varying vec4 tint;
  varying float turn;
  varying float freeFace;
  void main() {
    vec4 material=readFace(ink);
    if(material.a==0.)discard;
    vec3 incident=texture2D(lightMap,gl_FragCoord.xy/resolution).rgb;
    bool spark=freeFace>1.5;
    vec3 pigment=spark ? vec3(.004,.004,.008) : material.rgb*(.35+.65*turn);
    vec3 emission=tint.rgb*tint.a*(spark?.65*turn:.84);
    gl_FragColor=vec4(pigment+emission+mix(vec3(.65),material.rgb,.35)*incident,1.);
    #include <colorspace_fragment>
  }
`;

// An exposure is a short line segment parallel to the incoming velocity.
// Rasterize its radiance once for the backdrop, the floor and all faces.
const spread = 30,
  maxTrail = 16;
const reach = Math.hypot(spread + maxTrail, spread);
const lightVertex =
  attributes +
  `
  varying vec3 local;
  varying vec3 light;
  void main(){
    float speed=length(velocity.xy);
    vec2 direction=velocity.xy/max(speed,.001);
    if(speed<.001)direction=vec2(1.,0.);
    float trail=min(${maxTrail}.,speed*.01);
    local=vec3(position.x*(${2 * spread}.+trail)-trail*.5,position.y*${2 * spread}.,trail);
    vec2 offset=local.x*direction+local.y*vec2(-direction.y,direction.x);
    light=intensity.rgb*pow(intensity.a,.8);
    if(velocity.w>0.)light+=(texelFetch(palette,colorAt(tile.xy+tile.zw*.5),0).rgb+.14)*velocity.w;
    gl_Position=projectPoint(pose.xy+offset*sizeOnScreen()*min(1.,(intensity.a+velocity.w)*500.),0.);
  }
`;
const lightFragment = `
  varying vec3 local;
  varying vec3 light;
  void main(){
    float back=max(-local.x,0.);
    vec2 d=local.xy+vec2(min(back,local.z),0.);
    float r=dot(d,d);
    float weight=1.-.82*min(1.,back/max(.01,local.z));
    float bulb=4.6*exp(-3.2*r)+.25*exp(-.48*r);
    float spill=.78*max(0.,1./(18.+r)-1./918.);
    gl_FragColor=vec4(light*weight*(bulb+spill),1.);
  }
`;
const backgroundVertex = `
  varying vec2 screen;
  void main(){screen=uv;gl_Position=vec4(position.xy*2.,.995,1.);}
`;
const backgroundFragment = `
  varying vec2 screen;
  uniform sampler2D lightMap;
  uniform vec4 view;
  uniform float floorY;
  uniform vec3 background;
  void main(){
    vec2 p=view.xy+vec2(screen.x,1.-screen.y)*view.zw;
    float depth=p.y-floorY;
    vec3 radiance=texture2D(lightMap,screen).rgb;
    radiance+=exp(-abs(depth)*1.7)*vec3(.046,.044,.061);
    if(depth>0.){
      vec2 reflection=vec2(screen.x,screen.y+2.*depth/view.w);
      radiance+=exp(-depth/13.)*(vec3(.002,.002,.003)+.27*texture2D(lightMap,reflection).rgb);
    }
    gl_FragColor=vec4(background+radiance,1.);
    #include <colorspace_fragment>
  }
`;
function mesh(geometry: T.BufferGeometry, material: T.ShaderMaterial) {
  const m = new T.Mesh(geometry, material);
  m.frustumCulled = false;
  return m;
}

export function stage(canvas: HTMLCanvasElement) {
  const doc = canvas.ownerDocument;
  const gpu = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  gpu.autoClear = false;
  const camera = new T.Camera();
  const target = new T.WebGLRenderTarget(1, 1, {
    depthBuffer: false,
    type: gpu.extensions.has("EXT_color_buffer_float")
      ? T.HalfFloatType
      : T.UnsignedByteType,
  });
  const quad = new T.PlaneGeometry();
  const globals = {
    view: { value: new T.Vector4() },
    resolution: { value: new T.Vector2() },
    lightMap: { value: null as T.Texture | null },
    background: { value: new T.Color() },
    floorY: { value: ground },
  };
  const sky = mesh(
    quad,
    new T.ShaderMaterial({
      uniforms: globals,
      vertexShader: backgroundVertex,
      fragmentShader: backgroundFragment,
      depthWrite: false,
    }),
  );
  // Retain the compiled programs for the panel lifetime. Each side has
  // its own uniforms so both can draw from different atlases in one pass.
  function shaders() {
    const scratch = atlasScratch(doc);
    const uniforms = {
      ...globals,
      paint: { value: null as T.DataTexture | null },
      letters: { value: null as T.DataTexture | null },
      palette: { value: null as T.DataTexture | null },
      choices: { value: null as T.DataTexture | null },
      page: { value: new T.Vector2() },
    };
    const faces = new T.ShaderMaterial({
      uniforms,
      vertexShader: solidVertex,
      fragmentShader: solidFragment,
      side: T.DoubleSide,
    });
    const lights = new T.ShaderMaterial({
      uniforms,
      vertexShader: lightVertex,
      fragmentShader: lightFragment,
      blending: T.AdditiveBlending,
      side: T.BackSide,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const effects = surfaceShader(uniforms, projection, face);
    return {
      scratch,
      uniforms,
      faces,
      lights,
      effects,
      dispose() {
        faces.dispose();
        lights.dispose();
        effects.dispose();
      },
    };
  }
  const outgoing = shaders(),
    incoming = shaders();
  // A loaded face can replace fallback pixels at the same fitted size.
  let fontRevision = 0;
  const fontChanged = () => fontRevision++;
  doc.fonts.addEventListener("loadingdone", fontChanged);
  doc.fonts.addEventListener("loadingerror", fontChanged);
  // Let WebKit link the programs while the ordinary panel is being
  // presented. Both layers use the same programs with separate uniforms.
  // The light pass targets a linear framebuffer, the others the display.
  gpu.compile(
    new T.Mesh(quad, [sky.material, incoming.faces, incoming.effects]),
    camera,
  );
  gpu.setRenderTarget(target);
  gpu.compile(mesh(quad, incoming.lights), camera);
  gpu.setRenderTarget(null);
  function sheet(
    surface: Surface,
    layer: ReturnType<typeof shaders>,
    initial: readonly PaintedSegment[],
  ) {
    const scramble = initial.some((s) => s.scramble);
    const patches = surfaceBatch(quad, layer.effects, initial);
    let ink = surface.ink;
    let revision = fontRevision;
    let atlas = buildAtlas(layer.scratch, surface, scramble);
    function texture(image: typeof atlas.pixels) {
      const map = new T.DataTexture(image.data, image.width, image.height);
      map.magFilter = map.minFilter = T.LinearFilter;
      map.colorSpace = T.SRGBColorSpace;
      map.needsUpdate = true;
      return map;
    }
    const paint = texture(atlas.pixels);
    paint.flipY = true;
    const palette = texture(atlas.palette);
    let letters = texture(atlas.letters.image);
    const { data: indices, width, height } = atlas.choices;
    const choices = new T.DataTexture(
      indices,
      width,
      height,
      T.RGBAFormat,
      T.FloatType,
    );
    choices.needsUpdate = true;
    layer.uniforms.palette.value = palette;
    layer.uniforms.letters.value = letters;
    layer.uniforms.choices.value = choices;
    const geom = new T.InstancedBufferGeometry();
    geom.setIndex(quad.index!.clone());
    for (const name of ["position", "uv"])
      geom.setAttribute(name, quad.getAttribute(name).clone());
    const max = initial.reduce(
      (n, s) => n + (s.kind === "physical" ? s.pieces.length : 1),
      0,
    );
    function data(name: string) {
      const a = new T.InstancedBufferAttribute(new Float32Array(max * 4), 4);
      a.setUsage(T.DynamicDrawUsage);
      geom.setAttribute(name, a);
      return a;
    }
    const tile = data("tile"),
      pose = data("pose"),
      velocity = data("velocity"),
      intensity = data("intensity");
    layer.uniforms.paint.value = paint;
    layer.uniforms.page.value.set(atlas.width, atlas.height);
    return {
      layout: surface.segments,
      lights: initial.some((s) => s.kind === "physical")
        ? mesh(geom, layer.lights)
        : undefined,
      faces: mesh(geom, layer.faces),
      paintEffects() {
        patches?.paint(gpu, camera);
      },
      write(art: Surface, segments: readonly PaintedSegment[], time: number) {
        const fontsChanged = revision !== fontRevision;
        if (fontsChanged || !sameInk(ink, art.ink)) {
          const previous = atlas.letters;
          atlas = buildAtlas(
            layer.scratch,
            art,
            scramble,
            fontsChanged ? undefined : previous,
          );
          paint.image.data = atlas.pixels.data;
          palette.image.data = atlas.palette.data;
          choices.image.data = atlas.choices.data;
          paint.needsUpdate = palette.needsUpdate = choices.needsUpdate = true;
          if (atlas.letters !== previous) {
            const image = atlas.letters.image;
            if (
              image.width === letters.image.width &&
              image.height === letters.image.height
            ) {
              letters.image.data = image.data;
              letters.needsUpdate = true;
            } else {
              letters.dispose();
              letters = texture(image);
              layer.uniforms.letters.value = letters;
            }
          }
        }
        ink = art.ink;
        revision = fontRevision;
        if (atlas.update(segments)) choices.needsUpdate = true;
        const view = globals.view.value;
        const depth = Math.min(1, view.w / 330);
        const center = view.y + view.w * 0.5;
        const distant = Math.sqrt(depth);
        const left = view.x - reach,
          right = view.x + view.z + reach;
        const top = view.y - reach,
          bottom = view.y + view.w + reach;
        let n = 0;
        segments.forEach((state, index) => {
          const shape = art.segments[index]!,
            box = shape.box;
          const { x, y } = atlas.slots[index]!;
          function whole(displacement: number) {
            tile.setXYZW(n, x, y, box.w, box.h);
            pose.setXYZW(
              n,
              box.x + box.w * 0.5,
              box.y + box.h * 0.5 + displacement,
              0,
              1,
            );
            velocity.setXYZW(n, 0, 0, 0, 0);
            intensity.setXYZW(n++, 0, 0, 0, 0);
          }
          if (state.kind === "hidden") return;
          if (state.kind === "held") return whole(0);
          if (state.kind === "surface") {
            switch (surfaceLayer(state)) {
              case "solid":
                return whole(0);
              case "hidden":
                return;
              case "translucent":
                return patches!.add(index, state, box, atlas.slots[index]!);
            }
          }
          const { pieces, strain, capturedAt } = state;
          if (
            !strain &&
            (capturedAt !== undefined
              ? time - capturedAt > coolingTime
              : pieces.every((p) => p.phase === "attached" && !p.since))
          ) {
            return whole(state.displacement);
          }
          pieces.forEach((p, i) => {
            if (p.phase === "waiting" || p.phase === "removed") return;
            if (p.x < left || p.x > right) return;
            const part = shape.pieces[i]!,
              { w, h } = part.box;
            const attached = p.phase === "attached",
              gather = p.phase === "approaching";
            const compression = attached ? strain : 0;
            const age = time - p.since;
            // The full flight, including the bounce, fits behind the
            // lettering. Leave the near plane at release and return to it
            // as the socket captures the piece. Physics stays in world units.
            let py = p.y;
            let scale = 1 - 0.12 * compression;
            let vy = p.velocity.y;
            if (!attached && depth < 1) {
              const distance = gather
                ? Math.abs(p.y - part.box.y - h * 0.5) / rowHeight
                : age / 0.12;
              const f = Math.min(1, distance);
              const blend = f * f * (3 - 2 * f);
              py += (center + (p.y - rowHeight) * depth - p.y) * blend;
              scale += (distant - 1) * blend;
              vy *= 1 + (depth - 1) * blend;
            }
            // The rotated light quad bounds both the spark and its trail.
            // Offscreen bodies still exchange momentum in the solver.
            if (py < top || py > bottom) return;
            const hot =
              attached && !p.since
                ? compression ** 3 *
                  Math.exp((-7 * Math.abs(p.x - box.x - box.w / 2)) / box.w)
                : glow(part.area / 32, age, p);
            const color = heated[Math.round(127 * hot ** 0.78)]!;
            tile.setXYZW(n, x + part.source.x, y + part.source.y, w, h);
            pose.setXYZW(
              n,
              p.x,
              py - 0.12 * compression * (part.source.y + (h - rowHeight) / 2),
              p.angle,
              scale,
            );
            velocity.setXYZW(
              n,
              p.velocity.x,
              vy,
              attached ? 0 : gather ? 1 : 2,
              gather ? 0.32 : 0,
            );
            intensity.setXYZW(n++, color.r, color.g, color.b, hot);
          });
        });
        setInstanceCount(geom, n);
        if (!n) return;
        for (const attribute of [tile, pose, velocity, intensity]) {
          attribute.clearUpdateRanges();
          attribute.addUpdateRange(0, n * 4);
          attribute.needsUpdate = true;
        }
      },
      dispose() {
        patches?.dispose();
        paint.dispose();
        choices.dispose();
        palette.dispose();
        letters.dispose();
        layer.uniforms.palette.value = null;
        layer.uniforms.letters.value = null;
        layer.uniforms.choices.value = null;
        geom.dispose();
        layer.uniforms.paint.value = null;
      },
    };
  }
  let old: ReturnType<typeof sheet> | undefined,
    live: ReturnType<typeof sheet> | undefined;
  function write(
    previous: ReturnType<typeof sheet> | undefined,
    surface: Surface | undefined,
    layer: ReturnType<typeof shaders>,
    states: readonly PaintedSegment[],
    time: number,
  ) {
    if (!surface || !states.length) {
      previous?.dispose();
      return;
    }
    if (previous?.layout !== surface.segments) {
      previous?.dispose();
      previous = sheet(surface, layer, states);
    }
    previous.write(surface, states, time);
    return previous;
  }
  let fitted: { viewport: Viewport; ratio: number } | undefined;
  function fit(viewport: Viewport) {
    const ratio = Math.min(2, doc.defaultView!.devicePixelRatio);
    if (fitted?.viewport === viewport && fitted.ratio === ratio) return;
    const { width, height, scale, top, left, background } = viewport;
    globals.view.value.set(left, top, width / scale, height / scale);
    globals.background.value.setStyle(background);
    const w = Math.round(width * ratio),
      h = Math.round(height * ratio);
    if (canvas.width !== w || canvas.height !== h) gpu.setSize(w, h, false);
    gpu.getDrawingBufferSize(globals.resolution.value);
    target.setSize(Math.round(width), Math.round(height));
    fitted = { viewport, ratio };
  }
  function clear() {
    fitted = undefined;
    old?.dispose();
    live?.dispose();
    old = live = undefined;
    outgoing.scratch.clear();
    incoming.scratch.clear();
    globals.lightMap.value = null;
    // [LAW:decomposition] The idle stage keeps its programs, while only
    // an active pass owns backing buffers sized to the panel.
    target.setSize(1, 1);
    gpu.setSize(1, 1, false);
  }
  return {
    canvas,
    clear,
    readPixels(into: Uint8Array<ArrayBuffer>) {
      const gl = gpu.getContext();
      if (gl.isContextLost()) return false;
      gl.readPixels(
        0,
        0,
        canvas.width,
        canvas.height,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        into,
      );
      return true;
    },
    dispose() {
      clear();
      doc.fonts.removeEventListener("loadingdone", fontChanged);
      doc.fonts.removeEventListener("loadingerror", fontChanged);
      outgoing.dispose();
      incoming.dispose();
      sky.material.dispose();
      quad.dispose();
      target.dispose();
      gpu.dispose();
      // Three releases its own objects. WebKit owns the drawing context
      // and must release its backing allocations when this panel is gone.
      gpu.forceContextLoss();
    },
    clearRow(row: number, fraction: number) {
      const edge = (n: number) =>
        Math.round(canvas.height * (1 - n * fraction));
      const bottom = edge(row + 1);
      gpu.setScissor(0, bottom, canvas.width, edge(row) - bottom);
      gpu.setScissorTest(true);
      gpu.clear();
      gpu.setScissorTest(false);
    },
    paint(
      viewport: Viewport,
      frame: PaintedFrame,
      before: Surface | undefined,
      after: Surface,
    ) {
      // Resizing discards the WebGL backing. Only do it in the task that
      // fills the replacement, while the previous raster remains visible.
      fit(viewport);
      const view = globals.view.value;
      globals.floorY.value =
        view.w >= 330
          ? ground
          : view.y + view.w * (0.5 + (ground - rowHeight) / 330);
      old = write(old, before, outgoing, frame.outgoing, frame.time);
      live = write(live, after, incoming, frame.incoming, frame.time);
      // Surface effects shade their own glow. Without physical fragments
      // the sky and labels can sample Three's black fallback texture.
      globals.lightMap.value =
        old?.lights || live?.lights ? target.texture : null;
      if (globals.lightMap.value) {
        gpu.setRenderTarget(target);
        gpu.clear();
        if (old?.lights) gpu.render(old.lights, camera);
        if (live?.lights) gpu.render(live.lights, camera);
        gpu.setRenderTarget(null);
      }
      gpu.clear();
      gpu.render(sky, camera);
      if (old) gpu.render(old.faces, camera);
      if (live) gpu.render(live.faces, camera);
      old?.paintEffects();
      live?.paintEffects();
    },
  };
}
