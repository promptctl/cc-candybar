import {
  DateTimeFormat,
  gregorianFields,
  nextZoneChange,
  zoneOffsetMilliseconds,
} from "@formatjs/intl-datetimeformat";
import { loadEnglish } from "@formatjs/intl-datetimeformat/locale-data/en.js";
import { loadTimeZones } from "@formatjs/intl-datetimeformat/add-all-tz.js";

// [LAW:carrying-cost] CLI commands without a calendar pay no data initialization.
let registered = false;

const DAY_MS = 86_400_000;
const DATE_LIMIT_MS = 8.64e15;

// [LAW:effects-at-boundaries] Read offsets only at supplied instants in the
// supplied zone. Native Date never interprets an unzoned timestamp itself.
// [LAW:single-enforcer] Made only by `calendarIn`, so a zone has one.
class ZonedCalendar {
  private readonly shortName: InstanceType<typeof DateTimeFormat>;
  private longName?: InstanceType<typeof DateTimeFormat>;

  constructor(private readonly timeZone: string) {
    if (!registered) {
      loadEnglish();
      loadTimeZones();
      registered = true;
    }
    this.shortName = new DateTimeFormat("en", {
      timeZone,
      timeZoneName: "short",
    });
  }

  private offsetAt(instant: number): number {
    return zoneOffsetMilliseconds(this.shortName, instant);
  }

  // A zone transition can cut a civil hour or day short. Every clock in the
  // same calendar shares this interval; a backwards sample outside it looks
  // up its own next transition in the formatter's IANA data.
  private transition?: { from: number; until: number };

  nextTransition(
    at: number,
    changesText?: (boundary: number) => boolean,
  ): number {
    if (changesText) {
      const transition = nextZoneChange(this.shortName, at, changesText);
      // The bundled formatter also enables localized zone names at the Unix
      // epoch. Honolulu changes from GMT-10 to HST without moving its clocks.
      return at < 0 && transition > 0 && changesText(0) ? 0 : transition;
    }
    if (
      !this.transition ||
      at < this.transition.from ||
      at >= this.transition.until
    )
      this.transition = { from: at, until: nextZoneChange(this.shortName, at) };
    return this.transition.until;
  }

  nameAt(date: Date, width: "long" | "short"): string {
    const formatter =
      width === "short"
        ? this.shortName
        : (this.longName ??= new DateTimeFormat("en", {
            timeZone: this.timeZone,
            timeZoneName: "long",
          }));
    const name = formatter
      .formatToParts(date)
      .find((part) => part.type === "timeZoneName")?.value;
    if (name === undefined)
      throw new Error(`No ${width} time-zone name for ${this.timeZone}`);
    return name;
  }

  partsAt(date: Date) {
    const fields = gregorianFields(this.shortName, date.getTime());
    return {
      ...fields,
      hour12: fields.hour % 12 || 12,
      tzAbbr: this.nameAt(date, "short"),
    };
  }

  instantOfWallTime(wall: number): number {
    const before = this.offsetAt(Math.max(-DATE_LIMIT_MS, wall - DAY_MS));
    const after = this.offsetAt(Math.min(DATE_LIMIT_MS, wall + DAY_MS));
    if (before === after) return wall - before;
    // [LAW:single-enforcer] Date's local-time disambiguation chooses the
    // earlier instant for a repeated time and advances across a skipped time.
    const earlier = wall - Math.max(before, after);
    return Math.abs(earlier) <= DATE_LIMIT_MS &&
      earlier + this.offsetAt(earlier) === wall
      ? earlier
      : wall - Math.min(before, after);
  }

  // [LAW:one-source-of-truth] Gregorian fields in the host's recorded zone
  // are the same keys in the ledger and the draw, independently of display locale.
  dayKey(date: Date): string {
    const { year, month, day } = gregorianFields(
      this.shortName,
      date.getTime(),
    );
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  private midnight(now: number, daysFromToday: number): number {
    const wallDay = Math.floor((now + this.offsetAt(now)) / DAY_MS);
    return this.instantOfWallTime((wallDay + daysFromToday) * DAY_MS);
  }

  previousMidnight(now: number): number {
    return this.midnight(now, -1);
  }

  nextMidnight(now: number): number {
    return this.midnight(now, 1);
  }
}

export type { ZonedCalendar };

// [LAW:no-shared-mutable-globals] One calendar per time zone for the process,
// owned here: a calendar is a pure function of its zone (its one lazy
// formatter is made alike whoever makes it), and building one builds a
// formatter, which every registry and template engine would otherwise repeat
// for the same zone. It holds only spellings the runtime accepts, a finite set
// of zone names and fixed offsets: a zone the runtime refuses throws here, as
// the constructor does, and is not kept.
const calendars = new Map<string, ZonedCalendar>();

export function calendarIn(timeZone: string): ZonedCalendar {
  const known = calendars.get(timeZone);
  if (known !== undefined) return known;
  const calendar = new ZonedCalendar(timeZone);
  calendars.set(timeZone, calendar);
  return calendar;
}
