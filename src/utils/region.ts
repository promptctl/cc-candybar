import { ZonedCalendar } from "./calendar.js";
import { diagnosticMessage } from "./describe-value.js";
import {
  INTEGER_WIDTHS,
  isIntegerPresentation,
  type IntegerPresentation,
} from "./integer-presentation.js";

// [LAW:effects-at-boundaries] The host resolves these facts at startup and
// records them with the renderer boot. Peers may have different ICU data.
// [LAW:types-are-the-program] Settings this build can present with: a locale
// Intl takes, a time zone the calendar resolves, and a whole integer
// presentation. Only regionOf makes one.
declare const REGION: unique symbol;
export interface RegionalSettings {
  readonly locale: string;
  readonly timeZone: string;
  readonly integers: IntegerPresentation;
  readonly [REGION]: true;
}

// [LAW:no-silent-failure] A setting the engine refuses, named, with the
// engine's own words for why.
const supported = (what: string, value: string, check: () => unknown): void => {
  try {
    check();
  } catch (cause) {
    throw new RangeError(
      `unsupported ${what} ${JSON.stringify(value)}: ${diagnosticMessage(cause)}`,
      { cause },
    );
  }
};

// [LAW:single-enforcer] The one check that settings are ones this build can
// present with, whoever captured them: this process, or a host that sent them.
export function regionOf(settings: {
  readonly locale: string;
  readonly timeZone: string;
  readonly integers: IntegerPresentation;
}): RegionalSettings {
  const { locale, timeZone, integers } = settings;
  supported("locale", locale, () => Intl.getCanonicalLocales(locale));
  supported("time zone", timeZone, () => new ZonedCalendar(timeZone));
  if (!isIntegerPresentation(integers))
    throw new RangeError(`no whole integer presentation for ${locale}`);
  return settings as RegionalSettings;
}

export function regionFor(locale: string, timeZone: string): RegionalSettings {
  if (!Intl.NumberFormat.supportedLocalesOf([locale]).length)
    throw new RangeError(`No integer presentation data for ${locale}`);
  const formatter = new Intl.NumberFormat(locale);
  const digits = Array.from(
    { length: 10 },
    (_, n) =>
      formatter.formatToParts(n).find((part) => part.type === "integer")
        ?.value ?? "",
  );
  function patterns(sign: number): string[] {
    return Array.from({ length: INTEGER_WIDTHS }, (_, places) =>
      formatter
        .formatToParts(sign * 10 ** places)
        .map((part) =>
          part.type === "integer"
            ? "#".repeat([...part.value].length)
            : part.value,
        )
        .join(""),
    );
  }
  const integers = { digits, positive: patterns(1), negative: patterns(-1) };
  return regionOf({ locale, timeZone, integers });
}

export function systemRegion(): RegionalSettings {
  return regionFor(
    new Intl.NumberFormat().resolvedOptions().locale,
    new Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
}
