import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { type Instant, type Tick } from "../../src/utils/instant";
import {
  CLOSING_FLASH_SECONDS,
  MENU_TIMEOUT_RANGE,
  flashBegins,
  litAt,
} from "../../src/config/menu-timeout";
import { MenuIdle } from "../../src/renderer/menu-idle";

const at = (s: number): Instant => s as Instant;
const S = sessionIdOf("s");

describe("the flash", () => {
  test("three slow flashes, then three fast ones, ending where the menu closes", () => {
    expect(CLOSING_FLASH_SECONDS).toBe(7.5);
    expect(MENU_TIMEOUT_RANGE.min).toBeGreaterThan(CLOSING_FLASH_SECONDS);
    // A 30 s timeout closes 30 s into the idle period, flashing from 22.5 s.
    expect(flashBegins(30)).toBe(22.5);
    expect(flashBegins(30) + CLOSING_FLASH_SECONDS).toBe(30);
    const lit = [
      0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.1, 6.4, 6.6, 6.9, 7.1, 7.4,
    ].map(litAt);
    expect(lit).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
      true,
      false,
      true,
      false,
      true,
      false,
    ]);
  });
});

describe("the idle period: a close is due a timeout after it began, while a menu shows", () => {
  const tick = (s: number) => s as Tick;
  const T = sessionIdOf("t");

  test("a drawn menu is due a timeout after the first draw that showed it", () => {
    const idle = new MenuIdle();
    idle.drew(S, tick(10), true, 30);
    idle.drew(S, tick(20), true, 30);
    expect(idle.next()).toBe(40);
    expect(idle.due(tick(39))).toEqual([]);
    expect(idle.due(tick(40))).toEqual([
      { session: S, idle: { idleS: 30, timeoutS: 30 } },
    ]);
  });

  test("a click begins a new period, with no draw after it; another session's click moves nothing here", () => {
    const idle = new MenuIdle();
    idle.drew(S, tick(0), true, 30);
    idle.drew(T, tick(0), true, 30);
    idle.clicked(T, tick(25));
    expect(idle.next()).toBe(30);
    idle.clicked(S, tick(25));
    expect(idle.next()).toBe(55);
  });

  test("a session with a pending click retains its idle deadline while another expires", () => {
    const idle = new MenuIdle();
    const busy = new Set([S]);
    idle.drew(S, tick(0), true, 30);
    idle.drew(T, tick(0), true, 30);
    expect(idle.due(tick(30), busy)).toEqual([
      { session: T, idle: { idleS: 30, timeoutS: 30 } },
    ]);
    expect(idle.next(busy)).toBeNull();
    expect(idle.next()).toBe(30);
  });

  test("a menu first shown long after the last click is due a timeout after it appears", () => {
    const idle = new MenuIdle();
    idle.drew(S, tick(0), false, 30);
    idle.clicked(S, tick(1));
    idle.drew(S, tick(100), true, 30);
    expect(idle.next()).toBe(130);
  });

  test("a click of a session that has never drawn makes no record", () => {
    const idle = new MenuIdle();
    idle.clicked(S, tick(5));
    expect(idle.stats()).toEqual({ sessions: 0, armed: 0 });
    expect(idle.next()).toBeNull();
  });

  test("a changed timeout is honoured, and with no menu shown nothing is due", () => {
    const idle = new MenuIdle();
    idle.drew(S, tick(0), true, 30);
    idle.drew(S, tick(1), true, 60);
    expect(idle.next()).toBe(60);
    idle.drew(S, tick(2), false, 60);
    expect(idle.next()).toBeNull();
    expect(idle.due(tick(1000))).toEqual([]);
    expect(idle.stats()).toEqual({ sessions: 1, armed: 0 });
  });

  test("a close is taken once: a new period begins, so a menu still shown is due a timeout later, and a session that stops drawing is never closed again", () => {
    const idle = new MenuIdle();
    idle.drew(S, tick(0), true, 30);
    expect(idle.due(tick(31))).toHaveLength(1);
    expect(idle.due(tick(1000))).toEqual([]);
    // The menu outlived its close (the close failed): due a timeout on.
    idle.drew(S, tick(1001), true, 30);
    expect(idle.next()).toBe(1031);
  });

  test("the period's start is read on the wall each draw is made on, so the flash ends where the close lands however the wall stepped", () => {
    const idle = new MenuIdle();
    expect(idle.since(S, { at: at(500), tick: tick(0) })).toBeNull();
    idle.drew(S, tick(10), true, 30);
    // Ten seconds of ticks on: the period began ten seconds before the wall.
    expect(idle.since(S, { at: at(500), tick: tick(20) })).toBe(490);
    // The wall stepped back an hour; the period is still ten seconds old.
    expect(idle.since(S, { at: at(500 - 3600), tick: tick(20) })).toBe(
      500 - 3600 - 10,
    );
    idle.retire(S);
    expect(idle.since(S, { at: at(500), tick: tick(20) })).toBeNull();
    expect(idle.next()).toBeNull();
  });
});
