import {
  CanvasTexture,
  InstancedBufferAttribute,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  OrthographicCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  ShaderMaterial,
  Vector2,
  type WebGLRenderer,
} from "three";
import type { Piece, Vec } from "./contract.js";
import { pixelsPerMetre, type Placement } from "./layout.js";

// The source and destination are both sRGB canvases. Sample the stored
// colour directly. Lighting, when present, belongs in linear space.
function inscription(ink: CanvasTexture) {
  return new ShaderMaterial({
    uniforms: { ink: { value: ink } },
    vertexShader: `
      attribute vec2 interval;
      varying vec2 at;
      void main() {
        at = vec2(mix(interval.x, interval.y, uv.x), uv.y);
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform sampler2D ink;
      varying vec2 at;
      void main() { gl_FragColor = texture2D(ink, at); }`,
  });
}

export class Drawing<K> {
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera();
  private readonly texture: CanvasTexture;
  private readonly mesh: InstancedMesh<PlaneGeometry, ShaderMaterial>;
  private readonly intervals: Vec[];
  private readonly ray = new Raycaster();

  constructor(
    readonly placement: Placement<K>,
    pieces: ReadonlyArray<Piece<K>>,
  ) {
    this.texture = new CanvasTexture(placement.ink);
    this.texture.generateMipmaps = false;
    this.texture.minFilter = LinearFilter;
    this.intervals = pieces.map((p) => [...p.interval]);
    const geometry = new PlaneGeometry();
    geometry.setAttribute(
      "interval",
      new InstancedBufferAttribute(new Float32Array(this.intervals.flat()), 2),
    );
    this.mesh = new InstancedMesh(
      geometry,
      inscription(this.texture),
      pieces.length,
    );
    this.scene.add(this.mesh);
    this.camera.position.z = pieces.length + 1;
    this.camera.far = pieces.length + 2;
    this.camera.left = this.camera.top = 0;
  }

  render(
    renderer: WebGLRenderer,
    pieces: ReadonlyArray<Piece<K>>,
    width: number,
    height: number,
  ) {
    this.camera.right = width;
    this.camera.bottom = -height;
    this.camera.updateProjectionMatrix();
    const matrix = new Matrix4();
    const scale = new Matrix4();
    pieces.forEach(({ centre: [x, y], size: [w, h], angle }, i) => {
      // [LAW:one-source-of-truth] Reflect the downward physical Y axis once.
      // Later pieces sit in front. Raycasting sees the same depth and pose.
      matrix
        .makeRotationZ(-angle)
        .multiply(scale.makeScale(w * pixelsPerMetre, h * pixelsPerMetre, 1));
      matrix.setPosition(x * pixelsPerMetre, -y * pixelsPerMetre, i);
      this.mesh.setMatrixAt(i, matrix);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.computeBoundingSphere();
    renderer.render(this.scene, this.camera);
  }

  hit(x: number, y: number) {
    this.ray.setFromCamera(new Vector2(x * 2 - 1, 1 - y * 2), this.camera);
    // Pick the closest opaque surface FIRST. An inactive surface still
    // occludes a working button behind it.
    const first = this.ray.intersectObject(this.mesh, false)[0];
    if (!first?.uv || first.instanceId === undefined) return null;
    const index = first.instanceId;
    const [a, b] = this.intervals[index]!;
    const { x: u, y: v } = first.uv;
    if (u >= 1 || v <= 0) return null;
    const region = this.placement.actionAt(a + (b - a) * u, 1 - v);
    return region && { index, ...region };
  }

  dispose() {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.texture.dispose();
  }
}
