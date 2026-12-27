import { ColorRgba, Oklch } from "@promptctl/rich-js";
import {
  Color,
  DataTexture,
  FloatType,
  FrontSide,
  MathUtils,
  RGBAFormat,
  ShaderMaterial,
  SpotLight,
  UniformsLib,
  UniformsUtils,
  Vector2,
  type CanvasTexture,
  type InstancedMesh,
  type Scene,
} from "three";
import { MotionError } from "./contract.js";
import {
  pixelsPerMetre,
  type Fragment,
  type Lamp,
  type Radiation,
} from "./geometry.js";

// [LAW:one-source-of-truth] The same linear radiance colours the surface
// and its outgoing light. The exposure is relative to a black body at
// 1600 K, so the Stefan-Boltzmann constant cancels in the ratio.
function tint(l: number, c: number, h: number) {
  const rgb = new Oklch(l, c, h).toRgba();
  return new Color(ColorRgba.rgb24(rgb));
}
const onsetKelvin = 700;
const red = tint(0.62, 0.25, 29);
const amber = tint(0.8, 0.17, 65);
const white = tint(0.99, 0.015, 90);

function radiance(out: Color, { kelvin, emissivity }: Radiation) {
  const visible = MathUtils.smoothstep(kelvin, onsetKelvin, 1000);
  if (kelvin < 1800)
    out.lerpColors(red, amber, MathUtils.smoothstep(kelvin, 1100, 1800));
  else out.lerpColors(amber, white, MathUtils.smoothstep(kelvin, 1800, 2700));
  return out.multiplyScalar(visible * emissivity * (kelvin / 1600) ** 4);
}

// [LAW:decomposition] WebGL compiles the scene's lamp count into the
// program. Hot material instead shares one spatial index per camera.
// Each tile names only the local sources reaching it and the raised
// triangles crossing it. No per-tile limit or truncation in dense bursts.
const rowWidth = 256;
interface Tile {
  lights: number[];
  faces: number[];
}

class LightGrid {
  readonly uniforms = {
    lightGrid: { value: null as DataTexture | null },
    gridSize: { value: new Vector2() },
    tileSize: { value: 0 },
    raised: { value: false },
  };
  private readonly tiles: Tile[] = [];
  private data = new Float32Array(0);
  private used = 0;
  private refs = 0;
  private limit = 0;
  private readonly glow = new Color();

  begin(width: number, height: number, zoom: number, limit: number) {
    // A failed submission can leave a partially binned frame.
    if (this.refs) this.tiles.length = 0;
    this.limit = limit;
    // Keep at least 16 CSS pixels per tile when zooming out. An overview
    // should never need a larger grid than its full-size camera.
    const tileSize = Math.ceil(16 / Math.min(1, zoom));
    this.uniforms.tileSize.value = tileSize;
    this.uniforms.gridSize.value.set(
      Math.ceil(width / tileSize),
      Math.ceil(height / tileSize),
    );
    this.uniforms.raised.value = false;
    this.used = this.refs = 0;
  }

  private reserve(count: number) {
    if (count <= this.data.length) return;
    const rows = Math.min(
      this.limit,
      MathUtils.ceilPowerOfTwo(Math.ceil(count / (4 * rowWidth))),
    );
    if (rows * rowWidth * 4 < count)
      throw new MotionError("Local lighting exceeds the device texture limit");
    const data = new Float32Array(rows * rowWidth * 4);
    data.set(this.data);
    this.data = data;
    const grid = this.uniforms.lightGrid;
    grid.value?.dispose();
    grid.value = new DataTexture(data, rowWidth, rows, RGBAFormat, FloatType);
  }

  // Clamp offscreen intersections to the edge tile. A ray to an emitter
  // just outside the view can still cross a face outside that view.
  private bin(
    kind: keyof Tile,
    left: number,
    bottom: number,
    right: number,
    top: number,
  ) {
    const { x: cols, y: rows } = this.uniforms.gridSize.value;
    const tileSize = this.uniforms.tileSize.value;
    const x0 = MathUtils.clamp(Math.floor(left / tileSize), 0, cols - 1);
    const x1 = MathUtils.clamp(Math.floor(right / tileSize), 0, cols - 1);
    const y0 = MathUtils.clamp(Math.floor(-top / tileSize), 0, rows - 1);
    const y1 = MathUtils.clamp(Math.floor(-bottom / tileSize), 0, rows - 1);
    for (let y = y0; y <= y1; y++) {
      for (let i = y * cols + x0; i <= y * cols + x1; i++) {
        const tile = (this.tiles[i] ??= { lights: [], faces: [] });
        tile[kind].push(this.used / 4);
        this.refs++;
      }
    }
    this.reserve(this.used + 8);
    const start = this.used;
    this.used += 8;
    return start;
  }

