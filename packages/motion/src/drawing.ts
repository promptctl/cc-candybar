import {
  BufferGeometry,
  CircleGeometry,
  MeshBasicMaterial,
  Color,
  Matrix4,
  DataTexture,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  OrthographicCamera,
  Raycaster,
  Scene,
  type ShaderMaterial,
  Triangle as ThreeTriangle,
  Vector2,
  Vector3,
  type Ray,
  type WebGLRenderer,
} from "three";
import {
  covers,
  onFace,
  type Cut,
  type Lamp,
  type MaterialPoint,
} from "./geometry.js";
import { pixelsPerMetre, type Triangle } from "./layout.js";
import { inscription, Lighting } from "./lighting.js";
import type { Vec, ParticleBatch } from "./contract.js";
import type { Image, Raster } from "./ink.js";
export type { Image } from "./ink.js";

function textureFor(ink: Raster) {
  const texture = new DataTexture();
  texture.image = ink;
  texture.flipY = true;
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function pair(count: number) {
  return new InstancedBufferAttribute(new Float32Array(2 * count), 2);
}

// The instance buffers retain their peak capacity as pieces leave the view.
// Upload only the prefix this draw can read.
function upload(attribute: InstancedBufferAttribute, count: number) {
  attribute.clearUpdateRanges();
  if (count < attribute.count)
    attribute.addUpdateRange(0, count * attribute.itemSize);
  attribute.needsUpdate = true;
}

// [LAW:one-source-of-truth] Each instance maps the unit triangle onto a
// material face. Intersecting the same forward instanceMatrix triangles that
// the shader draws avoids Matrix4.invert() rounding an exact cut edge to -1 ULP.
class Layer<K> {
  mesh: InstancedMesh<BufferGeometry, ShaderMaterial>;
  private capacity: number;
  private readonly material: ShaderMaterial;
  private readonly ink: { value: DataTexture };
  private emission: InstancedBufferAttribute;
  private origin: InstancedBufferAttribute;
  private along: InstancedBufferAttribute;
  private across: InstancedBufferAttribute;
  private readonly pieces: Vec[] = [];
  private readonly partIds: number[] = [];
  private readonly pieceIds: number[] = [];
  private readonly fitted: boolean[] = [];
  private legible = true;
  private readonly sources: number[] = [];
  private readonly faces: Triangle[] = [];
  private mapped: readonly Cut[] = [];

  constructor(
    readonly id: unknown,
    readonly key: K,
    ink: Raster,
    count: number,
    private readonly lighting: Lighting,
  ) {
    this.capacity = Math.max(1, count);
    this.ink = { value: textureFor(ink) };
    this.material = inscription(this.ink, lighting);
    const built = this.allocateMesh(this.capacity);
    this.emission = built.emission;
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
    const emission = new InstancedBufferAttribute(
      new Float32Array(4 * capacity),
      4,
    );
    geometry.setAttribute("emission", emission);
    const origin = pair(capacity);
    const along = pair(capacity);
    const across = pair(capacity);
    geometry.setAttribute("origin", origin);
    geometry.setAttribute("along", along);
    geometry.setAttribute("across", across);
    const mesh = new InstancedMesh(geometry, this.material, capacity);
    // Drawing culls individual pieces before packing their instances.
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    return { mesh, origin, along, across, emission };
  }

  // [LAW:locality-or-seam] Grow instance buffer capacity across progressive
  // fracture splits without disposing or re-uploading the texture.
  ensureCapacity(required: number, scene: Scene) {
    if (required <= this.capacity) return;
    const nextCapacity = Math.max(required, this.capacity * 2);
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    const built = this.allocateMesh(nextCapacity);
    this.capacity = nextCapacity;
    this.emission = built.emission;
    this.origin = built.origin;
    this.along = built.along;
    this.across = built.across;
    this.mesh = built.mesh;
    this.mapped = [];
    scene.add(this.mesh);
  }

  // [LAW:locality-or-seam] Reuse the uploaded texture across live
  // label changes. Three requires fresh storage when its dimensions change.
  private inscribe(source: Raster) {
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

  update(
    { sheet, fragments, elevation, legible = true }: Image<K>,
    inView: readonly number[],
    depth: number,
  ) {
    this.inscribe(sheet.ink);
    this.legible = legible;
    const z = Math.fround(elevation * pixelsPerMetre);
    this.mesh.castShadow = z > 0;
    // [LAW:one-source-of-truth] Only new material coordinates change UVs.
    const remap =
      inView.length !== this.mapped.length ||
      inView.some((n, index) => fragments[n]!.cut !== this.mapped[index]);
    const matrices = this.mesh.instanceMatrix.array;
    let moved = remap,
      relit = remap;
    let i = 0;
    for (const n of inView) {
      const {
        pose,
        cut,
        pivotPx: [px, py],
        partId,
        pieceId,
        surface,
      } = fragments[n]!;
      const order = depth + n;
      const [x, y] = pose.centre;
      const glow = this.lighting.local.emit(fragments[n]!, z, order);
      const fitted = pose.status === "fitted";
      // Elastic vertices already carry the world pose. Reflect physical Y
      // in both the rigid rotation and the face basis.
      const triangles = surface?.worldPx ?? cut.triangles;
      const cos = surface ? 1 : Math.cos(-pose.angle);
      const sin = surface ? 0 : Math.sin(-pose.angle);
      const tx = surface ? 0 : x * pixelsPerMetre;
      const ty = surface ? 0 : -y * pixelsPerMetre;
      for (let j = 0; j < triangles.length; j++) {
        const [a, c, b] = triangles[j]!;
        const bx = b[0] - a[0],
          by = a[1] - b[1];
        const cx = c[0] - a[0],
          cy = a[1] - c[1];
        const ax = a[0] - px,
          ay = py - a[1];
        // [LAW:one-source-of-truth] Three initializes each instance to identity.
        // Write just the two edge columns and origin that hit() also reads.
        const offset = i * 16;
        // Lamp-only edits change uniforms. Avoid uploading unchanged
        // geometry or appearance by comparing the actual GPU precision.
        const ux = Math.fround(cos * bx - sin * by),
          uy = Math.fround(sin * bx + cos * by);
        const vx = Math.fround(cos * cx - sin * cy),
          vy = Math.fround(sin * cx + cos * cy);
        const ox = Math.fround(cos * ax - sin * ay + tx),
          oy = Math.fround(sin * ax + cos * ay + ty);
        moved ||=
          matrices[offset] !== ux ||
          matrices[offset + 1] !== uy ||
          matrices[offset + 4] !== vx ||
          matrices[offset + 5] !== vy ||
          matrices[offset + 12] !== ox ||
          matrices[offset + 13] !== oy ||
          matrices[offset + 14] !== z;
        matrices[offset] = ux;
        matrices[offset + 1] = uy;
        matrices[offset + 4] = vx;
        matrices[offset + 5] = vy;
        matrices[offset + 12] = ox;
        matrices[offset + 13] = oy;
        matrices[offset + 14] = z;
        relit ||=
          this.emission.getW(i) !== order ||
          this.emission.getX(i) !== Math.fround(glow.r) ||
          this.emission.getY(i) !== Math.fround(glow.g) ||
          this.emission.getZ(i) !== Math.fround(glow.b);
        this.emission.setXYZW(i, glow.r, glow.g, glow.b, order);
        this.partIds[i] = partId;
        this.pieceIds[i] = pieceId;
        this.fitted[i] = fitted;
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
    this.mesh.visible = i > 0;
    if (remap) {
      this.mapped = inView.map((n) => fragments[n]!.cut);
      if (i > 0) {
        upload(this.origin, i);
        upload(this.along, i);
        upload(this.across, i);
      }
    }
    if (i && moved) upload(this.mesh.instanceMatrix, i);
    if (i && relit) upload(this.emission, i);
  }

  private readonly vA = new Vector3();
  private readonly vB = new Vector3();
  private readonly vC = new Vector3();
  private readonly hitPoint = new Vector3();
  private readonly bary = new Vector3();

  // [LAW:one-source-of-truth] The lamp rides the accepted material face,
  // including its elastic deformation. At a shared cut the front face wins.
  mount(lamp: Lamp, index: number) {
    const { vA, vB, vC, hitPoint, bary } = this;
    const m = this.mesh.instanceMatrix.array;
    hitPoint.set(lamp.at[0], lamp.at[1], 0);
    for (let i = this.mesh.count - 1; i >= 0; --i) {
      // Incoming material shares the fitted layer before it seats.
      if (!this.fitted[i]) continue;
      const [a, b, c] = this.faces[i]!;
      // Undo the draw winding. The sheet decides edge ownership before
      // Three interpolates the selected face, just as it does for picking.
      if (!covers(a, c, b, lamp.at)) continue;
      vA.set(...a, 0);
      vB.set(...b, 0);
      vC.set(...c, 0);
      if (!ThreeTriangle.getBarycoord(hitPoint, vA, vB, vC, bary)) continue;
      const o = i * 16;
      this.lighting.mount(
        index,
        lamp,
        m[o + 12]! + bary.y * m[o]! + bary.z * m[o + 4]!,
        m[o + 13]! + bary.y * m[o + 1]! + bary.z * m[o + 5]!,
        m[o + 14]!,
      );
      return true;
    }
    return false;
  }

  hit(ray: Ray, minZ: number, maxZ: number) {
    const { vA, vB, vC, hitPoint, bary } = this;
    const m = this.mesh.instanceMatrix.array;
    let best: { z: number; face: number; u: number; v: number } | null = null;
    for (let i = 0; i < this.mesh.count; i++) {
      const o = i * 16;
      const z = this.emission.getW(i);
      vA.set(m[o + 12]!, m[o + 13]!, z);
      vB.set(m[o + 12]! + m[o]!, m[o + 13]! + m[o + 1]!, z);
      vC.set(m[o + 12]! + m[o + 4]!, m[o + 13]! + m[o + 5]!, z);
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
      interactive: this.legible && this.fitted[i]!,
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
  private readonly lighting = new Lighting(this.scene);
  private readonly camera = new OrthographicCamera();
  private readonly layers = new Map<unknown, Layer<K>>();
  private readonly ray = new Raycaster();

  private remove(layer: Layer<K>) {
    this.layers.delete(layer.id);
    layer.dispose();
  }

  private grains?: InstancedMesh<CircleGeometry, MeshBasicMaterial> | undefined;
  private dropGrains() {
    if (!this.grains) return;
    this.scene.remove(this.grains);
    this.grains.geometry.dispose();
    this.grains.material.dispose();
    this.grains.dispose();
    this.grains = undefined;
  }

  private drawGrains(batches: readonly ParticleBatch[]) {
    let count = 0;
    for (const b of batches) count += b.angles.length;
    if (!count) {
      this.dropGrains();
      return;
    }
    const capacity = this.grains?.instanceMatrix.count ?? 0;
    if (!this.grains || count > capacity) {
      this.dropGrains();
      this.grains = new InstancedMesh(
        new CircleGeometry(1, 16),
        new MeshBasicMaterial(),
        Math.max(count, capacity * 2),
      );
      this.grains.frustumCulled = false;
      this.scene.add(this.grains);
    }
    const mesh = this.grains,
      color = new Color(),
      matrix = new Matrix4();
    let n = 0;
    for (const { positions, radius, color: ink } of batches) {
      const r = radius * pixelsPerMetre;
      color.setHex(ink);
      matrix.makeScale(r, r, 1);
      for (let i = 0; i < positions.length; i += 2) {
        matrix.setPosition(
          positions[i]! * pixelsPerMetre,
          -positions[i + 1]! * pixelsPerMetre,
          -0.5,
        );
        mesh.setMatrixAt(n, matrix);
        mesh.setColorAt(n++, color);
      }
    }
    mesh.count = n;
    upload(mesh.instanceMatrix, n);
    upload(mesh.instanceColor!, n);
  }

  render(
    renderer: WebGLRenderer,
    materials: ReadonlyArray<Image<K>>,
    width: number,
    height: number,
    zoom: number,
    particles: readonly ParticleBatch[],
  ) {
    this.drawGrains(particles);
    const visible = new Set<unknown>(materials.map((m) => m.id ?? m.key));
    for (const layer of this.layers.values())
      if (!visible.has(layer.id)) this.remove(layer);
    const { lighting } = this;
    lighting.local.begin(
      width,
      height,
      zoom,
      renderer.capabilities.maxTextureSize,
    );
    let lampCount = 0;
    let depth = 0;
    const right = width / pixelsPerMetre;
    const bottom = height / pixelsPerMetre;
    const inView: number[] = [];
    // Equal-height sheets retain the solver's order, including detached
    // layers beneath their live successors.
    const ordered = materials.some((m) => m.elevation)
      ? [...materials].sort((a, b) => a.elevation - b.elevation)
      : materials;
    for (const material of ordered) {
      const { key, sheet, fragments } = material;
      const id: unknown = material.id ?? key;
      // [LAW:one-source-of-truth] Cull only in this camera. Its GPU draw
      // and hit map use the same ordered faces, even across re-entry.
      inView.length = 0;
      let count = 0;
      for (let n = 0; n < fragments.length; n++) {
        const fragment = fragments[n]!;
        if (!fragment.surface && !material.elevation && !material.lamps) {
          const [x, y] = fragment.pose.centre;
          const r = fragment.radius;
          if (x + r < 0 || y + r < 0 || x - r > right || y - r > bottom) {
            // Its light may still reach a receiver inside this camera.
            if (fragment.radiation) lighting.local.emit(fragment, 0, depth + n);
            continue;
          }
        }
        inView.push(n);
        count += fragment.cut.triangles.length;
      }
      // Keep the original depths. Renumbering them changes ray rounding
      // at exact cut edges as unrelated pieces leave the camera.
      const base = depth;
      depth += fragments.length;
      let layer = this.layers.get(id);
      if (!layer) {
        if (!count) continue;
        layer = new Layer<K>(id, key, sheet.ink, count, lighting);
        this.layers.set(id, layer);
        this.scene.add(layer.mesh);
      } else {
        layer.ensureCapacity(count, this.scene);
      }
      layer.update(material, inView, base);
      if (material.lamps)
        for (const lamp of material.lamps)
          if (layer.mount(lamp, lampCount)) lampCount++;
    }
    lighting.finish(lampCount, this.layers.values());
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
    this.dropGrains();
    for (const layer of this.layers.values()) this.remove(layer);
    this.lighting.dispose();
  }
}
