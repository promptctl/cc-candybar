import {
  BufferGeometry,
  CanvasTexture,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  OrthographicCamera,
  Raycaster,
  Scene,
  ShaderMaterial,
  Triangle as ThreeTriangle,
  Vector2,
  Vector3,
  type Ray,
  type WebGLRenderer,
} from "three";
import {
  onFace,
  type Cut,
  type MaterialPoint,
  type MaterialSample,
} from "./geometry.js";
import { pixelsPerMetre, type Sheet, type Triangle } from "./layout.js";
import type { Vec } from "./contract.js";

export type Image<K> = MaterialSample<K, Sheet>;

function textureFor(ink: HTMLCanvasElement) {
  const texture = new CanvasTexture(ink);
  texture.generateMipmaps = false;
  texture.minFilter = LinearFilter;
  return texture;
}

// Both canvases use sRGB. Keep one inscription per moving control, even
// when the texture crosses a hinge or a physical cut through a glyph.
function inscription(ink: { value: CanvasTexture }) {
  return new ShaderMaterial({
    uniforms: { ink },
    vertexShader: `
      attribute vec2 origin;
      attribute vec2 along;
      attribute vec2 across;
      varying vec2 at;
      void main() {
        vec2 point = origin + uv.x * along + uv.y * across;
        at = vec2(point.x,1.0-point.y);
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform sampler2D ink;
      varying vec2 at;
      void main() { gl_FragColor=texture2D(ink,at); }`,
  });
}

function pair(count: number) {
  return new InstancedBufferAttribute(new Float32Array(2 * count), 2);
}

// [LAW:one-source-of-truth] Each instance maps the unit triangle onto a
// material face. Intersecting the same forward instanceMatrix triangles that
// the shader draws avoids Matrix4.invert() rounding an exact cut edge to -1 ULP.
class Layer<K> {
  mesh: InstancedMesh<BufferGeometry, ShaderMaterial>;
  private capacity: number;
  private readonly material: ShaderMaterial;
  private readonly ink: { value: CanvasTexture };
  private origin: InstancedBufferAttribute;
  private along: InstancedBufferAttribute;
  private across: InstancedBufferAttribute;
  private readonly pieces: Vec[] = [];
  private readonly partIds: number[] = [];
  private readonly pieceIds: number[] = [];
  private readonly interactives: boolean[] = [];
  private readonly sources: number[] = [];
  private readonly faces: Triangle[] = [];
  private mapped: readonly Cut[] = [];
  private readonly pose = new Matrix4();
  private readonly face = new Matrix4();
  constructor(
    readonly id: unknown,
    readonly key: K,
    canvas: HTMLCanvasElement,
    count: number,
  ) {
    this.capacity = Math.max(1, count);
    this.ink = { value: textureFor(canvas) };
    this.material = inscription(this.ink);
    const built = this.allocateMesh(this.capacity);
    this.origin = built.origin;
    this.along = built.along;
    this.across = built.across;
    this.mesh = built.mesh;
    this.mesh.count = count;
  }

