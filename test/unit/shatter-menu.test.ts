import { segment } from "../../src/window-app/shatter-layout";
import { menuMotion } from "../../src/window-app/shatter-menu";

function label(group: string, y: number, menuRow?: string, x = 0, w = 60) {
  return {
    segment: segment(
      group,
      { x, y, w, h: 30 },
      Array.from({ length: 30 }, () => ({ left: x, right: x + w })),
      813,
    ),
    menuRow,
  };
}

function retained(...args: Parameters<typeof label>) {
  const fit = label(...args);
  Object.defineProperty(fit.segment, "pieces", {
    get() {
      throw Error("Retained cuts should not fracture or gather");
    },
  });
  return fit;
}

const held = { kind: "held", scramble: false };
const hidden = { kind: "hidden", scramble: false };

test("lifting the door shifts and rewraps its neighbors without breaking them", () => {
  const closed = [
    retained("door", 0),
    retained("status", 0, undefined, 60),
    retained("status", 30),
  ];
  const open = [
    label("door", 0, "settings"),
    retained("status", 30, undefined, 0, 120),
  ];
  expect(menuMotion(closed, [retained("status", 30)], 813)).toBeUndefined();
  const arrive = menuMotion(closed, open, 813)!;
  const depart = menuMotion(open, closed, 813)!;
  try {
    const opening = arrive.sample(0);
    const closing = depart.sample(0);
    expect(opening.outgoing).toEqual([]);
    expect(opening.incoming[0]?.kind).toBe("physical");
    expect(opening.incoming[1]).toEqual(held);
    expect(closing.incoming).toEqual([]);
    expect(closing.outgoing[0]?.kind).toBe("physical");
    expect(closing.outgoing[1]).toEqual(held);
    expect(arrive.sample(4).idle).toBe(true);
    expect(depart.sample(4).idle).toBe(true);
  } finally {
    arrive.dispose();
    depart.dispose();
  }
});

test("a second drop under one trigger keeps the first drop and every wrapped piece", () => {
  const one = [retained("picker", 0), retained("picker", 30, "a")];
  const both = [
    retained("picker", -60),
    retained("picker", -30, "a"),
    retained("picker", 0, "a"),
    label("picker", 30, "b"),
  ];
  for (const opening of [true, false]) {
    const motion = opening
      ? menuMotion(one, both, 1)!
      : menuMotion(both, one, 1)!;
    try {
      const frame = motion.sample(0);
      const visible = opening ? frame.incoming : frame.outgoing;
      expect(visible.slice(0, 3)).toEqual([held, held, held]);
      expect(visible[3]?.kind).toBe("physical");
      expect(opening ? frame.outgoing : frame.incoming).toEqual([]);
    } finally {
      motion.dispose();
    }
  }
});

test("two different drops can reuse one physical cut while their shared parent moves", () => {
  const option = label("picker", 30, "a");
  const motion = menuMotion(
    [retained("parent", 0, "header"), option],
    [retained("parent", -30, "header"), { ...option, menuRow: "b" }],
    813,
    { exit: "scan", entry: "scan" },
  )!;
  try {
    const frame = motion.sample(0);
    expect(frame.outgoing[0]).toEqual(hidden);
    expect(frame.outgoing[1]).toMatchObject({ kind: "surface", progress: 0 });
    expect(frame.incoming[1]).toMatchObject({ kind: "surface", progress: -1 });
    expect(frame.incoming[0]).toEqual(held);
    expect(motion.sample(4).idle).toBe(true);
  } finally {
    motion.dispose();
  }
});
