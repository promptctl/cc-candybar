import type { Game, Group } from "../../examples/plugins/service/arcade.mjs";
import {
  begin, board, seconds, seedOf, step, tickRate,
  type Input, type Point, type Round,
} from "../../site/game/simulation";

// A game as its lines would set it, over the blank game's settings.
type Setting = Partial<Omit<Game, "groups">> & { groups: Group[] };
const game = (settings: Setting): Game => ({
  title: "Test", theme: "night", hero: "cat", controls: "free", pace: 3, lives: 3, blaster: false,
  goal: { kind: "score", points: 10 }, ...settings,
});
const group = (sprite: Group["sprite"], move: Group["move"], contact: Group["contact"], count: number): Group =>
  ({ sprite, move, contact, count });
const idle: Input = { x: 0, y: 0, fire: false };
const towards = (from: Point, to: Point): Input => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  return { x: dx / length, y: dy / length, fire: false };
};
const nearest = (round: Round, contact: string) =>
  round.actors
    .filter((actor) => round.game.groups[actor.group]!.contact === contact)
    .reduce((best, actor) =>
      Math.hypot(actor.x - round.hero.x, actor.y - round.hero.y) < Math.hypot(best.x - round.hero.x, best.y - round.hero.y) ? actor : best);
// Plays until the round ends or the limit passes, choosing each tick's input
// from the round, and returns every round it passed through.
function play(round: Round, policy: (round: Round) => Input, limit: number) {
  const rounds = [round];
  while (rounds.at(-1)!.outcome === "playing" && rounds.length <= limit) rounds.push(step(rounds.at(-1)!, policy(rounds.at(-1)!)));
  return rounds;
}

const collect = game({ goal: { kind: "score", points: 5 }, groups: [group("star", "drift", "point", 4)] });

test("collecting points wins the round at the goal, and a won round no longer changes", () => {
  const rounds = play(begin(collect, 7), (round) => towards(round.hero, nearest(round, "point")), 60 * tickRate);
  const last = rounds.at(-1)!;
  expect(last.outcome).toBe("won");
  expect(last.score).toBe(5);
  expect(rounds.flatMap((round) => round.happenings.map((happening) => happening.kind))).toEqual(["point", "point", "point", "point", "point"]);
  // A collected star enters again, so the board keeps its count.
  expect(last.actors).toHaveLength(4);
  expect(step(last, { x: 1, y: 0, fire: true })).toBe(last);
});

test("standing in a chaser's path costs one life per hit, with a pause between hits, until the round is lost", () => {
  const chased = game({ goal: { kind: "survive", seconds: 60 }, pace: 5, groups: [group("ghost", "chase", "hurt", 3)] });
  const rounds = play(begin(chased, 3), () => idle, 60 * tickRate);
  const last = rounds.at(-1)!;
  expect(last.outcome).toBe("lost");
  expect(last.lives).toBe(0);
  const hits = rounds.flatMap((round) => round.happenings.filter((happening) => happening.kind === "hurt").map(() => round.tick));
  expect(hits).toHaveLength(3);
  for (const [i, tick] of hits.slice(1).entries()) expect(tick - hits[i]!).toBeGreaterThanOrEqual(1.5 * tickRate);
  expect(seconds(last)).toBeLessThan(60);
});

test("sliding away from the nearest chaser survives a minute, so an unarmed hero is never trapped at an edge", () => {
  const chased = game({ goal: { kind: "survive", seconds: 60 }, lives: 1, groups: [group("ghost", "chase", "hurt", 2)] });
  const centre = { x: board.width / 2, y: board.height / 2 };
  const rounds = play(begin(chased, 11), (round) => {
    // The hero slides across the nearest chaser's path, on the side that
    // leads toward the open board, and backs off as it slides.
    const away = towards(nearest(round, "hurt"), round.hero);
    const open = towards(round.hero, centre);
    const slides = [{ x: -away.y, y: away.x }, { x: away.y, y: -away.x }];
    const slide = slides.reduce((best, s) => (s.x * open.x + s.y * open.y > best.x * open.x + best.y * open.y ? s : best));
    return { x: slide.x + away.x * 0.5, y: slide.y + away.y * 0.5, fire: false };
  }, 61 * tickRate);
  const last = rounds.at(-1)!;
  expect(last.outcome).toBe("won");
  expect(last.lives).toBe(1);
  expect(seconds(last)).toBe(60);
});