  private allocateMesh(capacity: number) {
    const geometry = new BufferGeometry();
    geometry.setAttribute(
      "position",
      new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3),
    );
    geometry.setAttribute(
      "uv",
      new Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2),
    );
    geometry.setIndex([0, 1, 2]);
    const origin = pair(capacity);
    const along = pair(capacity);
    const across = pair(capacity);
    geometry.setAttribute("origin", origin);
    geometry.setAttribute("along", along);
    geometry.setAttribute("across", across);
    const mesh = new InstancedMesh(geometry, this.material, capacity);
    return { mesh, origin, along, across };
  }

  // [LAW:locality-or-seam] Grow instance buffer capacity across progressive
  // fracture splits without disposing or re-uploading the CanvasTexture.
  ensureCapacity(required: number, scene: Scene) {
    if (required <= this.capacity) return;
    const nextCapacity = Math.max(required, this.capacity * 2);
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    const built = this.allocateMesh(nextCapacity);
    this.capacity = nextCapacity;
    this.origin = built.origin;
    this.along = built.along;
    this.across = built.across;
    this.mesh = built.mesh;
    this.mapped = [];
    scene.add(this.mesh);
  }

  // [LAW:locality-or-seam] Reuse the uploaded texture across live
  // label changes. Three requires fresh storage when its dimensions change.
  private inscribe(source: HTMLCanvasElement) {
    const texture = this.ink.value;
    const old = texture.image;
    if (source === old) return;
    if (source.width !== old.width || source.height !== old.height) {
      this.ink.value = textureFor(source);
      texture.dispose();
    } else {
      texture.image = source;
      texture.needsUpdate = true;
    }
  }

  update({ sheet, fragments }: Image<K>, depth: number) {
    this.inscribe(sheet.ink);
    // [LAW:one-source-of-truth] Only new material coordinates change UVs.
    const remap =
      fragments.length !== this.mapped.length ||
      fragments.some(({ cut }, index) => cut !== this.mapped[index]);
    let i = 0;
    for (const {
      pose,
      cut,
      pivotPx: [px, py],
      partId,
      pieceId,
      surface,
    } of fragments) {
      const [x, y] = pose.centre;
      const interactive = pose.status === "fitted";
      if (surface) this.pose.identity().setPosition(0, 0, depth++);
      else
        this.pose
          .makeRotationZ(-pose.angle)
          .setPosition(x * pixelsPerMetre, -y * pixelsPerMetre, depth++);
      // [LAW:one-source-of-truth] Reflect the downward physical Y axis once
      // in the pose and its face basis. UVs follow the texture's own origin.
      for (const [j, [a, c, b]] of (
        surface?.worldPx ?? cut.triangles
      ).entries()) {
        this.face
          .set(
            b[0] - a[0],
            c[0] - a[0],
            0,
            a[0] - px,
            a[1] - b[1],
            a[1] - c[1],
            0,
            py - a[1],
            0,
            0,
            1,
            0,
            0,
            0,
            0,
            1,
          )
          .premultiply(this.pose);
        this.mesh.setMatrixAt(i, this.face);
        this.partIds[i] = partId;
        this.pieceIds[i] = pieceId;
        this.interactives[i] = interactive;
        if (remap) {
          const [from, across, along] = cut.uv[j]!;
          this.origin.setXY(i, from[0], from[1]);
          this.along.setXY(i, along[0] - from[0], along[1] - from[1]);
          this.across.setXY(i, across[0] - from[0], across[1] - from[1]);
          this.pieces[i] = cut.interval;
          this.sources[i] = cut.faces[j]!;
          this.faces[i] = [from, along, across];
        }
        i++;
      }
    }
    this.mesh.count = i;
    if (remap) {
      this.mapped = fragments.map((f) => f.cut);
      this.origin.needsUpdate =
        this.along.needsUpdate =
        this.across.needsUpdate =
          true;
    }
    if (i > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.computeBoundingSphere();
    }
    return depth;
  }

  private readonly vA = new Vector3();
  private readonly vB = new Vector3();
  private readonly vC = new Vector3();
  private readonly hitPoint = new Vector3();
  private readonly bary = new Vector3();

  hit(ray: Ray, minZ: number, maxZ: number) {
    const { vA, vB, vC, hitPoint, bary } = this;
    const m = this.mesh.instanceMatrix.array;
    let best: { z: number; face: number; u: number; v: number } | null = null;
    for (let i = 0; i < this.mesh.count; i++) {
      const o = i * 16;
      vA.set(m[o + 12]!, m[o + 13]!, m[o + 14]!);
      vB.set(
        m[o + 12]! + m[o]!,
        m[o + 13]! + m[o + 1]!,
        m[o + 14]! + m[o + 2]!,
      );
      vC.set(
        m[o + 12]! + m[o + 4]!,
        m[o + 13]! + m[o + 5]!,
        m[o + 14]! + m[o + 6]!,
      );
      if (!ray.intersectTriangle(vA, vB, vC, true, hitPoint)) continue;
      if (hitPoint.z <= minZ || hitPoint.z > maxZ) continue;
      if (!ThreeTriangle.getBarycoord(hitPoint, vA, vB, vC, bary)) continue;
      minZ = hitPoint.z;
      best = { z: hitPoint.z, face: i, u: bary.y, v: bary.z };
    }
    return best;
  }

  // [LAW:one-source-of-truth] Interpolate on the winning material face.
  // Both the action and the grip keep that point across display sizes.
  point(i: number, u: number, v: number): MaterialPoint<K> {
    return {
      key: this.key,
      piece: this.pieces[i]!,
      partId: this.partIds[i]!,
      pieceId: this.pieceIds[i]!,
      interactive: this.interactives[i]!,
      face: this.sources[i]!,
      uv: onFace(this.faces[i]!, [u, v]),
    };
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.ink.value.dispose();
  }
}

export class Drawing<K> {
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera();
  private readonly layers = new Map<unknown, Layer<K>>();
  private readonly ray = new Raycaster();

  private remove(layer: Layer<K>) {
    this.layers.delete(layer.id);
    layer.dispose();
  }

  render(
    renderer: WebGLRenderer,
    materials: ReadonlyArray<Image<K>>,
    width: number,
    height: number,
  ) {
    const visible = new Set<unknown>(materials.map((m) => m.id ?? m.key));
    for (const layer of this.layers.values())
      if (!visible.has(layer.id)) this.remove(layer);
    let depth = 0;
    for (const material of materials) {
      const { key, sheet, fragments } = material;
      const id: unknown = material.id ?? key;
      const count = fragments.reduce((n, f) => n + f.cut.triangles.length, 0);
      let layer = this.layers.get(id);
      if (!layer) {
        layer = new Layer<K>(id, key, sheet.ink, count);
        this.layers.set(id, layer);
        this.scene.add(layer.mesh);
      } else {
        layer.ensureCapacity(count, this.scene);
      }
      depth = layer.update(material, depth);
    }
    this.camera.position.z = depth + 1;
    this.camera.far = depth + 2;
    this.camera.left = this.camera.top = 0;
    this.camera.right = width;
    this.camera.bottom = -height;
    this.camera.updateProjectionMatrix();
    renderer.render(this.scene, this.camera);
  }

  hit(x: number, y: number) {
    this.ray.setFromCamera(new Vector2(x * 2 - 1, 1 - y * 2), this.camera);
    // Every mesh here is opaque material. Even an inactive face wins
    // over an active one behind it, just as it does in the depth buffer.
    let bestZ = this.camera.position.z - this.camera.far;
    const maxZ = this.camera.position.z - this.camera.near;
    let best: { layer: Layer<K>; face: number; u: number; v: number } | null =
      null;
    for (const layer of this.layers.values()) {
      const hit = layer.hit(this.ray.ray, bestZ, maxZ);
      if (!hit) continue;
      bestZ = hit.z;
      best = { layer, face: hit.face, u: hit.u, v: hit.v };
    }
    return best && best.layer.point(best.face, best.u, best.v);
  }
  dispose() {
    for (const layer of this.layers.values()) this.remove(layer);
  }
}
