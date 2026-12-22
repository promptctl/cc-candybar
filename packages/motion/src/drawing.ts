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
import type { Piece } from "./contract.js";
import { pixelsPerMetre } from "./layout.js";

function textureFor(ink: HTMLCanvasElement) {
  const texture = new CanvasTexture(ink);
  texture.generateMipmaps = false;
  texture.minFilter = LinearFilter;
  return texture;
}

// The source and destination are both sRGB canvases. Sample the stored
// colour directly. Lighting, when present, belongs in linear space.
function inscription(ink: { value: CanvasTexture }) {
  return new ShaderMaterial({
    uniforms: { ink },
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
  private readonly ink: { value: CanvasTexture };
  private readonly mesh: InstancedMesh<PlaneGeometry, ShaderMaterial>;
  private readonly intervals: InstancedBufferAttribute;
  private readonly ray = new Raycaster();

  constructor(
    ink: HTMLCanvasElement,
    readonly count: number,
  ) {
    this.ink = { value: textureFor(ink) };
    this.intervals = new InstancedBufferAttribute(
      new Float32Array(count * 2),
      2,
    );
    const geometry = new PlaneGeometry();
    geometry.setAttribute("interval", this.intervals);
    this.mesh = new InstancedMesh(geometry, inscription(this.ink), count);
    this.scene.add(this.mesh);
    this.camera.position.z = count + 1;
    this.camera.far = count + 2;
    this.camera.left = this.camera.top = 0;
  }

  // [LAW:locality-or-seam] Only a change of texture dimensions requires
  // a new allocation. A new reading can keep the mesh and shader program.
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

  render(
    renderer: WebGLRenderer,
    source: HTMLCanvasElement,
    pieces: ReadonlyArray<Piece<K>>,
    width: number,
    height: number,
  ) {
    this.inscribe(source);
    this.camera.right = width;
    this.camera.bottom = -height;
    this.camera.updateProjectionMatrix();
    const matrix = new Matrix4();
    const scale = new Matrix4();
    pieces.forEach(
      ({ centre: [x, y], size: [w, h], angle, interval: [a, b] }, i) => {
        this.intervals.setXY(i, a, b);
        // [LAW:one-source-of-truth] Reflect the downward physical Y axis once.
        // Later pieces sit in front. Raycasting sees the same depth and pose.
        matrix
          .makeRotationZ(-angle)
          .multiply(scale.makeScale(w * pixelsPerMetre, h * pixelsPerMetre, 1));
        matrix.setPosition(x * pixelsPerMetre, -y * pixelsPerMetre, i);
        this.mesh.setMatrixAt(i, matrix);
      },
    );
    this.intervals.needsUpdate = true;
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
    const a = this.intervals.getX(index),
      b = this.intervals.getY(index);
    const { x: u, y: v } = first.uv;
    if (u >= 1 || v <= 0) return null;
    return { index, u: a + (b - a) * u, v: 1 - v };
  }

  dispose() {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.ink.value.dispose();
  }
}