  emit({ pose, radiation: body }: Fragment<unknown>, z: number, order: number) {
    if (!body || body.kelvin <= onsetKelvin) return this.glow.setRGB(0, 0, 0);
    const x = pose.centre[0] * pixelsPerMetre,
      y = -pose.centre[1] * pixelsPerMetre;
    const { r, g, b } = radiance(this.glow, body);
    const area = body.area * pixelsPerMetre ** 2;
    const radius = Math.sqrt(area / Math.PI);
    // Put the point one equivalent radius above its sheet. Three's smooth
    // distance window reaches zero at ten radii.
    const range = 10 * radius;
    const { x: cols, y: rows } = this.uniforms.gridSize.value;
    const tileSize = this.uniforms.tileSize.value;
    if (
      x + range < 0 ||
      y - range > 0 ||
      x - range > cols * tileSize ||
      -y - range > rows * tileSize
    )
      return this.glow;
    if (!this.used) this.used = 4 * cols * rows;
    const i = this.bin("lights", x - range, y - range, x + range, y + range);
    this.data.set(
      [x, y, z + radius, range, r * area, g * area, b * area, order],
      i,
    );
    return this.glow;
  }

  get active() {
    return this.used > 0;
  }

  occlude(m: ArrayLike<number>, count: number) {
    this.uniforms.raised.value = true;
    for (let i = 0; i < count * 16; i += 16) {
      const x = m[i + 12]!,
        y = m[i + 13]!;
      const bx = x + m[i]!,
        by = y + m[i + 1]!;
      const cx = x + m[i + 4]!,
        cy = y + m[i + 5]!;
      const j = this.bin(
        "faces",
        Math.min(x, bx, cx),
        Math.min(y, by, cy),
        Math.max(x, bx, cx),
        Math.max(y, by, cy),
      );
      this.data.set([x, y, m[i + 14]!, 0, bx, by, cx, cy], j);
    }
  }

  finish() {
    const size = this.uniforms.gridSize.value;
    if (!this.used) {
      size.set(0, 0);
      return;
    }
    this.reserve(this.used + this.refs);
    // Each header contains the start of the light indices, the start
    // of the face indices, and the exclusive end (in float components).
    for (let i = 0; i < size.x * size.y; i++) {
      const tile = this.tiles[i];
      const j = 4 * i;
      this.data[j] = this.used;
      if (tile) {
        this.data.set(tile.lights, this.used);
        this.used += tile.lights.length;
      }
      this.data[j + 1] = this.used;
      if (tile) {
        this.data.set(tile.faces, this.used);
        this.used += tile.faces.length;
        tile.faces.length = tile.lights.length = 0;
      }
      this.data[j + 2] = this.used;
    }
    this.refs = 0;
    this.uniforms.lightGrid.value!.needsUpdate = true;
  }

  dispose() {
    this.uniforms.lightGrid.value?.dispose();
    this.uniforms.lightGrid.value = null;
    this.data = new Float32Array(0);
    this.tiles.length = 0;
  }
}

export class Lighting {
  readonly local = new LightGrid();
  readonly powered = { value: false };
  private readonly lamps: SpotLight[] = [];

  constructor(private readonly scene: Scene) {}

  mount(
    i: number,
    { rgb, candela, height }: Lamp,
    x: number,
    y: number,
    z: number,
  ) {
    let light = this.lamps[i];
    if (!light) {
      light = new SpotLight();
      light.angle = Math.PI * 0.4;
      light.penumbra = 0.25;
      light.shadow.mapSize.set(512, 512);
      // Parallel sheets need only a few depth steps to avoid self-shadow.
      light.shadow.bias = -(2 ** -20);
      this.scene.add(light, light.target);
      this.lamps.push(light);
    }
    // Three measures distance in the drawing's millimetres.
    light.color.setHex(rgb);
    light.intensity = candela * pixelsPerMetre ** 2;
    light.position.set(x, y, z + height * pixelsPerMetre);
    light.target.position.set(x, y, z);
    light.castShadow = false;
    light.shadow.camera.near = light.position.z / 2;
    light.shadow.camera.far = light.position.z + 1;
  }

  private trim(count: number) {
    while (this.lamps.length > count) {
      const light = this.lamps.pop()!;
      this.scene.remove(light, light.target);
      light.dispose();
    }
  }

  finish(count: number, layers: Iterable<{ mesh: InstancedMesh }>) {
    this.trim(count);
    // Three specializes programs by lamp count. Keep fitted lamps mounted
    // at zero power so a slider edit over a flat scene only changes uniforms.
    this.powered.value = this.lamps.some((light) => light.intensity > 0);
    if (this.powered.value || this.local.active) {
      for (const { mesh } of layers) {
        if (!mesh.castShadow || !mesh.count) continue;
        const matrices = mesh.instanceMatrix.array;
        if (this.local.active) this.local.occlude(matrices, mesh.count);
        // [LAW:one-source-of-truth] One optical plane per layer. Put the
        // near plane halfway to the closest possible caster, keeping depth
        // precision at the receivers even on a tall lamp support.
        for (const light of this.lamps) {
          const gap = light.position.z - matrices[14]!;
          if (!light.intensity || gap <= 0) continue;
          light.castShadow = true;
          const camera = light.shadow.camera;
          camera.near = Math.min(camera.near, gap / 2);
        }
      }
      for (const light of this.lamps)
        if (light.castShadow) light.shadow.camera.updateProjectionMatrix();
    }
    this.local.finish();
  }