test("the blaster scores on what hurts, reloads between shots and passes through everything else", () => {
  const shooter = game({
    controls: "sideways", blaster: true, goal: { kind: "score", points: 3 },
    groups: [group("asteroid", "fall", "hurt", 3), group("star", "still", "point", 2)],
  });
  const start = begin(shooter, 5);
  expect(start.hero.y).toBeGreaterThan(board.height * 0.8);
  // Firing every tick still spaces the shots by the reload time.
  const held = play(start, () => ({ x: 0, y: 0, fire: true }), tickRate);
  const fired = held.slice(1).filter((round, i) => round.shots.length > held[i]!.shots.length).length;
  expect(fired).toBeLessThanOrEqual(Math.ceil(1 / 0.3));
  // Chasing each falling asteroid along the bottom and firing up blasts it.
  const rounds = play(start, (round) => ({ x: Math.sign(nearest(round, "hurt").x - round.hero.x), y: -1, fire: true }), 90 * tickRate);
  const last = rounds.at(-1)!;
  expect(last.outcome).toBe("won");
  expect(rounds.flatMap((round) => round.happenings).filter((happening) => happening.kind === "blast").length).toBe(last.score);
  // Sideways controls keep the hero on its row whatever it presses.
  expect(new Set(rounds.map((round) => round.hero.y)).size).toBe(1);
});

test("healing restores a life but never past the game's lives", () => {
  const healing = game({
    lives: 2, goal: { kind: "survive", seconds: 60 },
    groups: [group("heart", "still", "heal", 1), group("bomb", "still", "hurt", 1)],
  });
  const until = (round: Round, contact: string) =>
    play(round, (current) => towards(current.hero, nearest(current, contact)), 30 * tickRate)
      .find((current) => current.happenings.some((happening) => happening.kind === contact))!;
  const full = until(begin(healing, 2), "heal");
  expect(full.lives).toBe(2);
  const hurt = until(full, "hurt");
  expect(hurt.lives).toBe(1);
  expect(until(hurt, "heal").lives).toBe(2);
});

test("a round replays exactly from its seed and inputs, and a restart deals the same board", () => {
  const lines = "goal survive 20\ngroup 1 bat wander hurt 4\ngroup 2 gem flee point 3\ngroup 3 bee patrol hurt 2";
  const mixed = game({
    blaster: true, goal: { kind: "survive", seconds: 20 },
    groups: [group("bat", "wander", "hurt", 4), group("gem", "flee", "point", 3), group("bee", "patrol", "hurt", 2)],
  });
  const seed = seedOf(lines);
  const inputs = Array.from({ length: 10 * tickRate }, (_, i): Input => ({ x: Math.sin(i / 9), y: Math.cos(i / 13), fire: i % 7 === 0 }));
  const run = () => inputs.reduce((round, input) => step(round, input), begin(mixed, seed));
  const once = run();
  expect(once.tick).toBe(10 * tickRate);
  expect(run()).toEqual(once);
  expect(begin(mixed, seed)).toEqual(begin(mixed, seed));
  expect(begin(mixed, seed)).not.toEqual(begin(mixed, seed + 1));
  expect(seedOf(lines)).not.toBe(seedOf(lines + "\npace 4"));
});

test("no member is dealt or re-enters on top of the hero", () => {
  const crowded = game({
    lives: 5, goal: { kind: "survive", seconds: 30 },
    groups: [group("ghost", "wander", "hurt", 9), group("coin", "still", "point", 9), group("bat", "drift", "hurt", 9), group("asteroid", "fall", "hurt", 9)],
  });
  let round = begin(crowded, 9);
  for (const actor of round.actors) expect(Math.hypot(actor.x - round.hero.x, actor.y - round.hero.y)).toBeGreaterThanOrEqual(40);
  for (let i = 0; i < 20 * tickRate && round.outcome === "playing"; i++) {
    const before = round;
    round = step(round, { x: Math.cos(i / 20), y: Math.sin(i / 31), fire: false });
    for (const [index, actor] of round.actors.entries()) {
      const entered = Math.hypot(actor.x - before.actors[index]!.x, actor.y - before.actors[index]!.y) > 10;
      if (entered) expect(Math.hypot(actor.x - round.hero.x, actor.y - round.hero.y)).toBeGreaterThanOrEqual(40);
    }
  }
});
