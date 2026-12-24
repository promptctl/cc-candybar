import { describe, gameBlock, gameScript, parseGame, player, sprites, type Game } from "../../../examples/plugins/service/arcade.mjs";
import {
  begin, board, seconds, seedOf, step, tickRate,
  type Happening, type Input, type Point, type Round,
} from "../../game/simulation";

/** The clock that drives a player: the page's own, or its host's. */
export interface Frames {
  request(callback: (time: number) => void): number;
  cancel(handle: number): void;
}
/** The animation frames of the window this module runs in. */
export const animationFrames: Frames = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
};

// [LAW:effects-at-boundaries] The player owns time, input and drawing; the
// simulation owns the rules. It draws with elements, never a canvas: a
// sandboxed preview with scripting off shows a canvas's fallback content,
// not its pixels.

const keys: Record<string, Partial<Input>> = {
  ArrowLeft: { x: -1 }, KeyA: { x: -1 },
  ArrowRight: { x: 1 }, KeyD: { x: 1 },
  ArrowUp: { y: -1 }, KeyW: { y: -1 },
  ArrowDown: { y: 1 }, KeyS: { y: 1 },
  Space: { fire: true },
};
const popFor: Record<Happening["kind"], string> = { point: "+1", blast: "💥 +1", heal: "+❤️", hurt: "−❤️" };
const popSeconds = 0.6;
const flashSeconds = 0.25;
const tickMs = 1000 / tickRate;
// A frame that arrives after a long stall, such as a hidden tab, catches up
// at most this many ticks rather than replaying the whole gap at once.
const catchUp = 5;

type Status = "ready" | "running" | "paused";

const percent = (value: number, of: number) => (100 * value) / of + "%";
function place(element: HTMLElement, point: Point) {
  element.style.left = percent(point.x, board.width);
  element.style.top = percent(point.y, board.height);
}

function element<K extends keyof HTMLElementTagNameMap>(document: Document, tag: K, className: string, text = "") {
  const made = document.createElement(tag);
  made.className = className;
  made.textContent = text;
  return made;
}

/**
 * Plays the page's game. A page made to load one, which carries none, says
 * so where it would show. Returns what stops the game.
 */
export function mountGames(document: Document, frames: Frames): () => void {
  const block = gameScript([...document.querySelectorAll("script")].map((script) =>
    ({ id: script.id, type: script.getAttribute("type"), text: script.textContent ?? "", script })));
  if (block) return mount(block.script.parentElement!, block.text, frames);
  // [LAW:no-silent-failure] The page waits on a game that isn't there.
  for (const waiting of document.querySelectorAll(".arcade-loading"))
    waiting.replaceWith(element(document, "p", "arcade-error",
      "This page has no game for " + player + " to play: no text/plain script with id " + JSON.stringify(gameBlock) + "."));
  return () => {};
}

