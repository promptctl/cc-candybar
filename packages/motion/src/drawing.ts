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
  Vector2,
  type Object3D,
  type WebGLRenderer,
} from "three";
import type { MaterialSample } from "./dynamics.js";
import { contains, onFace, type MaterialPoint } from "./geometry.js";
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
// material face. The raycaster uses that very transform. The three texture
// attributes map its barycentric coordinates to the original inscription.
// They are float32 and only paint. A hit reads the face's own triangle.
class Layer<K> {
  readonly mesh: InstancedMesh<BufferGeometry, ShaderMaterial>;
  private readonly ink: { value: CanvasTexture };
  private readonly origin: InstancedBufferAttribute;
  private readonly along: InstancedBufferAttribute;
  private readonly across: InstancedBufferAttribute;
  private readonly pieces: Vec[] = [];
  private readonly sources: Array<number | readonly Triangle[]> = [];
  private readonly faces: Triangle[] = [];
  private original?: readonly Triangle[];
  private mapped: ReadonlyArray<Image<K>["fragments"][number]["cut"]> = [];
  private readonly pose = new Matrix4();
  private readonly face = new Matrix4();
  constructor(
    readonly key: K,
    canvas: HTMLCanvasElement,
    count: number,
  ) {
    this.ink = { value: textureFor(canvas) };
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
    this.origin = pair(count);
    this.along = pair(count);
    this.across = pair(count);
    geometry.setAttribute("origin", this.origin);
    geometry.setAttribute("along", this.along);
    geometry.setAttribute("across", this.across);
    this.mesh = new InstancedMesh(geometry, inscription(this.ink), count);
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
    const remap = fragments.some(
      ({ cut, surface }, index) =>
        cut !== this.mapped[index] || surface?.original !== this.original,
    );
    this.original = fragments[0]?.surface?.original;
    let i = 0;
    for (const {
      pose,
      cut,
      pivotPx: [px, py],
      surface,
    } of fragments) {
      const [x, y] = pose.centre;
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
        if (remap) {
          const [from, across, along] = cut.uv[j]!;
          this.origin.setXY(i, from[0], from[1]);
          this.along.setXY(i, along[0] - from[0], along[1] - from[1]);
          this.across.setXY(i, across[0] - from[0], across[1] - from[1]);
          this.pieces[i] = cut.interval;
          this.sources[i] = surface?.original ?? cut.faces[j]!;
          this.faces[i] = [from, along, across];
        }
        i++;
      }
    }
    if (remap) {
      this.mapped = fragments.map((f) => f.cut);
      this.origin.needsUpdate =
        this.along.needsUpdate =
        this.across.needsUpdate =
          true;
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.computeBoundingSphere();
    return depth;
  }

  // [LAW:one-source-of-truth] Interpolate on the winning material face.
  // Both the action and the grip keep that point across display sizes.
  point(i: number, { x, y }: Vector2): MaterialPoint<K> {
    const uv = onFace(this.faces[i]!, [x, y]);
    const source = this.sources[i]!;
    return {
      key: this.key,
      piece: this.pieces[i]!,
      face:
        typeof source === "number"
          ? source
          : source.findIndex((t) => contains([t], uv)),
      uv,
    };
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.ink.value.dispose();
  }
}

export class Drawing<K> {
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera();
  private readonly layers = new Map<K, Layer<K>>();
  private readonly byMesh = new Map<Object3D, Layer<K>>();
  private readonly ray = new Raycaster();

  private remove(layer: Layer<K>) {
    this.layers.delete(layer.key);
    this.byMesh.delete(layer.mesh);
    layer.dispose();
  }

  render(
    renderer: WebGLRenderer,
    materials: ReadonlyArray<Image<K>>,
    width: number,
    height: number,
  ) {
    const visible = new Set(materials.map((m) => m.key));
    for (const layer of this.layers.values())
      if (!visible.has(layer.key)) this.remove(layer);
    let depth = 0;
    for (const material of materials) {
      const { key, sheet, fragments } = material;
      const count = fragments.reduce((n, f) => n + f.cut.triangles.length, 0);
      let layer = this.layers.get(key);
      if (layer?.mesh.count !== count) {
        const next = new Layer<K>(key, sheet.ink, count);
        if (layer) this.remove(layer);
        this.layers.set(key, next);
        this.byMesh.set(next.mesh, next);
        this.scene.add(next.mesh);
        layer = next;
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
    const first = this.ray.intersectObjects(this.scene.children, false)[0];
    if (!first?.uv || first.instanceId === undefined) return null;
    return this.byMesh.get(first.object)!.point(first.instanceId, first.uv);
  }
  dispose() {
    for (const layer of this.layers.values()) this.remove(layer);
  }
}