  dispose() {
    this.trim(0);
    this.local.dispose();
  }
}

// [LAW:one-source-of-truth] The optical plane sets lamp and shadow
// distances. Only the display projection uses the picking tie-breaker.
export function inscription(ink: { value: CanvasTexture }, lighting: Lighting) {
  return new ShaderMaterial({
    lights: true,
    shadowSide: FrontSide,
    uniforms: {
      ...UniformsUtils.clone(UniformsLib.lights),
      ...lighting.local.uniforms,
      powered: lighting.powered,
      ink,
    },
    vertexShader: `
      #include <common>
      #include <shadowmap_pars_vertex>
      attribute vec2 origin;
      attribute vec2 along;
      attribute vec2 across;
      attribute vec4 emission;
      varying vec2 at;
      varying vec3 vViewPosition;
      varying vec3 surface;
      flat varying vec4 glow;
      void main() {
        vec2 point = origin + uv.x * along + uv.y * across;
        at = vec2(point.x,1.0-point.y);
        vec4 worldPosition = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vec4 mvPosition = viewMatrix * worldPosition;
        vViewPosition = -mvPosition.xyz;
        surface = worldPosition.xyz;
        glow = emission;
        #include <shadowmap_vertex>
        gl_Position = projectionMatrix * viewMatrix * vec4(surface.xy, emission.w, 1.0);
      }`,
    fragmentShader: `
      #include <common>
      #include <lights_pars_begin>
      #include <lights_lambert_pars_fragment>
      #include <shadowmap_pars_fragment>
      uniform sampler2D ink;
      uniform highp sampler2D lightGrid;
      uniform vec2 gridSize;
      uniform float tileSize;
      uniform bool raised;
      uniform bool powered;
      varying vec2 at;
      varying vec3 surface;
      flat varying vec4 glow;

      vec4 entry(int i) {
        return texelFetch(lightGrid, ivec2(i % ${rowWidth}, i / ${rowWidth}), 0);
      }
      int address(int i) {
        return int(entry(i / 4)[i % 4]);
      }
      ivec2 tile(vec2 p) {
        return ivec2(clamp(floor(p * vec2(1., -1.) / tileSize), vec2(0.), gridSize - 1.));
      }
      ivec3 header(ivec2 cell) {
        return ivec3(entry(cell.y * int(gridSize.x) + cell.x).xyz);
      }

      // A sheet can block a ray only where it crosses that sheet's plane.
      bool blocked(vec3 source) {
        ivec2 a = tile(surface.xy), b = tile(source.xy);
        ivec2 lo = min(a,b), hi = max(a,b);
        for (int y = lo.y; y <= hi.y; ++y) {
          for (int x = lo.x; x <= hi.x; ++x) {
            ivec3 h = header(ivec2(x,y));
            for (int i = h.y; i < h.z; ++i) {
              int j = address(i);
              vec3 corner = entry(j).xyz;
              if (corner.z <= surface.z || corner.z >= source.z) continue;
              float t = (corner.z - surface.z) / (source.z - surface.z);
              vec2 p = mix(surface.xy, source.xy, t);
              vec4 edge = entry(j+1);
              vec2 u = corner.xy - p, v = edge.xy - p, w = edge.zw - p;
              if (u.x*v.y >= u.y*v.x && v.x*w.y >= v.y*w.x && w.x*u.y >= w.y*u.x)
                return true;
            }
          }
        }
        return false;
      }

      vec3 incident() {
        if (gridSize.x == 0.) return vec3(0.);
        ivec3 h = header(tile(surface.xy));
        vec3 sum = vec3(0.);
        for (int i = h.x; i < h.y; ++i) {
          int j = address(i);
          vec4 source = entry(j);
          vec3 d = source.xyz - surface;
          float r = length(d);
          if (d.z <= 0. || r >= source.w) continue;
          vec4 intensity = entry(j+1);
          if (intensity.w == glow.w) continue;
          if (raised && blocked(source.xyz)) continue;
          sum += intensity.rgb * (d.z / r) * getDistanceAttenuation(r, source.w, 2.);
        }
        return sum;
      }

      void main() {
        vec4 paint = texture2D(ink,at);
        if (!powered && gridSize.x == 0. && all(equal(glow.rgb, vec3(0.)))) {
          gl_FragColor = paint;
          return;
        }
        vec3 albedo = sRGBTransferEOTF(paint).rgb;
        LambertMaterial material = LambertMaterial(albedo, 0.);
        vec3 normal = vec3(0., 0., 1.);
        ReflectedLight reflectedLight = ReflectedLight(vec3(0.),vec3(0.),vec3(0.),vec3(0.));
        #include <lights_fragment_begin>
        vec3 color = albedo + reflectedLight.directDiffuse + glow.rgb;
        color += BRDF_Lambert(albedo) * incident();
        gl_FragColor = vec4(color,paint.a);
        #include <colorspace_fragment>
      }`,
  });
}
