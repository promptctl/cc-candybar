import type { Contact, Game, Move } from "../../examples/plugins/service/arcade.mjs";
import { seedByCodePoint } from "../../src/utils/seed";

// [LAW:effects-at-boundaries] A round is a value and step is a pure function
// of it and one tick's input. The player owns time, input and drawing, so a
// round replays exactly from its seed and the inputs it was given.

/** The board in its own units; the player scales it to the screen. */
export const board = { width: 160, height: 100 } as const;
export const tickRate = 30;
const dt = 1 / tickRate;
const radius = 5;
const heroSpeed = 60;
// Pace scales how fast everything but the hero moves.
const paceScale = [0.6, 0.8, 1, 1.25, 1.55] as const;
const moveSpeed: Record<Move, number> = { still: 0, drift: 22, fall: 28, patrol: 26, chase: 17, flee: 24, wander: 18 };
const shotSpeed = 120;
const reload = Math.round(0.3 * tickRate);
// After a hit the hero cannot be hurt again until this passes.
const mercy = Math.round(1.5 * tickRate);
// A member never spawns this close to the hero.
const spawnClearance = 40;
// A fleeing member runs only from a hero this close.
const fear = 45;
const turnEvery = Math.round(1.5 * tickRate);
const sidewaysRow = board.height - 9;

export interface Point {
  x: number;
  y: number;
}
export interface Actor extends Point {
  group: number;
  vx: number;
  vy: number;
}
export interface Shot extends Point {
  vx: number;
  vy: number;
}
// What happened in a tick, where, for the player to show.
export type Happening = Point & { kind: Contact | "blast" };
export type Outcome = "playing" | "won" | "lost";
export interface Input {
  /** -1 to 1 on each axis. */
  x: number;
  y: number;
  fire: boolean;
}

export interface Round {
  readonly game: Game;
  readonly tick: number;
  /** The random generator's state. */
  readonly random: number;
  readonly hero: Point & { facing: Point };
  readonly actors: readonly Actor[];
  readonly shots: readonly Shot[];
  readonly score: number;
  readonly lives: number;
  /** Ticks left until the hero can be hurt again. */
  readonly mercy: number;
  /** Ticks left until the blaster can fire again. */
  readonly reload: number;
  readonly outcome: Outcome;
  readonly happenings: readonly Happening[];
}

// mulberry32: a 32-bit state, one draw per call, uniform in [0, 1).
function draw(state: number): [number, number] {
  const next = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(next ^ (next >>> 15), 1 | next);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, next];
}

// The generator threads through a tick as one value, never a hidden global.
class Dice {
  constructor(public state: number) {}
  roll() {
    const [value, state] = draw(this.state);
    this.state = state;
    return value;
  }
  between(min: number, max: number) {
    return min + this.roll() * (max - min);
  }
}

// FNV-1a's 32-bit offset basis.
const offsetBasis = 0x811c9dc5;
/**
 * A seed from a game's canonical lines, so one game always deals the same
 * round however its page was written.
 */
export const seedOf = (lines: string) => seedByCodePoint(offsetBasis, lines);

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const speedOf = (game: Game, move: Move) => moveSpeed[move] * paceScale[game.pace - 1]!;

function heading(dice: Dice, speed: number): Pick<Actor, "vx" | "vy"> {
  const angle = dice.between(0, 2 * Math.PI);
  return { vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed };
}

// Where a member enters: anywhere on the board, or along the top for one that
// falls back in, and always clear of the hero. The top is wider than twice
// the clearance, so some place along it is always clear.
function spawn(game: Game, dice: Dice, hero: Point, group: number, entering: boolean): Actor {
  const { move } = game.groups[group]!;
  const speed = speedOf(game, move);
  for (;;) {
    const x = dice.between(radius, board.width - radius);
    const y = move === "fall" && entering ? -radius : dice.between(radius, board.height - radius);
    const place = { x, y };
    if (distance(place, hero) < spawnClearance) continue;
    const velocity =
      move === "fall" ? { vx: 0, vy: speed }
      : move === "patrol" ? { vx: dice.roll() < 0.5 ? -speed : speed, vy: 0 }
      : heading(dice, speed);
    return { group, ...place, ...velocity };
  }
}

/** A fresh round of the game, dealt from the seed. */
export function begin(game: Game, seed: number): Round {
  const dice = new Dice(seed);
  const hero = { x: board.width / 2, y: game.controls === "sideways" ? sidewaysRow : board.height / 2 };
  const actors = game.groups.flatMap((group, index) =>
    Array.from({ length: group.count }, () => spawn(game, dice, hero, index, false)),
  );
  return {
    game,
    tick: 0,
    random: dice.state,
    hero: { ...hero, facing: { x: 0, y: -1 } },
    actors,
    shots: [],
    score: 0,
    lives: game.lives,
    mercy: 0,
    reload: 0,
    outcome: "playing",
    happenings: [],
  };
}

export const seconds = (round: Round) => round.tick / tickRate;

