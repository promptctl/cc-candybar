import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  EqualStencilFunc,
  Mesh,
  MeshStandardMaterial,
} from "three";
import type { Box } from "./geometry.js";
import { waterline, type LiquidSample } from "./liquid.js";

// [LAW:one-source-of-truth] A single gauge spans all windows of the
// vessel. The face stencil cuts the same holes in it as in the lettering.
function strip(count: number, color: number, roughness: number) {
  const geometry = new BufferGeometry();
  const vertices = new BufferAttribute(
    new Float32Array(18 * count),
    3,
  ).setUsage(DynamicDrawUsage);
  const normals = new BufferAttribute(new Float32Array(18 * count), 3).setUsage(
    DynamicDrawUsage,
  );
  geometry.setAttribute("position", vertices);
  geometry.setAttribute("normal", normals);
  const material = new MeshStandardMaterial({
    color,
    roughness,
    transparent: true,
    side: DoubleSide,
    depthWrite: false,
    depthTest: false,
    stencilWrite: true,
    stencilFunc: EqualStencilFunc,
    stencilRef: 1,
  });
  material.forceSinglePass = true;
  const mesh = new Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return {
    mesh,
    vertices,
    normals,
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

export function gauge(count: number, box: Box) {
  const wet = strip(count + 1, 0x51c9de, 0.58);
  const top = strip(count + 1, 0x6bd4eb, 0.31);
  // [LAW:one-source-of-truth] The front wall ends every wet pass.
  // It is never culled, even when all the apertures are shut. Dry
  // controls neither write nor read a mask.
  wet.mesh.onAfterRender = (renderer) => renderer.clearStencil();
  let previous: LiquidSample | undefined;
  return {
    meshes: [top.mesh, wet.mesh],
    set(water: LiquidSample) {
      if (water === previous) return;
      previous = water;
      wet.mesh.visible = water.fill > 0;
      top.mesh.visible = water.fill > 0 && water.fill < 1;
      if (water.fill === 0) return;
      const { height, breadth, length, floor } = water;
      const up = floor === "bottom" ? 1 : -1;
      const base = -(box.y + (up === 1 ? box.height : 0));
      const line = waterline(water);
      for (let i = 0; i <= count; i++) {
        const a = line[i]!,
          b = line[i + 1]!;
        // [LAW:domain-language] Slope is rise over run in the physical
        // chamber. A wider label stretches its gauge, never the normal.
        const slope = (b.depth - a.depth) / ((b.x - a.x) * length);
        const norm = Math.hypot(1, slope);
        for (let k = 0; k < 6; k++) {
          const right = (k === 1 || k === 4 || k === 5) === (up === 1);
          const upper = k === 2 || k === 3 || k === 5;
          const edge = right ? b : a;
          const x = box.x + edge.x * box.width;
          const y = base + (up * edge.depth * box.height) / height;
          const v = 6 * i + k;
          wet.vertices.setXYZ(v, x, upper ? y : base, 0);
          wet.normals.setXYZ(v, 0, 0, 1);
          top.vertices.setXYZ(v, x, y, upper ? -breadth : 0);
          top.normals.setXYZ(v, -slope / norm, up / norm, 0);
        }
      }
      wet.vertices.needsUpdate = top.vertices.needsUpdate = true;
      top.normals.needsUpdate = wet.normals.needsUpdate = true;
    },
    dispose() {
      wet.dispose();
      top.dispose();
    },
  };
}