function mount(root: HTMLElement, text: string, frames: Frames): () => void {
  const document = root.ownerDocument;
  root.querySelector(".arcade-loading")?.remove();
  let game: Game;
  try {
    game = parseGame(text);
  } catch (error) {
    // [LAW:no-silent-failure] A game that cannot load says why on the board.
    root.prepend(element(document, "p", "arcade-error", "This game can't load. " + (error instanceof Error ? error.message : String(error))));
    return () => {};
  }
  const seed = seedOf(describe(game));
  const hud = element(document, "div", "arcade-hud");
  const title = element(document, "b", "", game.title);
  const tally = element(document, "span", "arcade-score");
  const hearts = element(document, "span", "arcade-lives");
  hud.append(title, tally, hearts);
  const field = element(document, "div", "arcade-board");
  field.tabIndex = 0;
  field.setAttribute("role", "application");
  field.setAttribute(
    "aria-label",
    game.title + ". Arrows or WASD move" + (game.blaster ? ", Space fires" : "") + ", P pauses, R restarts.",
  );
  const hero = element(document, "span", "arcade-sprite arcade-hero", sprites[game.hero]);
  const overlay = element(document, "div", "arcade-overlay");
  const controls = element(document, "div", "arcade-controls");
  const toggle = element(document, "button", "arcade-play", "Play");
  const restart = element(document, "button", "arcade-restart", "Restart");
  const fire = element(document, "button", "arcade-fire", "Fire");
  toggle.type = restart.type = fire.type = "button";
  controls.append(toggle, restart, ...(game.blaster ? [fire] : []));
  field.append(hero, overlay);
  root.prepend(hud, field, controls);

  let round: Round = begin(game, seed);
  let status: Status = "ready";
  let handle: number | undefined;
  // The last frame's time, and the one before it while frames run.
  let seen = 0;
  let last: number | undefined;
  let spare = 0;
  let flashUntil = 0;
  const held = new Set<string>();
  let aim: Point | undefined;
  let firing = false;
  const actors = round.actors.map((actor) => {
    const drawn = element(document, "span", "arcade-sprite", sprites[game.groups[actor.group]!.sprite]);
    field.insertBefore(drawn, overlay);
    return drawn;
  });
  const shots: HTMLElement[] = [];
  const pops: { drawn: HTMLElement; until: number }[] = [];

  // What the player is pressing now, from keys, the pointer and the Fire button.
  function input(): Input {
    const pressed = [...held].map((code) => keys[code]!);
    const fromKeys = {
      x: pressed.reduce((sum, key) => sum + (key.x ?? 0), 0),
      y: pressed.reduce((sum, key) => sum + (key.y ?? 0), 0),
    };
    const towards = aim ? { x: aim.x - round.hero.x, y: aim.y - round.hero.y } : { x: 0, y: 0 };
    const reach = Math.hypot(towards.x, towards.y);
    const fromPointer = reach > 2 ? { x: towards.x / reach, y: towards.y / reach } : { x: 0, y: 0 };
    return {
      x: fromKeys.x + fromPointer.x,
      y: fromKeys.y + fromPointer.y,
      fire: firing || pressed.some((key) => key.fire),
    };
  }

  function draw(now: number) {
    place(hero, round.hero);
    hero.toggleAttribute("data-blink", round.mercy > 0 && Math.floor(round.tick / 3) % 2 === 0);
    round.actors.forEach((actor, i) => place(actors[i]!, actor));
    while (shots.length < round.shots.length) shots.push(field.insertBefore(element(document, "i", "arcade-shot"), overlay));
    while (shots.length > round.shots.length) shots.pop()!.remove();
    round.shots.forEach((shot, i) => place(shots[i]!, shot));
    for (const pop of pops.filter((pop) => pop.until <= now)) pop.drawn.remove();
    pops.splice(0, pops.length, ...pops.filter((pop) => pop.until > now));
    field.toggleAttribute("data-hurt", now < flashUntil);
    const goal = game.goal;
    tally.textContent =
      goal.kind === "score" ? "★ " + round.score + " / " + goal.points : "⏱ " + Math.floor(seconds(round)) + " / " + goal.seconds + " s";
    hearts.textContent = "❤️".repeat(round.lives) || "–";
    hearts.setAttribute("aria-label", round.lives + " lives");
    const ended = round.outcome !== "playing";
    overlay.hidden = status === "running" && !ended;
    overlay.replaceChildren(
      ...(ended
        ? [round.outcome === "won" ? "You win! 🎉" : "Game over", "Press R or Restart to play again"]
        : status === "paused"
          ? ["Paused", "Press P or Play to continue"]
          : ["Press Play", "Arrows or WASD move" + (game.blaster ? " · Space fires" : "") + " · P pauses · R restarts"]
      ).map((line, i) => (i ? element(document, "small", "", line) : element(document, "span", "", line))),
    );
    toggle.textContent = status === "running" && !ended ? "Pause" : "Play";
    toggle.disabled = ended;
  }

  function show(happenings: readonly Happening[], now: number) {
    for (const happening of happenings) {
      const drawn = element(document, "span", "arcade-pop", popFor[happening.kind]);
      place(drawn, happening);
      field.insertBefore(drawn, overlay);
      pops.push({ drawn, until: now + popSeconds * 1000 });
      if (happening.kind === "hurt") flashUntil = now + flashSeconds * 1000;
    }
  }

  // [LAW:no-ambient-temporal-coupling] Ticks advance on a fixed step from the
  // frame clock's own timestamps, so a slow or fast display plays the same
  // round. Only a running, unfinished round asks for frames.
  function frame(now: number) {
    handle = undefined;
    seen = now;
    spare += Math.min(now - (last ?? now), catchUp * tickMs);
    last = now;
    while (spare >= tickMs && round.outcome === "playing") {
      spare -= tickMs;
      round = step(round, input());
      show(round.happenings, now);
    }
    draw(now);
    if (status === "running" && round.outcome === "playing") handle = frames.request(frame);
  }

  function run(next: Status) {
    status = next;
    if (handle !== undefined) frames.cancel(handle);
    handle = undefined;
    last = undefined;
    spare = 0;
    if (status === "running") {
      field.focus();
      handle = frames.request(frame);
    }
    draw(seen);
  }
  const playOrPause = () => run(status === "running" ? "paused" : "running");
  function again() {
    round = begin(game, seed);
    pops.splice(0).forEach((pop) => pop.drawn.remove());
    run("running");
  }

  const commands: Record<string, () => void> = { KeyP: playOrPause, KeyR: again, Enter: () => run("running") };
  function down(event: KeyboardEvent) {
    const command = commands[event.code];
    if (!command && !keys[event.code]) return;
    event.preventDefault();
    if (command) command();
    else held.add(event.code);
    if (status === "ready" && event.code === "Space") run("running");
  }
  const up = (event: KeyboardEvent) => held.delete(event.code);
  const release = () => held.clear();
  function aimAt(event: PointerEvent) {
    const box = field.getBoundingClientRect();
    aim = { x: ((event.clientX - box.left) / box.width) * board.width, y: ((event.clientY - box.top) / box.height) * board.height };
  }
  field.addEventListener("pointerdown", (event) => {
    field.setPointerCapture(event.pointerId);
    aimAt(event);
  });
  field.addEventListener("pointermove", (event) => {
    if (field.hasPointerCapture(event.pointerId)) aimAt(event);
  });
  for (const type of ["pointerup", "pointercancel"] as const) field.addEventListener(type, () => (aim = undefined));
  fire.addEventListener("pointerdown", () => (firing = true));
  for (const type of ["pointerup", "pointerleave", "pointercancel"] as const) fire.addEventListener(type, () => (firing = false));
  toggle.addEventListener("click", playOrPause);
  restart.addEventListener("click", again);
  document.addEventListener("keydown", down);
  document.addEventListener("keyup", up);
  field.addEventListener("blur", release);
  draw(seen);

  return () => {
    if (handle !== undefined) frames.cancel(handle);
    document.removeEventListener("keydown", down);
    document.removeEventListener("keyup", up);
  };
}

