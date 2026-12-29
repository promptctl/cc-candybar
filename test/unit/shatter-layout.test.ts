import { segment } from "../../src/window-app/shatter-layout";

test("an occupied tile can have no ink at its origin or anywhere on the first row", () => {
  const box = { x: 20, y: -3, w: 4, h: 3 };
  const rows = [
    { left: 24, right: 24 },
    { left: 23.5, right: 24 },
    { left: 22, right: 24 },
  ];
  const { pieces } = segment("tip", box, rows, 813);
  expect(pieces).toHaveLength(1);
  expect(pieces[0]).toMatchObject({ box, source: { x: 0, y: 0 }, area: 2.5 });
});

test("a seeded bevel partitions each half-pixel of ink once in label coordinates", () => {
  const box = { x: -54, y: 30, w: 64, h: 30 };
  const rows = Array.from({ length: box.h }, (_, i) => {
    const left = box.x + Math.abs(15 - i) * 1.5;
    return { left, right: left + 40 };
  });
  function cuts(seed: number) {
    const shape = segment("arrow", box, rows, seed);
    expect(shape.pieces).toBe(shape.pieces);
    return shape.pieces.map(({ box, area, source }) => ({ box, area, source }));
  }
  const tiles = cuts(813);
  expect(cuts(813)).toEqual(tiles);
  expect(cuts(814)).not.toEqual(tiles);

  const uses = new Uint8Array(box.w * box.h * 2);
  for (const { box: tile, area, source } of tiles) {
    expect(source).toEqual({ x: tile.x - box.x, y: tile.y - box.y });
    let samples = 0;
    for (let y = source.y; y < source.y + tile.h; y++) {
      const row = rows[y]!;
      for (let x = source.x; x < source.x + tile.w; x += 0.5) {
        const sample = box.x + x + 0.25;
        if (sample < row.left || sample >= row.right) continue;
        const offset = (y * box.w + x) * 2;
        uses[offset] = uses[offset]! + 1;
        samples++;
      }
    }
    expect(samples).toBeGreaterThan(0);
    expect(samples / 2).toBe(area);
  }
  expect(uses.filter((n) => n === 1)).toHaveLength(2 * 40 * box.h);
});