function bounce(actor: Actor): Actor {
  const vx = actor.x < radius || actor.x > board.width - radius ? -actor.vx : actor.vx;
  const vy = actor.y < radius || actor.y > board.height - radius ? -actor.vy : actor.vy;
  return { ...actor, x: clamp(actor.x, radius, board.width - radius), y: clamp(actor.y, radius, board.height - radius), vx, vy };
}

function toward(from: Point, to: Point, speed: number) {
  const length = distance(from, to) || 1;
  return { vx: ((to.x - from.x) / length) * speed, vy: ((to.y - from.y) / length) * speed };
}

// [LAW:dataflow-not-control-flow] Every member moves every tick; its group's
// movement decides the velocity, and a still member's is zero.
function move(game: Game, dice: Dice, hero: Point, actor: Actor, tick: number): Actor {
  const { move } = game.groups[actor.group]!;
  const speed = speedOf(game, move);
  const steered: Actor =
    move === "chase" ? { ...actor, ...toward(actor, hero, speed) }
    : move === "flee" && distance(actor, hero) < fear ? { ...actor, ...toward(hero, actor, speed) }
    : (move === "wander" || move === "flee") && tick % turnEvery === 0 ? { ...actor, ...heading(dice, speed) }
    : actor;
  const moved = { ...steered, x: steered.x + steered.vx * dt, y: steered.y + steered.vy * dt };
  // A falling member that leaves the bottom falls again from the top.
  if (move === "fall") return moved.y > board.height + radius ? spawn(game, dice, hero, actor.group, true) : moved;
  return bounce(moved);
}

function steer(round: Round, input: Input) {
  const sideways = round.game.controls === "sideways";
  const length = Math.hypot(input.x, sideways ? 0 : input.y);
  const scale = length > 1 ? 1 / length : 1;
  const dx = input.x * scale;
  const dy = sideways ? 0 : input.y * scale;
  const facing = sideways || (dx === 0 && dy === 0) ? (sideways ? { x: 0, y: -1 } : round.hero.facing) : { x: dx, y: dy };
  return {
    x: clamp(round.hero.x + dx * heroSpeed * dt, radius, board.width - radius),
    y: clamp(round.hero.y + dy * heroSpeed * dt, radius, board.height - radius),
    facing,
  };
}

/** The round one tick later, given what the player pressed during it. */
export function step(round: Round, input: Input): Round {
  if (round.outcome !== "playing") return round;
  const { game } = round;
  const dice = new Dice(round.random);
  const tick = round.tick + 1;
  const hero = steer(round, input);
  const firing = game.blaster && input.fire && round.reload === 0;
  const fired = firing
    ? [{ x: hero.x, y: hero.y, vx: hero.facing.x * shotSpeed, vy: hero.facing.y * shotSpeed }]
    : [];
  let actors = round.actors.map((actor) => move(game, dice, hero, actor, tick));
  const happenings: Happening[] = [];
  let score = round.score;
  let lives = round.lives;
  let shield = Math.max(0, round.mercy - 1);

  // A shot that reaches a member that hurts blasts it: a point, and the
  // member enters again elsewhere. A shot passes through anything else.
  const shots: Shot[] = [];
  for (const shot of [...round.shots, ...fired].map((shot) => ({ ...shot, x: shot.x + shot.vx * dt, y: shot.y + shot.vy * dt }))) {
    const target = actors.findIndex((actor) => game.groups[actor.group]!.contact === "hurt" && distance(actor, shot) < radius + 2);
    const inside = shot.x >= 0 && shot.x <= board.width && shot.y >= 0 && shot.y <= board.height;
    if (target >= 0) {
      happenings.push({ kind: "blast", x: actors[target]!.x, y: actors[target]!.y });
      score++;
      const replaced = spawn(game, dice, hero, actors[target]!.group, true);
      actors = actors.map((actor, i) => (i === target ? replaced : actor));
    } else if (inside) shots.push(shot);
  }

  // Touching a member applies its contact, then it enters again elsewhere.
  // A hit while the hero is shielded passes through it.
  actors = actors.map((actor) => {
    if (distance(actor, hero) >= radius * 1.6) return actor;
    const { contact } = game.groups[actor.group]!;
    if (contact === "hurt" && shield > 0) return actor;
    happenings.push({ kind: contact, x: actor.x, y: actor.y });
    if (contact === "point") score++;
    if (contact === "heal") lives = Math.min(game.lives, lives + 1);
    if (contact === "hurt") {
      lives--;
      shield = mercy;
    }
    return spawn(game, dice, hero, actor.group, true);
  });

  const won = game.goal.kind === "score" ? score >= game.goal.points : tick >= game.goal.seconds * tickRate;
  return {
    game,
    tick,
    random: dice.state,
    hero,
    actors,
    shots,
    score,
    lives,
    mercy: shield,
    reload: firing ? reload : Math.max(0, round.reload - 1),
    outcome: lives <= 0 ? "lost" : won ? "won" : "playing",
    happenings,
  };
}
