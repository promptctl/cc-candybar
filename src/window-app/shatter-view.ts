import * as T from "three";
import { incandescence } from "./motion-ink.js";
import { ground, rowHeight } from "./shatter-layout.js";
import {
  glow,
  type ShatterFrame,
  type VisibleSegment,
} from "./shatter-motion.js";
import type { Surface } from "./shatter-art.js";

export interface Viewport {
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
const attributes =
  projection +
  `
  attribute vec4 tile;
  attribute vec4 pose;
  attribute vec4 intensity;
  attribute vec4 velocity;
  uniform vec2 page;
  varying vec2 ink;
  varying vec4 tint;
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
    delta*=shrink;
    delta.y*=pose.w;
    vec2 folded=vec2(delta.x,delta.y*cosTilt);
    vec2 tangent=vec2(cos(angle),sin(angle));
    vec2 offset=folded.x*tangent+folded.y*vec2(-tangent.y,tangent.x);
    gl_Position=projectPoint(pose.xy+offset,-delta.y*sin(tilt)*.015);
    ink=uvOf(uv);
    tint=intensity;
    turn=abs(cosTilt);
  }
`;
const solidFragment = `
  uniform sampler2D paint;
  uniform sampler2D lightMap;
  uniform vec2 resolution;
  varying vec2 ink;
  varying vec4 tint;
  varying float turn;
  varying float freeFace;
  void main() {
    vec4 material=texture2D(paint,ink);
    if(material.a<.48)discard;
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
const lightVertex =
  attributes +
  `
  varying vec3 local;
  varying float incoming;
  void main(){
    float speed=length(velocity.xy);
    vec2 direction=velocity.xy/max(speed,.001);
    if(speed<.001)direction=vec2(1.,0.);
    float trail=min(16.,speed*.01);
    local=vec3(position.x*(60.+trail)-trail*.5,position.y*60.,trail);
    vec2 offset=local.x*direction+local.y*vec2(-direction.y,direction.x);
    incoming=velocity.w;
    tint=intensity;
    ink=uvOf(vec2(.5));
    gl_Position=projectPoint(pose.xy+offset*step(.0001,tint.a+incoming),0.);
  }
`;
const lightFragment = `
  varying vec3 local;
  varying float incoming;
  varying vec2 ink;
  varying vec4 tint;
  uniform sampler2D paint;
  void main(){
    float back=clamp(-local.x,0.,local.z);
    vec2 d=local.xy+vec2(back,0.);
    float r=dot(d,d);
    float weight=1.-.82*back/max(.01,local.z);
    float bulb=4.6*exp(-3.2*r)+.25*exp(-.48*r);
    float spill=.78*max(0.,1./(18.+r)-1./918.);
    vec3 light=tint.rgb*pow(tint.a,.8)+(texture2D(paint,ink).rgb+.14)*incoming;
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
  uniform vec2 band;
  uniform float floorY;
  uniform float extent;
  void main(){
    vec2 p=view.xy+vec2(screen.x,1.-screen.y)*view.zw;
    float depth=p.y-floorY;
    vec2 centre=(p-vec2(0.,30.))/extent;
    vec3 sky=vec3(.003,.0034,.0065)+exp(-5.*dot(centre,centre))*vec3(.004,.004,.009);
    vec3 radiance=texture2D(lightMap,screen).rgb;
    radiance+=exp(-abs(depth)*1.7)*vec3(.046,.044,.061);
    if(depth>0.){
      vec2 reflection=vec2(screen.x,screen.y+2.*depth/view.w);
      radiance+=exp(-depth/13.)*(vec3(.002,.002,.003)+.27*texture2D(lightMap,reflection).rgb);
    }
    gl_FragColor=vec4(sky+radiance,1.);
    #include <colorspace_fragment>
    if(p.y<band.x||p.y>=band.y){
      vec3 base=linearToOutputTexel(vec4(sky,1.)).rgb;
      vec3 glow=max(gl_FragColor.rgb-base,vec3(0.));
      vec3 a=glow/(1.-base);
      float alpha=max(a.r,max(a.g,a.b));
      gl_FragColor=vec4(glow+base*alpha,alpha);
    }
  }
`;
function mesh(geometry: T.BufferGeometry, material: T.ShaderMaterial) {
  const m = new T.Mesh(geometry, material);
  m.frustumCulled = false;
  return m;
}

export function stage(canvas: HTMLCanvasElement) {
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
    band: { value: new T.Vector2() },
    lightMap: { value: target.texture },
    extent: { value: 1 },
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
  function sheet(surface: Surface) {
    let atlas = surface.atlas();
    const paint = new T.CanvasTexture(atlas.canvas);
    paint.colorSpace = T.SRGBColorSpace;
    paint.generateMipmaps = false;
    paint.minFilter = T.LinearFilter;
    const geom = new T.InstancedBufferGeometry();
    geom.setIndex(quad.index!.clone());
    for (const name of ["position", "uv"])
      geom.setAttribute(name, quad.getAttribute(name).clone());
    const max = surface.segments.reduce((n, s) => n + s.pieces.length, 0);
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
    const uniforms = {
      ...globals,
      paint: { value: paint },
      page: { value: new T.Vector2(atlas.width, atlas.height) },
    };
    const faces = mesh(
      geom,
      new T.ShaderMaterial({
        uniforms,
        vertexShader: solidVertex,
        fragmentShader: solidFragment,
        side: T.DoubleSide,
      }),
    );
    const lights = mesh(
      geom,
      new T.ShaderMaterial({
        uniforms,
        vertexShader: lightVertex,
        fragmentShader: lightFragment,
        blending: T.AdditiveBlending,
        side: T.BackSide,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
    return {
      layout: surface.segments,
      lights,
      faces,
      write(art: Surface, segments: VisibleSegment[], time: number) {
        if (art !== surface) {
          surface = art;
          atlas = art.atlas();
          paint.image = atlas.canvas;
        }
        if (atlas.update(segments)) paint.needsUpdate = true;
        let n = 0;
        segments.forEach(({ pieces, strain }, index) => {
          const shape = surface.segments[index]!,
            box = shape.box;
          const top = index * rowHeight;
          if (
            !strain &&
            pieces.every(
              (p) => p.phase === "attached" && (!p.since || time - p.since > 1),
            )
          ) {
            tile.setXYZW(n, 0, top, box.w, box.h);
            pose.setXYZW(
              n,
              box.x + box.w * 0.5,
              box.y + box.h * 0.5 + segments[index]!.displacement,
              0,
              1,
            );
            velocity.setXYZW(n, 0, 0, 0, 0);
            intensity.setXYZW(n++, 0, 0, 0, 0);
            return;
          }
          pieces.forEach((p, i) => {
            if (p.phase === "waiting" || p.phase === "removed") return;
            const part = shape.pieces[i]!,
              { w, h } = part.box;
            const attached = p.phase === "attached",
              gather = p.phase === "approaching";
            const compression = attached ? strain : 0;
            const age = time - p.since;
            const remaining = glow(part.area / 32, age, attached);
            const hot = attached
              ? p.since
                ? 0.24 * remaining
                : compression ** 3 *
                  Math.exp((-7 * Math.abs(p.x - box.x - box.w / 2)) / box.w)
              : (gather ? 0.5 : 1) * remaining;
            const color = heated[Math.round(127 * hot ** 0.78)]!;
            tile.setXYZW(n, part.source.x, top + part.source.y, w, h);
            pose.setXYZW(
              n,
              p.x,
              p.y - 0.12 * compression * (part.source.y + (h - rowHeight) / 2),
              p.angle,
              1 - 0.12 * compression,
            );
            velocity.setXYZW(
              n,
              p.velocity.x,
              p.velocity.y,
              attached ? 0 : gather ? 1 : 2,
              gather ? 0.32 : 0,
            );
            intensity.setXYZW(n++, color.r, color.g, color.b, hot);
          });
        });
        geom.instanceCount = n;
        for (const attribute of [tile, pose, velocity, intensity])
          attribute.needsUpdate = true;
      },
      dispose() {
        paint.dispose();
        geom.dispose();
        faces.material.dispose();
        lights.material.dispose();
      },
    };
  }
  let old: ReturnType<typeof sheet> | undefined,
    live: ReturnType<typeof sheet> | undefined;
  function clear() {
    old?.dispose();
    live?.dispose();
    old = live = undefined;
  }
  return {
    canvas,
    clear,
    dispose() {
      clear();
      sky.material.dispose();
      quad.dispose();
      target.dispose();
      gpu.dispose();
    },
    resize(
      extent: number,
      {
        width,
        height,
        scale,
        top,
        left,
        margins,
      }: Viewport & { margins: { above: number; below: number } },
    ) {
      globals.view.value.set(left, top, width / scale, height / scale);
      globals.band.value.set(
        top + margins.above / scale,
        top + (height - margins.below) / scale,
      );
      globals.extent.value = extent;
      const ratio = Math.min(
        2,
        canvas.ownerDocument.defaultView!.devicePixelRatio,
      );
      const w = Math.round(width * ratio),
        h = Math.round(height * ratio);
      if (canvas.width !== w || canvas.height !== h) gpu.setSize(w, h, false);
      gpu.getDrawingBufferSize(globals.resolution.value);
      target.setSize(Math.round(width), Math.round(height));
    },
    paint(frame: ShatterFrame, before: Surface, after: Surface) {
      if (old?.layout !== before.segments) {
        old?.dispose();
        old = sheet(before);
      }
      if (live?.layout !== after.segments) {
        live?.dispose();
        live = sheet(after);
      }
      old.write(before, frame.outgoing, frame.time);
      live.write(after, frame.incoming, frame.time);
      gpu.setRenderTarget(target);
      gpu.clear();
      gpu.render(old.lights, camera);
      gpu.render(live.lights, camera);
      gpu.setRenderTarget(null);
      gpu.clear();
      gpu.render(sky, camera);
      gpu.render(old.faces, camera);
      gpu.render(live.faces, camera);
    },
  };
}
