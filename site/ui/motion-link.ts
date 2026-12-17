import { keyedBy } from "../../src/config/keyed-by";
import { PREVIEW_RATES } from "../../src/render/animations";
import { PACKAGE_VERSION } from "../../src/version";
import { EVENTS, type EventName } from "./motion-player";

function number(value: string | null, fallback: number, max: number) {
  const n = Number(value);
  return value && Number.isFinite(n) && n >= 0 && n <= max ? n : fallback;
}
export const widths = (n: number) => Math.round(Math.max(20, Math.min(n, 180)));

export interface Choices {
  source: string;
  columns: number;
  seed: number;
  event: EventName;
  speed: (typeof PREVIEW_RATES)[number];
}

export interface Moment extends Choices {
  at: number;
  impulse?: number;
  fit?: string;
  version?: string;
}

export function openMoment(source: string): Moment {
  const p = new URLSearchParams(location.hash.slice(1));
  // Older shared moments name the host display in the fragment.
  const saved = p.get("event");
  const event = saved === "web" ? "webkit" : saved === "juiced" ? "ansi" : saved;
  const chosen = keyedBy(EVENTS).names.find((e) => e === event);
  return {
    source: p.get("source") ?? source,
    event: chosen ?? "ansi",
    columns: widths(number(p.get("columns"), 84, 180)),
    seed: Math.round(number(p.get("seed"), 813, 0xffffffff)),
    at: number(p.get("at"), 0, Number.MAX_SAFE_INTEGER),
    impulse: p.has("impulse") ? number(p.get("impulse"), 0, Number.MAX_SAFE_INTEGER) : undefined,
    speed: PREVIEW_RATES.find((r) => r.id === p.get("speed")) ?? PREVIEW_RATES[1],
    version: p.get("version") ?? undefined,
    fit: p.get("fit") ?? undefined,
  };
}

export function momentLink(moment: Moment & { fit: string }) {
  const url = new URL(location.href);
  const { source, event, speed, seed, columns, at, fit, impulse } = moment;
  const p = new URLSearchParams({
    source,
    event,
    version: PACKAGE_VERSION,
    fit,
    seed: String(seed),
    columns: String(columns),
    at: String(at),
    speed: speed.id,
  });
  if (impulse !== undefined) p.set("impulse", String(impulse));
  url.hash = p.toString();
  return url.href;
}
