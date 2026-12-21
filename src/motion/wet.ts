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
import type { LiquidSample } from "./liquid.js";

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
  let previous: LiquidSample | undefined;
  return {
    meshes: [wet.mesh, top.mesh],
    set(water: LiquidSample | undefined) {
      if (water === previous) return;
      previous = water;
      wet.mesh.visible = !!water && water.fill > 0;
      top.mesh.visible = !!water && water.fill > 0 && water.fill < 1;
      if (!water || water.fill === 0) return;
      const { depths, height, breadth, length, floor } = water;
      const up = floor === "bottom" ? 1 : -1;
      const base = -(box.y + (up === 1 ? box.height : 0));
      // [LAW:one-source-of-truth] Constant half-cells against both walls
      // and interpolation between centres keep the integral equal to fill.
      const u = (i: number) => Math.max(0, Math.min(1, (i - 0.5) / count));
      const d = (i: number) => depths[Math.max(0, Math.min(count - 1, i - 1))]!;
      for (let i = 0; i <= count; i++) {
        const a = u(i),
          b = u(i + 1);
        // [LAW:domain-language] Slope is rise over run in the physical
        // chamber. A wider label stretches its gauge, never the normal.
        const slope = (d(i + 1) - d(i)) / ((b - a) * length);
        const norm = Math.hypot(1, slope);
        for (let k = 0; k < 6; k++) {
          const right = (k === 1 || k === 4 || k === 5) === (up === 1);
          const upper = k === 2 || k === 3 || k === 5;
          const x = box.x + (right ? b : a) * box.width;
          const y = base + (up * d(right ? i + 1 : i) * box.height) / height;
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
